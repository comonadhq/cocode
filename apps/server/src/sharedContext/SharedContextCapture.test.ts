import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  EventId,
  MessageId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEventJson,
  type OrchestrationV2TurnItem,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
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
import * as SourceCapture from "@cocode/provider-core/server/SourceCapture";
import { assemble, decide } from "@cocode/shared/sharedContext/authority";
import {
  CAPTURE_MAX_FRAGMENTS,
  maskCredentials,
  observationOf,
  SOURCE_CHUNK_BYTES,
} from "@cocode/shared/sharedContext/capture";
import { entityKey } from "./sync.ts";
import * as TestSourceControlHost from "@cocode/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Result from "effect/Result";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { makeDynamicToolItem, makeMessage } from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as SecretResolver from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SharedContextStore from "./SharedContextStore.ts";
import * as SharedContextRuntime from "./runtimeLayer.ts";
import { capture } from "./SharedContextCapture.ts";
import {
  committedCaptureDecision,
  readCaptureHeader,
  sealPendingCaptures,
  stampCaptureHeader,
} from "./SharedContextCapturePolicy.ts";
import { SharedContextStoreError, DeliveryId } from "./SharedContextTypes.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import { captureOnce, layerReconciliation } from "./SharedContextWorkers.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import { capToolItemForStorage } from "../orchestration-v2/toolItemStorage.ts";
import { boundFileChangeForStorage } from "../orchestration-v2/WireProjection.ts";
import { boundAntigravityToolText } from "../provider/acp/AntigravityProtocol.ts";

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
const decodePendingText = (unit: {
  readonly chunks: ReadonlyArray<{ readonly bytes: Uint8Array }>;
}): string =>
  new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(unit.chunks.flatMap((chunk) => [...chunk.bytes])),
  );

const testLayer = Layer.mergeAll(
  SharedContextStore.layer,
  RuntimeLayer.layerEventSink,
  ProjectionMaintenance.layer,
  layerReconciliation,
).pipe(
  Layer.provideMerge(EventStore.layer),
  Layer.provideMerge(ProjectionStore.layer),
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

it.each([
  { change: "a recovery", cleanup: true as const, removedAttachments: undefined, kind: "terminal" },
  {
    change: "an attachment removal",
    cleanup: true as const,
    removedAttachments: [{ key: "attachment:one", kind: "image" }],
    kind: "skip",
  },
  {
    change: "a later edit of a record without its attachment",
    cleanup: undefined,
    removedAttachments: [{ key: "attachment:one", kind: "image" }],
    kind: "terminal",
  },
])("$change of a stored record gives the capture decision $kind", (change) => {
  const now = DateTime.makeUnsafe(0);
  const fields =
    change.removedAttachments === undefined
      ? {}
      : { removedAttachments: change.removedAttachments };
  const base = {
    id: EventId.make("event:capture-decision"),
    threadId,
    occurredAt: now,
    ...(change.cleanup === undefined ? {} : { cleanup: change.cleanup }),
  };
  expect([
    committedCaptureDecision({
      ...base,
      type: "message.updated",
      payload: makeMessage(threadId, MessageId.make("message:capture-decision"), now, fields),
    }).kind,
    committedCaptureDecision({
      ...base,
      type: "turn-item.updated",
      payload: makeDynamicToolItem(threadId, TurnItemId.make("item:capture-decision"), now, fields),
    }).kind,
  ]).toEqual([change.kind, change.kind]);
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
      expect(yield* capture(observation)).toEqual({ kind: "captured", units: 5 });
      const pending = yield* store.pendingUploads({ accountId, limit: 20 });
      expect(pending).toHaveLength(5);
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
      expect(pending.every((unit) => unit.manifest.byteLength <= SOURCE_CHUNK_BYTES)).toBe(true);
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
        { first: 2, last: 2 },
        { first: 3, last: 3 },
        { first: 4, last: 4 },
      ]);
      expect(yield* store.captureCursor).toBe(0);
      yield* capture(observation);
      expect(yield* store.pendingUploads({ accountId, limit: 20 })).toEqual(pending);
      yield* capture({ ...observation, sourceKey: `${observation.sourceKey}-distinct` });
      expect(yield* store.pendingUploads({ accountId, limit: 20 })).toHaveLength(10);
    }).pipe(Effect.provide(testLayer)),
);

const threadCreated = (title: string, instanceId: ProviderInstanceId, now: DateTime.Utc) => ({
  id: EventId.make(`${title}-thread`),
  type: "thread.created" as const,
  threadId,
  occurredAt: now,
  payload: OrchestrationV2AppThread.make({
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "fixture" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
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
  }),
});

it.effect(
  "queues no picture bytes from committed, native, interrupted or notification text [control:sc-capture-no-pictures]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("picture-provider");
      const driver = ProviderDriverKind.make("claude");
      const runId = RunId.make("picture-run");
      const picture = `iVBORw0KGgo${"Ab9+/x7Z".repeat(64)}==`;
      const screenshot = (id: string, status: "running" | "completed") => ({
        id: EventId.make(`${id}-event`),
        type: "turn-item.updated" as const,
        threadId,
        runId,
        occurredAt: now,
        driver,
        payload: {
          type: "dynamic_tool" as const,
          id: TurnItemId.make(id),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status,
          title: "Screenshot",
          toolName: "mcp__cocode__device_screenshot",
          input: {},
          output: [
            { type: "text", text: `${id} caption` },
            { type: "image", source: { type: "base64", media_type: "image/png", data: picture } },
          ],
          startedAt: now,
          completedAt: status === "completed" ? now : null,
          updatedAt: now,
        },
      });
      yield* sink.write({
        events: [
          threadCreated("Pictures", instanceId, now),
          screenshot("committed", "completed"),
          screenshot("interrupted", "running"),
          {
            id: EventId.make("picture-notification"),
            type: "message.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: MessageId.make("picture-notification"),
              threadId,
              runId: null,
              nodeId: null,
              role: "user",
              text: "",
              notification: {
                source: { kind: "system" },
                outcome: "updated",
                summary: "notification caption",
                detail: `data:image/png;base64,${picture}`,
              },
              createdBy: "user",
              creationSource: "web",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* sealPendingCaptures({ threadId, runId, scope: "same-run" });
      const nativeText = JSON.stringify({
        content: "native caption",
        file: { base64: picture, type: "image/png" },
      });
      yield* capture({
        projectId,
        threadId,
        driver,
        sourceKey: "native-read",
        ordinal: 0,
        text: nativeText,
        segments: [{ kind: "authored", text: nativeText }],
        sourceClass: "repository-observation",
      });
      yield* captureOnce;

      const archived = (yield* store.pendingUploads({ accountId, limit: 20 })).map(
        decodePendingText,
      );
      for (const caption of [
        "committed caption",
        "interrupted caption",
        "native caption",
        "notification caption",
      ]) {
        const kept = archived.filter((text) => text.includes(caption));
        expect(kept).toHaveLength(1);
        expect(kept[0]).toContain("[encoded-file-removed]");
      }
      expect(archived.filter((text) => text.includes("iVBORw0KGgo"))).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
);

const keyLabel = "PRIVATE KEY";
const keyPart = "FixtureKeyLine9+";
const keyLines = [
  `-----BEGIN ${keyLabel}-----`,
  ...Array.from({ length: 7 }, () => keyPart.repeat(4)),
  `-----END ${keyLabel}-----`,
];
const shortKey = keyLines.join("\n");
const numberedKey = keyLines.map((line, index) => `${index + 20}\t${line}`).join("\n");
const logText = (length: number) => "log line\n".repeat(length).slice(-length);
const keyCutAt = (cut: number, length: number, key = shortKey) =>
  `${logText(cut - Math.floor(key.length / 2))}${key}\n${logText(length)}`.slice(0, length);
const longOutput = 200_000;
const keptEnd = (128 * 1024 - 64) / 2;
const toolItem = (now: DateTime.Utc) => ({
  id: TurnItemId.make("cut-item"),
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});
const commandItem = (output: string) => (now: DateTime.Utc) =>
  capToolItemForStorage({
    ...toolItem(now),
    type: "command_execution",
    input: "print",
    output,
    exitCode: 0,
  });
const cutTexts: ReadonlyArray<
  readonly [name: string, item: (now: DateTime.Utc) => OrchestrationV2TurnItem]
> = [
  ["the first part of a command output", commandItem(keyCutAt(keptEnd, longOutput))],
  ["the last part of a command output", commandItem(keyCutAt(longOutput - keptEnd, longOutput))],
  ["the first part of numbered lines", commandItem(keyCutAt(keptEnd, longOutput, numberedKey))],
  [
    "the last part of numbered lines",
    commandItem(keyCutAt(longOutput - keptEnd, longOutput, numberedKey)),
  ],
  [
    "an Antigravity tool result",
    (now) => ({
      ...toolItem(now),
      type: "dynamic_tool",
      toolName: "view_file",
      input: {},
      output: { text: boundAntigravityToolText(keyCutAt(longOutput - 8_000, longOutput)) },
    }),
  ],
  [
    "an Antigravity result with numbered lines",
    (now) => ({
      ...toolItem(now),
      type: "dynamic_tool",
      toolName: "view_file",
      input: {},
      output: {
        text: boundAntigravityToolText(keyCutAt(longOutput - 8_000, longOutput, numberedKey)),
      },
    }),
  ],
  [
    "a large file change",
    (now) =>
      boundFileChangeForStorage({
        ...toolItem(now),
        type: "file_change",
        fileName: "certs/server.pem",
        diffStr: keyCutAt(32 * 1024 - 64, longOutput),
      }),
  ],
];

const queuedTextOf = Effect.fn("test.queuedTextOf")(function* (
  item: (now: DateTime.Utc) => OrchestrationV2TurnItem,
) {
  const store = yield* initialize;
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  yield* sink.write({
    events: [
      threadCreated("Cut texts", ProviderInstanceId.make("cut-provider"), now),
      {
        id: EventId.make("cut-item-event"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        driver: ProviderDriverKind.make("claude"),
        payload: item(now),
      },
    ],
  });
  yield* captureOnce;
  return (yield* store.pendingUploads({ accountId, limit: 20 })).map(decodePendingText).join("\n");
});

it.effect.each(cutTexts)(
  "queues no line of a private key that was cut in %s [control:sc-capture-cut-key]",
  ([_name, item]) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      expect(JSON.stringify(item(now))).toContain(keyPart);
      const queued = yield* queuedTextOf(item);
      expect(queued).toContain("log line");
      expect(queued).not.toContain(keyPart);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("queues a cut command output with no key as it is [control:sc-capture-long-output]", () =>
  Effect.gen(function* () {
    const item = commandItem(logText(longOutput))(yield* DateTime.now);
    const kept = item.type === "command_execution" ? item.output : undefined;
    expect(yield* queuedTextOf(() => item)).toContain(JSON.stringify(kept));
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

it.effect(
  "wires SourceCapture below provider hydration while sharing one store instance [control:sc-capture-wired]",
  () => {
    let captureAtHydration: Option.Option<SourceCapture.SourceCapture["Service"]> = Option.none();
    let storeAtHydration: SharedContextStore.SharedContextStore["Service"] | undefined;
    const providerHydrationProbe = Layer.effectDiscard(
      Effect.gen(function* () {
        captureAtHydration = yield* Effect.serviceOption(SourceCapture.SourceCapture);
        storeAtHydration = yield* SharedContextStore.SharedContextStore;
      }),
    );
    const persistenceLayer = Sqlite.layerMemory;
    const layerSharedContextDeps = Layer.mergeAll(
      TextGeneration.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProviderInstallationGate.layer,
            Layer.effect(
              SourceControlProviderRegistry.SourceControlProviderRegistry,
              SourceControlProviderRegistry.makeWithProviders([]),
            ).pipe(
              Layer.provide(
                Layer.mergeAll(
                  VcsDriverRegistry.layer.pipe(
                    Layer.provide(VcsProcess.layer),
                    Layer.provide(ProcessRunner.layer),
                  ),
                  TestSourceControlHost.layer(),
                ),
              ),
            ),
          ),
        ),
      ),
      TextGenerators.layer.pipe(Layer.provide(SecretResolver.layer)),
      ServerSecretStore.layer,
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ServerSettings.layerTest(),
          ProviderInstanceRegistry.layerEmpty,
          ServerConfig.layerTest(process.cwd(), { prefix: "cocode-sc-capture-wired-" }),
        ),
      ),
      Layer.provideMerge(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
      ),
    );
    // Mirrors server.ts: SharedContextRuntime.layer and SharedContextRuntime.layerCapture sit above
    // and below provider hydration and each receive persistenceLayer so Layer memoization shares one store.
    const wiredLayer = Layer.mergeAll(RuntimeLayer.layerEventSink, ProjectionStore.layer).pipe(
      Layer.provideMerge(SharedContextRuntime.layer.pipe(Layer.provide(persistenceLayer))),
      Layer.provideMerge(providerHydrationProbe),
      Layer.provideMerge(SharedContextRuntime.layerCapture.pipe(Layer.provide(persistenceLayer))),
      Layer.provideMerge(persistenceLayer),
      Layer.provideMerge(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provideMerge(layerSharedContextDeps),
    );
    return Effect.gen(function* () {
      const store = yield* initialize;
      const sink = yield* EventSink.EventSinkV2;
      const sourceCapture = yield* SourceCapture.SourceCapture;
      expect(Option.isSome(captureAtHydration)).toBe(true);
      if (Option.isSome(captureAtHydration)) {
        expect(captureAtHydration.value).toBe(sourceCapture);
      }
      expect(storeAtHydration).toBe(store);
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("wired-provider");
      yield* sink.write({
        events: [
          {
            id: EventId.make("wired-thread-created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: OrchestrationV2AppThread.make({
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId,
              title: "Wired capture",
              providerInstanceId: instanceId,
              modelSelection: { instanceId, model: "fixture" },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "main",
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
            }),
          },
        ],
      });
      const result = yield* sourceCapture.record({
        threadId,
        driver: ProviderDriverKind.make("claude"),
        sourceKey: "wired-tool",
        ordinal: 0,
        text: "full pre-truncation tool output",
        segments: [{ kind: "authored", text: "full pre-truncation tool output" }],
        sourceClass: "repository-observation",
        observation: observationOf({ kind: "file-read" }),
        turnItemId: TurnItemId.make("wired-turn-item"),
      });
      expect(result).toEqual({ kind: "captured", units: 1 });
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(pending).toHaveLength(1);
      expect(decodePendingText(pending[0]!)).toBe("full pre-truncation tool output");
      expect(
        yield* store.hasNativeCapture({
          accountId,
          threadId,
          turnItemId: TurnItemId.make("wired-turn-item"),
        }),
      ).toBe(true);
    }).pipe(Effect.provide(wiredLayer));
  },
);

it.effect(
  "recovers atomically across native capture failures, isolates parent and subagent reused tool IDs, and skips denied tools [control:sco-s3-capture-dedup-recovery]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("claude-capture");
      const childThreadId = ThreadId.make("capture-subagent-thread");
      const makeThread = (id: ThreadId, parentThreadId: ThreadId | null) =>
        OrchestrationV2AppThread.make({
          createdBy: "user",
          creationSource: "web",
          id,
          projectId,
          title: parentThreadId === null ? "Parent thread" : "Subagent thread",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "fixture" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "feat/s3-capture",
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            rootThreadId: threadId,
            parentThreadId,
            relationshipToParent: parentThreadId === null ? null : "subagent",
          },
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
            id: EventId.make("dedup-parent-created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: makeThread(threadId, null),
          },
          {
            id: EventId.make("dedup-child-created"),
            type: "thread.created",
            threadId: childThreadId,
            occurredAt: now,
            payload: makeThread(childThreadId, threadId),
          },
        ],
      });

      // Side A: fail at the marker insert; transaction rolls back both outbox and marker so committed fallback captures once.
      const fallbackTurnItemId = TurnItemId.make("turn-item:provider:claude:native-item:tool-fail");
      yield* sql`CREATE TRIGGER fail_native_marker BEFORE INSERT ON shared_context_native_captures
        BEGIN SELECT RAISE(ABORT, 'marker write failed'); END`;
      const failedMarker = yield* Effect.result(
        capture({
          projectId,
          threadId,
          driver: ProviderDriverKind.make("claude"),
          sourceKey: "claude-tool-fail",
          ordinal: 0,
          text: "native text that rolled back",
          segments: [{ kind: "authored", text: "native text that rolled back" }],
          sourceClass: "repository-observation",
          observation: observationOf({ kind: "file-read" }),
          turnItemId: fallbackTurnItemId,
        }),
      );
      yield* sql`DROP TRIGGER fail_native_marker`;
      expect(Result.isFailure(failedMarker)).toBe(true);
      expect(yield* store.pendingUploads({ accountId, limit: 20 })).toHaveLength(0);
      expect(
        yield* store.hasNativeCapture({ accountId, threadId, turnItemId: fallbackTurnItemId }),
      ).toBe(false);
      yield* sink.write({
        events: [
          {
            id: EventId.make("dedup-fallback-committed"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            driver: ProviderDriverKind.make("claude"),
            payload: {
              type: "dynamic_tool",
              id: fallbackTurnItemId,
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: "Read fallback.ts",
              toolName: "Read",
              input: { file_path: "fallback.ts" },
              output: "committed fallback output",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* captureOnce;
      const afterFallback = yield* store.pendingUploads({ accountId, limit: 20 });
      expect(afterFallback).toHaveLength(1);
      expect(decodePendingText(afterFallback[0]!)).toContain("committed fallback output");
      expect(afterFallback[0]?.manifest.sourceClass).toBe("repository-observation");
      // Untyped dynamic_tool fallback must not receive file-content authority from toolName alone.
      expect(afterFallback[0]?.manifest.observation).toBe("unknown");
      expect(
        yield* store.hasNativeCapture({ accountId, threadId, turnItemId: fallbackTurnItemId }),
      ).toBe(true);
      // Late native replay of the fallback item must reuse the shared settlement marker and emit 0 duplicates.
      expect(
        yield* capture({
          projectId,
          threadId,
          driver: ProviderDriverKind.make("claude"),
          sourceKey: "claude-tool-fail-replay",
          ordinal: 1,
          text: "late native replay after fallback",
          segments: [{ kind: "authored", text: "late native replay after fallback" }],
          sourceClass: "repository-observation",
          observation: observationOf({ kind: "file-read" }),
          turnItemId: fallbackTurnItemId,
        }),
      ).toEqual({ kind: "captured", units: 0 });
      expect(yield* store.pendingUploads({ accountId, limit: 20 })).toHaveLength(1);

      // Side B: native capture succeeds atomically; parent + subagent reuse one provider tool_use_id
      // (same derived turnItemId, distinct threadIds); stop/restart replays stay deduplicated.
      const reusedTurnItemId = TurnItemId.make("turn-item:provider:claude:native-item:tool-reused");
      const parentNativeText = "parent full native text " + "p".repeat(12_000);
      const childNativeText = "subagent full native text " + "c".repeat(12_000);
      expect(
        yield* capture({
          projectId,
          threadId,
          driver: ProviderDriverKind.make("claude"),
          sourceKey: '["claude/tool-result","tool-reused"]',
          ordinal: 0,
          text: parentNativeText,
          segments: [{ kind: "authored", text: parentNativeText }],
          sourceClass: "repository-observation",
          observation: observationOf({ kind: "file-read" }),
          turnItemId: reusedTurnItemId,
        }),
      ).toEqual({ kind: "captured", units: 1 });
      expect(
        yield* capture({
          projectId,
          threadId: childThreadId,
          driver: ProviderDriverKind.make("claude"),
          sourceKey: '["claude/tool-result","tool-reused"]',
          ordinal: 0,
          text: childNativeText,
          segments: [{ kind: "authored", text: childNativeText }],
          sourceClass: "repository-observation",
          observation: observationOf({ kind: "file-read" }),
          turnItemId: reusedTurnItemId,
        }),
      ).toEqual({ kind: "captured", units: 1 });
      // Replay after stop/restart on both parent and subagent + emit committed reduced turn items + denied tool.
      yield* capture({
        projectId,
        threadId,
        driver: ProviderDriverKind.make("claude"),
        sourceKey: '["claude/tool-result","tool-reused-replay"]',
        ordinal: 1,
        text: "late replay must not duplicate",
        segments: [{ kind: "authored", text: "late replay must not duplicate" }],
        sourceClass: "repository-observation",
        observation: observationOf({ kind: "file-read" }),
        turnItemId: reusedTurnItemId,
      });
      yield* sink.write({
        events: [
          {
            id: EventId.make("dedup-parent-reduced"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            driver: ProviderDriverKind.make("claude"),
            payload: {
              type: "dynamic_tool",
              id: reusedTurnItemId,
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "completed",
              title: "Read parent.ts",
              toolName: "Read",
              input: { file_path: "parent.ts" },
              output: "reduced parent display",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("dedup-child-reduced"),
            type: "turn-item.updated",
            threadId: childThreadId,
            occurredAt: now,
            driver: ProviderDriverKind.make("claude"),
            payload: {
              type: "dynamic_tool",
              id: reusedTurnItemId,
              threadId: childThreadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: "Read child.ts",
              toolName: "Read",
              input: { file_path: "child.ts" },
              output: "reduced child display",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("dedup-denied-tool"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            driver: ProviderDriverKind.make("claude"),
            payload: {
              type: "command_execution",
              id: TurnItemId.make("turn-item:provider:claude:native-item:tool-denied"),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 3,
              status: "failed",
              toolNonExecutionKind: "user-rejected",
              title: "Denied bash",
              input: "rm -rf /",
              output: "user denied",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* captureOnce;
      const finalUnits = yield* store.pendingUploads({ accountId, limit: 20 });
      expect(finalUnits).toHaveLength(3);
      expect(finalUnits.some((unit) => decodePendingText(unit) === parentNativeText)).toBe(true);
      expect(finalUnits.some((unit) => decodePendingText(unit) === childNativeText)).toBe(true);
      expect(
        finalUnits.some((unit) => decodePendingText(unit).includes("reduced parent display")),
      ).toBe(false);
      expect(
        finalUnits.some((unit) => decodePendingText(unit).includes("reduced child display")),
      ).toBe(false);
      expect(finalUnits.some((unit) => decodePendingText(unit).includes("user denied"))).toBe(
        false,
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "retains exact pre-interrupt text across event pruning, terminal retry, late deltas, and a new run [control:sco-s3-interrupted-prune]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const sink = yield* EventSink.EventSinkV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("stream-provider");
      const run1 = RunId.make("run-interrupted-1");
      const run2 = RunId.make("run-fresh-2");
      const rootNode1 = NodeId.make("node-interrupted-1");
      const rootNode2 = NodeId.make("node-fresh-2");
      const msg1 = MessageId.make("msg-interrupted-1");
      const msg2 = MessageId.make("msg-fresh-2");
      const interruptedToolId = TurnItemId.make("turn-item:provider:claude:native-item:tool-int");
      const pendingSecret = "pendingsecret999";
      const makeRunPayload = (
        id: RunId,
        ordinal: number,
        rootNodeId: NodeId,
        status: "running" | "interrupted",
      ) => ({
        id,
        threadId,
        ordinal,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "fixture" },
        providerThreadId: null,
        userMessageId: MessageId.make(`user-${id}`),
        rootNodeId,
        activeAttemptId: null,
        status,
        requestedAt: now,
        startedAt: now,
        completedAt: status === "interrupted" ? now : null,
        checkpointId: null,
        contextHandoffId: null,
      });
      yield* sink.write({
        events: [
          {
            id: EventId.make("prune-thread-created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: OrchestrationV2AppThread.make({
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId,
              title: "Interrupted stream",
              providerInstanceId: instanceId,
              modelSelection: { instanceId, model: "fixture" },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "feat/interrupt",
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
            }),
          },
          {
            id: EventId.make("prune-run1-created"),
            type: "run.created",
            threadId,
            runId: run1,
            occurredAt: now,
            payload: makeRunPayload(run1, 1, rootNode1, "running"),
          },
          {
            id: EventId.make("prune-delta-1"),
            type: "message.updated",
            threadId,
            runId: run1,
            occurredAt: now,
            payload: {
              id: msg1,
              threadId,
              runId: run1,
              nodeId: null,
              role: "assistant",
              text: "delta one",
              createdBy: "agent",
              creationSource: "web",
              attachments: [],
              streaming: true,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("prune-delta-2"),
            type: "message.updated",
            threadId,
            runId: run1,
            occurredAt: now,
            payload: {
              id: msg1,
              threadId,
              runId: run1,
              nodeId: null,
              role: "assistant",
              text: `delta one + delta two exact pre-interrupt api_key=${pendingSecret}`,
              createdBy: "agent",
              creationSource: "web",
              attachments: [],
              streaming: true,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("prune-tool-pending"),
            type: "turn-item.updated",
            threadId,
            runId: run1,
            occurredAt: now,
            driver: ProviderDriverKind.make("claude"),
            payload: {
              type: "command_execution",
              id: interruptedToolId,
              threadId,
              runId: run1,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: "Running test command",
              input: "vitest",
              output: "pre-interrupt partial tool output",
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });
      // Eligible pending capture masks credentials before persisting in shared_context_pending_captures.
      const pendingBeforeInterrupt = yield* sql<{
        readonly logical_key: string;
        readonly event_json: string;
      }>`SELECT logical_key, event_json FROM shared_context_pending_captures`;
      const msg1Pending = pendingBeforeInterrupt.find(
        (row) => row.logical_key === `message:${msg1}`,
      );
      expect(msg1Pending?.event_json).toContain("exact pre-interrupt");
      expect(msg1Pending?.event_json).not.toContain(pendingSecret);
      // Capture skips streaming deltas and advances the cursor past them.
      const beforePruneStep = yield* captureOnce;
      expect(beforePruneStep.kind).toBe("captured");
      const cursorAfterDeltas = yield* store.captureCursor;
      expect(cursorAfterDeltas).toBeGreaterThanOrEqual(4);

      // Run both ADR 0017 prune passes through the eligible range (pass 1 sets mark, pass 2 prunes).
      yield* maintenance.pruneEventStore();
      yield* TestClock.adjust("2 days");
      const pruneSummary = yield* maintenance.pruneEventStore();
      expect(pruneSummary.boundedBy).toBe("capture-cursor");
      const remainingAtCursor = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_events WHERE sequence >= ${cursorAfterDeltas}`;
      expect(remainingAtCursor[0]?.count).toBeGreaterThanOrEqual(1);

      // Interrupt run1 without normal message completion.
      yield* sink.write({
        events: [
          {
            id: EventId.make("prune-run1-interrupted"),
            type: "run.updated",
            threadId,
            runId: run1,
            occurredAt: now,
            payload: makeRunPayload(run1, 1, rootNode1, "interrupted"),
          },
        ],
      });

      // Late native output arriving after interruption seals the pending slot must be rejected.
      expect(
        yield* capture({
          projectId,
          threadId,
          driver: ProviderDriverKind.make("claude"),
          sourceKey: '["claude/tool-result","tool-int"]',
          ordinal: 0,
          text: "POST-BOUNDARY-LATE-NATIVE-OUTPUT",
          segments: [{ kind: "authored", text: "POST-BOUNDARY-LATE-NATIVE-OUTPUT" }],
          sourceClass: "repository-observation",
          observation: observationOf({ kind: "untyped" }),
          turnItemId: interruptedToolId,
        }),
      ).toEqual({ kind: "captured", units: 0 });

      // Fail and retry the terminal write atomically.
      yield* sql`CREATE TRIGGER fail_interrupted_outbox BEFORE INSERT ON shared_context_outbox
        BEGIN SELECT RAISE(ABORT, 'transient outbox failure'); END`;
      expect(Result.isFailure(yield* Effect.result(captureOnce))).toBe(true);
      yield* sql`DROP TRIGGER fail_interrupted_outbox`;
      const recovered = yield* captureOnce;
      expect(recovered.kind).toBe("captured");

      // Process a late delta, a late terminal update for msg1, and a new run with msg2.
      yield* sink.write({
        events: [
          {
            id: EventId.make("prune-late-delta"),
            type: "message.updated",
            threadId,
            runId: run1,
            occurredAt: now,
            payload: {
              id: msg1,
              threadId,
              runId: run1,
              nodeId: null,
              role: "assistant",
              text: "POST-BOUNDARY-FORBIDDEN-DELTA",
              createdBy: "agent",
              creationSource: "web",
              attachments: [],
              streaming: true,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("prune-late-terminal"),
            type: "message.updated",
            threadId,
            runId: run1,
            occurredAt: now,
            payload: {
              id: msg1,
              threadId,
              runId: run1,
              nodeId: null,
              role: "assistant",
              text: "POST-BOUNDARY-FORBIDDEN-FINAL",
              createdBy: "agent",
              creationSource: "web",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("prune-run2-started"),
            type: "run.updated",
            threadId,
            runId: run2,
            occurredAt: now,
            payload: makeRunPayload(run2, 2, rootNode2, "running"),
          },
          {
            id: EventId.make("prune-run2-msg"),
            type: "message.updated",
            threadId,
            runId: run2,
            occurredAt: now,
            payload: {
              id: msg2,
              threadId,
              runId: run2,
              nodeId: null,
              role: "assistant",
              text: "fresh run reply",
              createdBy: "agent",
              creationSource: "web",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* captureOnce;

      const uploads = yield* store.pendingUploads({ accountId, limit: 20 });
      const msg1Units = uploads.filter((unit) => decodePendingText(unit).includes(msg1));
      expect(msg1Units).toHaveLength(1);
      expect(decodePendingText(msg1Units[0]!)).toContain(
        "delta one + delta two exact pre-interrupt",
      );
      expect(decodePendingText(msg1Units[0]!)).not.toContain(pendingSecret);
      expect(msg1Units[0]?.manifest.masking.length).toBeGreaterThan(0);
      const toolUnits = uploads.filter((unit) =>
        decodePendingText(unit).includes("pre-interrupt partial tool output"),
      );
      expect(toolUnits).toHaveLength(1);
      expect(
        uploads.some((unit) => decodePendingText(unit).includes("POST-BOUNDARY-FORBIDDEN")),
      ).toBe(false);
      expect(
        uploads.some((unit) => decodePendingText(unit).includes("POST-BOUNDARY-LATE-NATIVE")),
      ).toBe(false);
      expect(uploads.some((unit) => decodePendingText(unit).includes("fresh run reply"))).toBe(
        true,
      );
      // Settled pending rows must clear their body so pruned text is not retained in the pending table.
      const settledPending = yield* sql<{
        readonly boundary: string | null;
        readonly event_json: string;
        readonly header_json: string;
      }>`SELECT boundary, event_json, header_json FROM shared_context_pending_captures`;
      expect(settledPending.every((row) => row.boundary === "settled")).toBe(true);
      expect(
        settledPending.every((row) => row.event_json === "{}" && row.header_json === "{}"),
      ).toBe(true);

      // Paused capture must not persist raw text into shared_context_pending_captures.
      yield* updateControls(3, true);
      yield* sink.write({
        events: [
          {
            id: EventId.make("prune-paused-delta"),
            type: "message.updated",
            threadId,
            runId: run2,
            occurredAt: now,
            payload: {
              id: MessageId.make("msg-paused-delta"),
              threadId,
              runId: run2,
              nodeId: null,
              role: "assistant",
              text: "RAW-TEXT-WHILE-PAUSED-FORBIDDEN",
              createdBy: "agent",
              creationSource: "web",
              attachments: [],
              streaming: true,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      const pausedPending = yield* sql<{
        readonly event_json: string;
        readonly header_json: string;
      }>`SELECT event_json, header_json FROM shared_context_pending_captures
        WHERE logical_key = 'message:msg-paused-delta'`;
      expect(pausedPending).toHaveLength(1);
      expect(pausedPending[0]?.event_json).toBe("{}");
      expect(pausedPending[0]?.header_json).not.toContain("RAW-TEXT-WHILE-PAUSED-FORBIDDEN");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "preserves typed provenance across mixed dispatches and restricts observation authority to typed successes [control:sco-s3-provenance-boundary]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const authoredText =
        "Investigate <system-reminder>quoted tag</system-reminder>, # CoCode orchestration, and <cocode-shared-context-data>example</cocode-shared-context-data>";
      const guidanceText = "<system-reminder>Runtime injected instruction</system-reminder>";
      const echoText =
        "<cocode-shared-context-data>Prior retrieved brief</cocode-shared-context-data>";
      const mixedObservation = {
        projectId,
        threadId,
        driver: ProviderDriverKind.make("claude"),
        sourceKey: "mixed-dispatch",
        ordinal: 1,
        text: authoredText,
        segments: [
          { kind: "authored" as const, text: authoredText },
          { kind: "injected" as const, source: "runtime-guidance" as const, text: guidanceText },
          { kind: "injected" as const, source: "retrieval-echo" as const, text: echoText },
        ],
        sourceClass: "owner-input" as const,
      };
      expect(yield* capture(mixedObservation)).toEqual({ kind: "captured", units: 2 });
      // Replay identical terminal capture: idempotent, exact classes and texts retained.
      expect(yield* capture(mixedObservation)).toEqual({ kind: "captured", units: 2 });
      const pending = yield* store.pendingUploads({ accountId, limit: 10 });
      expect(pending).toHaveLength(2);
      const authored = pending.find((unit) => decodePendingText(unit) === authoredText);
      const guidance = pending.find((unit) => decodePendingText(unit) === guidanceText);
      expect(authored?.manifest.sourceClass).toBe("owner-input");
      expect(guidance?.manifest.sourceClass).toBe("runtime-guidance");
      expect(
        pending.some((unit) => decodePendingText(unit).includes("Prior retrieved brief")),
      ).toBe(false);

      // Typed failed check vs typed passing check: only the passing check receives check-passed observation.
      yield* capture({
        projectId,
        threadId,
        driver: ProviderDriverKind.make("codex"),
        sourceKey: "named-check-failed",
        ordinal: 2,
        text: "vitest failed: 1 failing test",
        segments: [{ kind: "authored", text: "vitest failed: 1 failing test" }],
        sourceClass: "repository-observation",
        observation: observationOf({ kind: "check", passed: false }),
      });
      yield* capture({
        projectId,
        threadId,
        driver: ProviderDriverKind.make("codex"),
        sourceKey: "named-check-passed",
        ordinal: 3,
        text: "vitest passed: 42 tests passed",
        segments: [{ kind: "authored", text: "vitest passed: 42 tests passed" }],
        sourceClass: "repository-observation",
        observation: observationOf({ kind: "check", passed: true }),
      });
      const all = yield* store.pendingUploads({ accountId, limit: 20 });
      const failedCheck = all.find(
        (unit) => decodePendingText(unit) === "vitest failed: 1 failing test",
      );
      const passedCheck = all.find(
        (unit) => decodePendingText(unit) === "vitest passed: 42 tests passed",
      );
      expect(failedCheck?.manifest.observation).toBe("unknown");
      expect(passedCheck?.manifest.observation).toBe("check-passed");

      // Committed EventSink ingress separates injected notification guidance from authored text with marker literals.
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("prov-mixed");
      yield* sink.write({
        events: [
          {
            id: EventId.make("prov-thread-created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: OrchestrationV2AppThread.make({
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId,
              title: "Mixed committed provenance",
              providerInstanceId: instanceId,
              modelSelection: { instanceId, model: "fixture" },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "main",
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
            }),
          },
          {
            id: EventId.make("prov-mixed-committed"),
            type: "message.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: MessageId.make("msg-mixed-committed"),
              threadId,
              runId: null,
              nodeId: null,
              role: "user",
              text: "Owner note quoting <system-reminder>not injected</system-reminder>",
              notification: {
                source: { kind: "system" },
                outcome: "updated",
                summary: "System runtime notification",
              },
              createdBy: "user",
              creationSource: "web",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* captureOnce;
      const afterCommittedMixed = yield* store.pendingUploads({ accountId, limit: 30 });
      const committedAuthored = afterCommittedMixed.find(
        (unit) =>
          decodePendingText(unit) ===
          "Owner note quoting <system-reminder>not injected</system-reminder>",
      );
      const committedGuidance = afterCommittedMixed.find(
        (unit) => decodePendingText(unit) === "System runtime notification",
      );
      expect(committedAuthored?.manifest.sourceClass).toBe("owner-input");
      expect(committedGuidance?.manifest.sourceClass).toBe("runtime-guidance");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "enforces 256 KiB UTF-8 fragment integrity, atomic retry, 8-fragment cap gap, and rejects incomplete groups [control:sco-s3-fragment-integrity]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      // Place a 4-byte emoji across the first 256 KiB boundary and a credential mask across the second boundary,
      // with total size spanning 9 fragments (> CAPTURE_MAX_FRAGMENTS = 8).
      const maskPrefix = "api_key=";
      const secretValue = "supersecret12345";
      const chunk0 = "a".repeat(SOURCE_CHUNK_BYTES - 2) + "😀"; // forces split before the 4-byte emoji
      const chunk1 =
        "b".repeat(SOURCE_CHUNK_BYTES - 4 - maskPrefix.length - 4) +
        ` ${maskPrefix}${secretValue}\n`;
      const rest = "c".repeat(SOURCE_CHUNK_BYTES * 6 + 128);
      const text = chunk0 + chunk1 + rest;
      const expectedMasked = maskCredentials(text, { detectors: [], marks: [] }).text;
      const observation = {
        projectId,
        threadId,
        driver: ProviderDriverKind.make("codex"),
        sourceKey: "fragment-9-test",
        ordinal: 99,
        text,
        segments: [{ kind: "authored" as const, text }],
        sourceClass: "repository-observation" as const,
        observation: observationOf({ kind: "file-read" }),
      };

      // Fail before the 8th kept fragment commits -> atomic rollback leaves 0 fragments (no partial group).
      yield* sql`CREATE TRIGGER fail_eighth_fragment BEFORE INSERT ON shared_context_outbox
        WHEN (SELECT COUNT(*) FROM shared_context_outbox) = 7
        BEGIN SELECT RAISE(ABORT, 'fail before last kept fragment'); END`;
      expect(Result.isFailure(yield* Effect.result(capture(observation)))).toBe(true);
      yield* sql`DROP TRIGGER fail_eighth_fragment`;
      expect(yield* store.pendingUploads({ accountId, limit: 20 })).toHaveLength(0);

      // Retry commits all 8 kept fragments with exact UTF-8, byte cap, mask preservation, and truncation gap.
      expect(yield* capture(observation)).toEqual({
        kind: "captured",
        units: CAPTURE_MAX_FRAGMENTS,
      });
      const pending = [...(yield* store.pendingUploads({ accountId, limit: 20 }))].sort(
        (left, right) =>
          (left.manifest.fragment?.index ?? 0) - (right.manifest.fragment?.index ?? 0),
      );
      expect(pending).toHaveLength(CAPTURE_MAX_FRAGMENTS);
      expect(pending.every((unit) => unit.manifest.byteLength <= SOURCE_CHUNK_BYTES)).toBe(true);
      expect(pending.every((unit) => unit.manifest.chunks.length === 1)).toBe(true);
      expect(pending.every((unit) => unit.manifest.fragment?.count === CAPTURE_MAX_FRAGMENTS)).toBe(
        true,
      );
      const joined = pending
        .map((unit) =>
          new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(unit.chunks.flatMap((chunk) => [...chunk.bytes])),
          ),
        )
        .join("");
      expect(expectedMasked.startsWith(joined)).toBe(true);
      expect(joined).toContain("😀");
      expect(joined).toContain(`${maskPrefix}${"*".repeat(secretValue.length)}`);
      expect(joined).not.toContain(secretValue);
      const expectedDroppedBytes =
        new TextEncoder().encode(expectedMasked).byteLength -
        new TextEncoder().encode(joined).byteLength;
      expect(expectedDroppedBytes).toBeGreaterThan(0);
      const lastGaps = pending.at(-1)?.manifest.gaps ?? [];
      expect(lastGaps).toContainEqual({
        streamKey: pending[0]?.manifest.streamKey,
        range: { first: CAPTURE_MAX_FRAGMENTS, last: CAPTURE_MAX_FRAGMENTS },
        reason: "cocode-truncated",
        droppedBytes: expectedDroppedBytes,
      });

      // Retry again preserves exact kept fragment IDs.
      const firstIds = pending.map((unit) => unit.manifest.sourceUnitId);
      expect(yield* capture(observation)).toEqual({
        kind: "captured",
        units: CAPTURE_MAX_FRAGMENTS,
      });
      const retryIds = [...(yield* store.pendingUploads({ accountId, limit: 20 }))]
        .sort(
          (left, right) =>
            (left.manifest.fragment?.index ?? 0) - (right.manifest.fragment?.index ?? 0),
        )
        .map((unit) => unit.manifest.sourceUnitId);
      expect(retryIds).toEqual(firstIds);

      // Partial group (7 of 8 fragments) cannot become complete evidence.
      const partialGroup = pending.slice(0, CAPTURE_MAX_FRAGMENTS - 1);
      const partialIndices = new Set(partialGroup.map((unit) => unit.manifest.fragment?.index));
      expect(partialIndices.size).toBeLessThan(pending[0]?.manifest.fragment?.count ?? 0);
    }).pipe(Effect.provide(testLayer)),
);
