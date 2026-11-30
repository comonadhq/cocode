import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  EventId,
  MessageId,
  TurnItemId,
  OrchestrationV2AppThread,
  OrchestrationV2DomainEventJson,
} from "@cocode/contracts";
import {
  AccountId,
  AccountRevision,
  BindingId,
  ChangeId,
  HydratedEntity,
  SyncEpoch,
  RecordRef,
  SourceUnitId,
  ContentDigest,
  ModelCandidate,
} from "@cocode/contracts/sharedContext";
import { assemble, decide } from "@cocode/shared/sharedContext/authority";
import { entityKey } from "./sync.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Result from "effect/Result";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SharedContextStore from "./SharedContextStore.ts";
import { capture } from "./SharedContextCapture.ts";
import { readCaptureHeader, stampCaptureHeader } from "./SharedContextCapturePolicy.ts";
import { SharedContextStoreError, DeliveryId } from "./SharedContextTypes.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import { captureOnce, layerReconciliation } from "./SharedContextWorkers.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";

const accountId = AccountId.make("capture-account");
const bindingId = BindingId.make("capture-binding");
const environmentId = EnvironmentId.make("capture-environment");
const projectId = ProjectId.make("capture-project");
const threadId = ThreadId.make("capture-thread");
const revision = Schema.decodeSync(AccountRevision);
const epoch = Schema.decodeSync(SyncEpoch)(1);
const entity = Schema.decodeUnknownSync(HydratedEntity);
const receiptRef = Schema.decodeSync(RecordRef)({ recordId: "old-memory", revision: 1 });
const decodeCandidate = Schema.decodeUnknownSync(ModelCandidate);
const decodeCapturedEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2DomainEventJson),
);
const testLayer = Layer.mergeAll(
  SharedContextStore.layer,
  EventStore.layer,
  RuntimeLayer.layerEventSink,
  layerReconciliation,
).pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(environmentId),
    }),
  ),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provide(NodeServices.layer),
);

const updateControls = Effect.fn("test.captureControls")(function* (at: number, paused: boolean) {
  const store = yield* SharedContextStore.SharedContextStore;
  const controls = entity({
    _tag: "controls",
    controls: {
      capturePaused: paused,
      captureChangedAt: at,
      routine: {
        enabled: false,
        schedule: { localTime: "02:00", timeZone: "UTC" },
        profile: null,
        changedAt: 1,
      },
      exposures: [],
      providerRoots: [],
    },
  });
  const link = entity({
    _tag: "link",
    link: {
      environmentId,
      localProjectId: projectId,
      sharedProjectId: "shared-project",
      generation: 1,
      state: "active",
      captureEnabled: true,
      captureChangedAt: 1,
    },
  });
  yield* store.applySyncPage({
    accountId,
    bindingId,
    through: { epoch, revision: revision(at), changeId: ChangeId.make(`change-${at}`) },
    mode: "current",
    replaceSnapshot: false,
    entities: [
      { key: entityKey({ _tag: "controls" }), changedAt: revision(at), entity: controls },
      {
        key: entityKey({ _tag: "link", environmentId, localProjectId: projectId }),
        changedAt: revision(1),
        entity: link,
      },
    ],
  });
});

const initialize = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  yield* store.writePartitions([
    {
      kind: "active",
      accountId,
      bindingId,
      epoch,
      cursor: null,
      lastChangeId: null,
      mode: "snapshot-needed",
    },
  ]);
  yield* updateControls(2, false);
  return store;
});

it.effect(
  "retains an old delivery receipt when a shared brief returns as captured text [control:sc-capture-receipt-lineage]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const deliveryId = DeliveryId.make(`shared-context:${"a".repeat(48)}`);
      const copiedSource = SourceUnitId.make("original-source");
      yield* store.writeDelivery({
        accountId,
        deliveryId,
        threadId,
        state: "delivered",
        delivered: [
          { kind: "record", ref: receiptRef },
          { kind: "source", sourceUnitId: copiedSource },
        ],
        atRevision: revision(2),
      });
      yield* store.writeDelivery({
        accountId,
        deliveryId: DeliveryId.make(`shared-context:${"b".repeat(48)}`),
        threadId,
        state: "delivered",
        delivered: [],
        atRevision: revision(2),
      });
      let text = `<cocode-shared-context-receipt delivery-id="${deliveryId}">Copied memory</cocode-shared-context-receipt>`;
      for (let depth = 0; depth < 3; depth += 1) {
        yield* capture({
          projectId,
          threadId,
          driver: ProviderDriverKind.make("cocode"),
          sourceKey: `copied-receipt-${depth}`,
          sourceClass: "owner-input",
          ordinal: 30 + depth,
          text,
        });
        text = JSON.stringify({ output: text });
      }
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(
        pending.map((item) => ({
          sourceClass: item.manifest.sourceClass,
          copiedFrom: item.manifest.copiedFrom,
          copiedSources: item.manifest.copiedSources,
        })),
      ).toEqual(
        Array.from({ length: 3 }, () => ({
          sourceClass: "echo",
          copiedFrom: [receiptRef],
          copiedSources: [{ sourceUnitId: copiedSource }],
        })),
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "commits source headers with events and captures original batched output [control:sc-source-committed-header] [control:int-capture-persisted-after-batch]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const sink = yield* EventSink.EventSinkV2;
      const events = yield* EventStore.EventStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("capture-provider");
      const thread = OrchestrationV2AppThread.make({
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId,
        title: "Host task",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "fixture" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/host",
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
      });
      yield* sink.write({
        events: [
          {
            id: EventId.make("create-capture-thread"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: thread,
          },
        ],
      });
      const message = (id: string) => ({
        id: EventId.make(id),
        type: "message.updated" as const,
        threadId,
        occurredAt: now,
        payload: {
          id: MessageId.make(id),
          threadId,
          runId: null,
          nodeId: null,
          role: "user" as const,
          text: id,
          createdBy: "user" as const,
          creationSource: "web" as const,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      const owner = (yield* sink.write({ events: [message("owner-source")] }))[0];
      const native = (yield* sink.write({
        events: [{ ...message("copied-native-source"), sourceOrigin: "provider" }],
      }))[0];
      if (owner === undefined || native === undefined)
        throw new Error("Expected committed source events.");
      const ownerHeader = yield* readCaptureHeader(owner.sequence);
      expect(ownerHeader?.sourceClass).toBe("owner-input");
      expect(ownerHeader?.workScope?.branch).toBe("feature/host");
      expect((yield* readCaptureHeader(native.sequence))?.sourceClass).toBe("imported-artifact");
      const output = "complete command output\n" + "x".repeat(65_536) + "\n尾";
      const wireRead = yield* sink
        .stream({
          afterSequence: native.sequence,
          eventType: "turn-item.updated",
          bounded: true,
        })
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
      const [stored] = yield* sink.withProviderBatch(
        sink.write({
          events: [
            {
              id: EventId.make("batched-command-output"),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                type: "command_execution",
                id: TurnItemId.make("batched-command-output"),
                threadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: "Command",
                input: "read source",
                output,
                exitCode: 0,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        }),
      );
      const [wire] = yield* Fiber.join(wireRead);
      if (
        stored === undefined ||
        wire?.event.type !== "turn-item.updated" ||
        wire.event.payload.type !== "command_execution"
      )
        throw new Error("Expected persisted and projected command output.");
      expect(wire.event.payload.output).toBeUndefined();
      expect(wire.event.payload.outputOmitted).toBe(true);
      expect(yield* captureOnce).toEqual({
        kind: "captured",
        throughSequence: stored.sequence,
        units: 3,
      });
      const pending = yield* store.pendingUploads({
        accountId,
        limit: 10,
      });
      const archived = pending.find(
        (unit) => unit.manifest.sourceClass === "repository-observation",
      );
      if (archived === undefined) throw new Error("Expected captured command output.");
      const captured = yield* decodeCapturedEvent(
        new TextDecoder().decode(
          Uint8Array.from(archived.chunks.flatMap((chunk) => [...chunk.bytes])),
        ),
      );
      if (captured.type !== "turn-item.updated" || captured.payload.type !== "command_execution")
        throw new Error("Expected the original captured command event.");
      expect(captured.payload.output).toBe(output);
      expect(yield* store.captureCursor).toBe(stored.sequence);
      const before = yield* events.latestSequence();
      yield* sql`CREATE TEMP TRIGGER reject_capture_header BEFORE INSERT ON shared_context_capture_headers BEGIN SELECT RAISE(ABORT, 'capture fixture'); END`;
      const failed = yield* Effect.flip(sink.write({ events: [message("rolled-back-source")] }));
      expect(failed._tag).toBe("EventSinkWriteError");
      expect(yield* events.latestSequence()).toBe(before);
      expect(yield* readCaptureHeader(before + 1)).toBeNull();
    }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect(
  "queues committed eligible events with their cursor while skipping unstamped history [control:sc-capture-committed-queue]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const events = yield* EventStore.EventStoreV2;
      const at = yield* DateTime.now;
      const message = (id: string, text: string) => ({
        id: EventId.make(id),
        type: "message.updated" as const,
        threadId,
        occurredAt: at,
        payload: {
          id: MessageId.make(id),
          threadId,
          runId: null,
          nodeId: null,
          role: "user" as const,
          createdBy: "user" as const,
          creationSource: "web" as const,
          text,
          attachments: [],
          streaming: false,
          createdAt: at,
          updatedAt: at,
        },
      });
      yield* events.append({ events: [message("old-unselected", "Unselected old history")] });
      const committed = yield* events.append({
        events: [
          message(
            "selected-new",
            'Current owner input password=secret\n{"client_secret":"json-value"}\npassword="two words"',
          ),
        ],
      });
      const selected = committed[0];
      if (selected === undefined) throw new Error("Expected a committed source event.");
      yield* stampCaptureHeader({
        sequence: selected.sequence,
        projectId,
        threadId,
        sourceClass: "guest",
        hostScope: { branch: "feature/original", label: "Original task" },
      });
      yield* updateControls(3, true);
      expect(yield* captureOnce).toEqual({
        kind: "captured",
        throughSequence: selected.sequence,
        units: 1,
      });
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(pending).toHaveLength(1);
      expect(pending[0]?.manifest.sourceClass).toBe("guest");
      expect(pending[0]?.manifest.workScope?.branch).toBe("feature/original");
      const text = new TextDecoder().decode(
        Uint8Array.from(
          pending.flatMap((item) => item.chunks.flatMap((chunk) => [...chunk.bytes])),
        ),
      );
      expect(text).toContain("Current owner input password=******");
      expect(text).not.toContain("json-value");
      expect(text).not.toContain("two words");
      expect(text).not.toContain("Unselected old history");
      expect(yield* store.captureCursor).toBe(selected.sequence);
      expect(yield* captureOnce).toEqual({ kind: "idle" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps committed authorship and capture scope through pause and replay [control:sc-capture-frozen-header]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        stampCaptureHeader({
          sequence: 12,
          projectId,
          threadId,
          sourceClass: "guest",
          hostScope: { branch: "feature/original", label: "Task api_key=secret" },
        }),
      );
      const header = yield* readCaptureHeader(12);
      expect(header?.sourceClass).toBe("guest");
      expect(header?.workScope?.label).toBe("Task api_key=******");
      if (header === null) throw new Error("Expected a committed capture header.");
      expect(header.stamp.origin.policyRevision).toBe(2);
      yield* updateControls(3, true);
      yield* stampCaptureHeader({ sequence: 12, projectId, threadId, sourceClass: "owner-input" });
      expect(yield* readCaptureHeader(12)).toEqual(header);
      const input = {
        projectId,
        threadId,
        driver: ProviderDriverKind.make("cocode"),
        sourceKey: "message:guest",
        sourceClass: "owner-input",
        text: "Guest suggestion",
        ordinal: 12,
        header,
        throughSequence: 12,
      } as const;
      expect(yield* capture(input)).toEqual({ kind: "captured", units: 1 });
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(pending[0]?.manifest.sourceClass).toBe("guest");
      expect(pending[0]?.manifest.origin).toEqual(header.stamp.origin);
      expect(yield* store.captureCursor).toBe(12);
      yield* stampCaptureHeader({ sequence: 13, projectId, threadId, sourceClass: "owner-input" });
      const paused = yield* readCaptureHeader(13);
      if (paused === null) throw new Error("Expected a pause header.");
      yield* updateControls(4, false);
      expect(
        yield* capture({ ...input, ordinal: 13, throughSequence: 13, header: paused }),
      ).toEqual({ kind: "gap", reason: "capture-paused" });
      expect(yield* store.pendingUploads({ accountId, limit: 10 })).toEqual(pending);
      const rollback = yield* Effect.result(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* stampCaptureHeader({
              sequence: 14,
              projectId,
              threadId,
              sourceClass: "owner-input",
            });
            return yield* new SharedContextStoreError({
              operation: "fixture",
              cause: "capture header rollback fixture",
            });
          }),
        ),
      );
      expect(Result.isFailure(rollback)).toBe(true);
      expect(yield* readCaptureHeader(14)).toBeNull();
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "archives masked available output beyond display limits without changing the event cursor [control:sc-capture-pretruncate]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const text = "head\n" + "x".repeat(1_048_570) + "😀\napi_key=secret\n尾";
      const observation = {
        projectId,
        threadId,
        driver: ProviderDriverKind.make("codex"),
        sourceKey: "tool-call:one password=secret",
        ordinal: 7,
        text,
        sourceClass: "repository-observation",
        observation: "file-content",
      } as const;
      expect(yield* capture(observation)).toEqual({ kind: "captured", units: 2 });
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(pending).toHaveLength(2);
      expect(pending.flatMap((unit) => unit.manifest.masking.map((range) => range.marker))).toEqual(
        ["detected"],
      );
      expect(pending.every((unit) => /^[0-9a-f]{64}$/u.test(unit.manifest.streamKey))).toBe(true);
      const restored = [...pending]
        .sort(
          (left, right) =>
            (left.manifest.fragment?.index ?? 0) - (right.manifest.fragment?.index ?? 0),
        )
        .map((unit) =>
          new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(unit.chunks.flatMap((chunk) => [...chunk.bytes])),
          ),
        )
        .join("");
      expect(restored).toBe(text.replace("api_key=secret", "api_key=******"));
      expect(pending.every((unit) => unit.manifest.byteLength <= 4 * 1024 * 1024)).toBe(true);
      expect(pending[0]?.manifest.origin).toEqual({
        _tag: "capture",
        environmentId,
        bindingId,
        localProjectId: projectId,
        threadId,
        linkGeneration: 1,
        policyRevision: 2,
      });
      expect(pending[0]?.manifest.sourceClass).toBe("repository-observation");
      expect(pending[0]?.manifest.observation).toBe("file-content");
      expect(new Set(pending.map((unit) => unit.manifest.streamKey)).size).toBe(1);
      expect(pending.map((unit) => unit.manifest.range).sort((a, b) => a.first - b.first)).toEqual([
        { first: 0, last: 0 },
        { first: 1, last: 1 },
      ]);
      expect(yield* store.captureCursor).toBe(0);
      yield* capture(observation);
      expect(yield* store.pendingUploads({ accountId, limit: 10 })).toEqual(pending);
      yield* capture({ ...observation, sourceKey: `${observation.sourceKey}-distinct` });
      expect(yield* store.pendingUploads({ accountId, limit: 10 })).toHaveLength(4);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "publishes a snapshot from live capture and gives later observations new coverage [control:sc-fresh-live-capture]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const observation = {
        projectId,
        threadId,
        driver: ProviderDriverKind.make("codex"),
        sourceKey: "live-tool",
        ordinal: 42,
        text: "The implementation is ready for review.",
        sourceClass: "repository-observation",
        observation: "file-content",
        hostScope: { branch: "feature/task", label: "Live task" },
      } as const;
      yield* capture(observation);
      const first = (yield* store.pendingUploads({ accountId, limit: 10 }))[0]?.manifest;
      if (first?.workScope === undefined) throw new Error("Expected scoped live source.");
      const candidate = decodeCandidate({
        _tag: "working-snapshot",
        workScope: first.workScope,
        summary: "Ready for review.",
        covers: [{ streamKey: first.streamKey, throughUnit: first.range.last }],
        gaps: [],
      });
      const result = decide(
        assemble(
          {
            writableProjects: new Set([first.sharedProjectId]),
            facts: new Map([
              [
                first.sourceUnitId,
                {
                  ...first,
                  publishedAt: revision(3),
                  eligibility: "eligible",
                },
              ],
            ]),
          },
          { candidate, claimFingerprint: ContentDigest.make("c".repeat(64)) },
          {
            contestedCorrection: null,
            supersededCurrent: null,
            suppressedFingerprints: new Set(),
            acceptedPlan: null,
          },
        ),
      );
      expect(result).toEqual({
        kind: "publish",
        write: {
          kind: "working-snapshot",
          workScope: first.workScope,
          summary: "Ready for review.",
          covers: [{ streamKey: first.streamKey, throughUnit: 0 }],
          gaps: [],
          acceptedPlan: null,
        },
      });
      yield* capture({ ...observation, ordinal: 43, text: "A new defect needs a fix." });
      const later = (yield* store.pendingUploads({ accountId, limit: 10 })).find(
        (unit) => unit.manifest.sourceUnitId !== first.sourceUnitId,
      );
      if (later === undefined) throw new Error("Expected later source observation.");
      expect(later.manifest.streamKey).not.toBe(first.streamKey);
      expect(later.manifest.range).toEqual({ first: 0, last: 0 });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "records capture pauses and exact dropped-byte gaps while held accounts cannot capture [control:sc-capture-policy-time]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const observation = {
        projectId,
        threadId,
        driver: ProviderDriverKind.make("claude"),
        sourceKey: "tool-call:two",
        ordinal: 8,
        text: "available result",
        sourceClass: "agent-output",
        droppedBytes: 42,
      } as const;
      expect(yield* capture(observation)).toEqual({ kind: "captured", units: 1 });
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(pending[0]?.manifest.gaps).toEqual([
        {
          streamKey: pending[0]?.manifest.streamKey,
          range: { first: 0, last: 0 },
          reason: "cocode-truncated",
          droppedBytes: 42,
        },
      ]);
      yield* updateControls(3, true);
      expect(yield* capture({ ...observation, ordinal: 9 })).toEqual({
        kind: "gap",
        reason: "capture-paused",
      });
      expect(yield* store.pendingUploads({ accountId, limit: 10 })).toEqual(pending);
      const cache = yield* store.cacheSnapshot({ accountId, sharedProjectId: null });
      expect(cache?.coverageGaps.some((entry) => entry.gap.reason === "capture-paused")).toBe(true);
      yield* updateControls(4, false);
      expect(yield* capture({ ...observation, ordinal: 10 })).toEqual({
        kind: "captured",
        units: 1,
      });
      expect(yield* store.pendingUploads({ accountId, limit: 10 })).toHaveLength(2);
      yield* store.writePartitions([{ kind: "held", accountId, reason: "account-switched" }]);
      expect(yield* capture({ ...observation, ordinal: 11 })).toEqual({ kind: "inactive" });
      expect(yield* store.pendingUploads({ accountId, limit: 10 })).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
);
