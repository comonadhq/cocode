import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  OrchestrationV2DomainEventJson,
  type OrchestrationV2StoredEvent,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import {
  AccountId,
  SharedProjectId,
  AccountRevision,
  BindingId,
  SyncEpoch,
  ChangeId,
  SourceUnitManifest,
  HydratedEntity,
  StagedChunk,
  PublicationEnvelope,
  RecordId,
  ClaimEpoch,
  DayDreamRunId,
  ContentDigest,
  BindingView,
  ImportGrant,
  PullResult,
  HydrateResult,
  ClaimResult,
  EvidenceRef,
  InputOutcome,
  PublicationReceipt,
  RenewClaimResult,
  SourceUnitId,
  type DayDreamReadiness,
  type SyncCursor,
} from "@cocode/contracts/sharedContext";
import { maskCredentials } from "@cocode/shared/sharedContext/capture";
import {
  DAY_DREAM_BOUNDS,
  EMPTY_BATCH_LOAD,
  fitsBatch,
} from "@cocode/shared/sharedContext/routine";
import { bindGrant, parseArtifact } from "@cocode/shared/sharedContext/importArtifacts";
import { entityKey, type CachedEntity } from "./sync.ts";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { RELAY_URL_SECRET, RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "../cloud/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Client from "./SharedContextRelayClient.ts";
import * as Store from "./SharedContextStore.ts";
import * as Workers from "./SharedContextWorkers.ts";
import * as DistillRunner from "./DistillRunner.ts";
import * as RoutineStore from "./SharedContextRoutineStore.ts";
import * as SharedContextRuntime from "./runtimeLayer.ts";
import { capture } from "./SharedContextCapture.ts";
import {
  loadCapturePolicy,
  readCaptureHeader,
  stampCaptureHeader,
} from "./SharedContextCapturePolicy.ts";

const accountId = Schema.decodeSync(AccountId);
const projectId = Schema.decodeSync(SharedProjectId);
const localProjectId = Schema.decodeSync(ProjectId);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const revision = Schema.decodeSync(AccountRevision);
const bindingId = Schema.decodeSync(BindingId);
const epoch = Schema.decodeSync(SyncEpoch);
const changeId = Schema.decodeSync(ChangeId);
const manifest = Schema.decodeUnknownSync(SourceUnitManifest);
const hydrated = Schema.decodeUnknownSync(HydratedEntity);
const staged = Schema.decodeUnknownSync(StagedChunk);
const publication = Schema.decodeUnknownSync(PublicationEnvelope);
const recordId = Schema.decodeSync(RecordId);
const decodeConnectionStamp = Schema.decodeEffect(Client.RelayConnectionStamp);
const decodeBindingView = Schema.decodeEffect(BindingView);
const decodeImportGrant = Schema.decodeEffect(ImportGrant);
const decodeClaimResult = Schema.decodeUnknownSync(ClaimResult);
const decodeRenewResult = Schema.decodeUnknownSync(RenewClaimResult);
const decodePublicationReceipt = Schema.decodeUnknownSync(PublicationReceipt);
const decodeInputOutcome = Schema.decodeUnknownSync(InputOutcome);
const LegacyInputOutcome = Schema.Struct({
  input: EvidenceRef,
  outcome: Schema.Literals(["processed", "failed", "ineligible", "cancelled"]),
  reason: Schema.optional(
    Schema.Literals([
      "generation-failed",
      "deleted",
      "suppressed",
      "disabled",
      "link-revoked",
      "stale-revision",
      "unavailable",
      "budget",
      "runtime-origin",
      "echo-origin",
      "invalid-output",
      "timeout",
      "output-too-large",
    ]),
  ),
});
const decodeLegacyInputOutcome = Schema.decodeUnknownSync(LegacyInputOutcome);
const isInputOutcome = Schema.is(InputOutcome);
const modelReady = Effect.succeed<DayDreamReadiness>({
  _tag: "ready",
  provider: "Codex",
  model: "GPT-5",
  replaces: null,
});
const decodeJournalRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ account_id: AccountId, journal_json: Schema.String })),
);
const decodeOutboxRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ manifest_json: Schema.fromJsonString(SourceUnitManifest) })),
);
interface Request {
  readonly path: string;
  readonly body: unknown;
  readonly environmentId: EnvironmentId;
}
const workerLayer = (
  respond: (
    request: Request,
    secrets: ServerSecretStore.ServerSecretStore["Service"],
  ) => Promise<Response>,
  persistence: ReturnType<typeof Sqlite.layerFromPath> = Sqlite.layerMemory,
  config = ServerConfig.layerTest(process.cwd(), { prefix: "cocode-shared-workers-" }),
) => {
  const transport = Layer.effect(
    FetchHttpClient.Fetch,
    Effect.gen(function* () {
      const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const environmentId = yield* identity.getEnvironmentId;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      return Object.assign(
        (
          input: Parameters<typeof globalThis.fetch>[0],
          init?: Parameters<typeof globalThis.fetch>[1],
        ) => {
          const raw = init?.body;
          const body =
            typeof raw === "string"
              ? decodeJson(raw)
              : raw instanceof Uint8Array
                ? decodeJson(new TextDecoder().decode(raw))
                : null;
          return respond({ path: new URL(String(input)).pathname, body, environmentId }, secrets);
        },
        { preconnect: () => {} },
      );
    }),
  );
  return Layer.mergeAll(
    Store.layer,
    Client.layer,
    RoutineStore.layer,
    Workers.layerReconciliation,
    Workers.layerClaimGates,
  ).pipe(
    Layer.provideMerge(transport),
    Layer.provideMerge(Layer.merge(ServerSecretStore.layer, ServerEnvironment.layerIdentity)),
    Layer.provideMerge(persistence),
    Layer.provideMerge(config),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};
const link = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* secrets.set(RELAY_URL_SECRET, new TextEncoder().encode("https://relay.example.test"));
  yield* secrets.set(
    RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
    new TextEncoder().encode("fixture-credential"),
  );
});
const capturedText = Effect.fn("test.capturedText")(function* (text: string) {
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;
  const digests = yield* Digest.Digest;
  const body = maskCredentials(text, { detectors: [], marks: [] });
  const bytes = new TextEncoder().encode(body.text);
  const digest = Hex.encode(yield* digests.digest(Digest.sha256, bytes));
  return {
    accountId: accountId("account-one"),
    body,
    manifest: manifest({
      sourceUnitId: "source-one",
      sharedProjectId: "project-one",
      streamKey: "stream-one",
      range: { first: 0, last: 0 },
      origin: {
        _tag: "capture",
        environmentId,
        bindingId: "binding-one",
        localProjectId: "local-project",
        threadId: "thread-one",
        linkGeneration: 1,
        policyRevision: 1,
      },
      sourceClass: "owner-input",
      gaps: [],
      masking: body.ranges,
      chunks: [{ index: 0, digest, byteLength: bytes.length }],
      contentDigest: digest,
      byteLength: bytes.length,
    }),
  };
});
const captured = capturedText("password=secret\n");

it.effect(
  "retries a lost publication with one immutable logical batch after reconciling [control:sc-reconcile-queued-classes]",
  () => {
    const publications: PublicationEnvelope[] = [];
    const chunkTexts: string[] = [];
    let source: Store.CapturedUnit | undefined;
    let published = false;
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: published ? 2 : 1,
            headChangeId: published ? "change-two" : "change-one",
          }),
        );
      if (request.path.endsWith("/chunks")) {
        const chunk = staged(request.body);
        const bytes = Base64.decode(chunk.base64);
        if (bytes._tag === "Failure") return Promise.reject(new Error("Invalid fixture base64"));
        chunkTexts.push(new TextDecoder().decode(bytes.success));
        return Promise.resolve(Response.json({ staged: true }));
      }
      if (request.path.endsWith("/publications")) {
        const envelope = publication(request.body);
        publications.push(envelope);
        if (!published) {
          published = true;
          return Promise.reject(new Error("Publication response was lost"));
        }
        return source === undefined
          ? Promise.reject(new Error("Missing fixture source"))
          : Promise.resolve(
              Response.json({
                accountRevision: 2,
                replayed: true,
                items: [
                  {
                    index: 0,
                    result: {
                      _tag: "duplicate",
                      ref: { _tag: "source", sourceUnitId: source.manifest.sourceUnitId },
                    },
                  },
                ],
              }),
            );
      }
      if (request.path.endsWith("/changes"))
        return source === undefined
          ? Promise.reject(new Error("Missing fixture source"))
          : Promise.resolve(
              Response.json({
                _tag: "changes",
                epoch: 1,
                through: 2,
                throughChangeId: "change-two",
                head: 2,
                headChangeId: "change-two",
                entries: [
                  {
                    revision: 2,
                    changeId: "change-two",
                    ref: { _tag: "source", sourceUnitId: source.manifest.sourceUnitId },
                  },
                ],
              }),
            );
      if (request.path.endsWith("/hydrate"))
        return source === undefined
          ? Promise.reject(new Error("Missing fixture source"))
          : Promise.resolve(
              Response.json({
                epoch: 1,
                revision: 2,
                changeId: "change-two",
                entities: [
                  {
                    changedAt: 2,
                    entity: {
                      _tag: "source",
                      manifest: source.manifest,
                      maskedText: source.body.text,
                    },
                  },
                ],
              }),
            );
      return Promise.reject(new Error(`Unexpected fixture endpoint ${request.path}`));
    });
    return Effect.gen(function* () {
      yield* link;
      const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const environmentId = yield* identity.getEnvironmentId;
      const unit = yield* captured;
      source = unit;
      const store = yield* Store.SharedContextStore;
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: unit.accountId,
          bindingId: bindingId("binding-one"),
          epoch: epoch(1),
          cursor: revision(1),
          lastChangeId: changeId("change-one"),
          mode: "current",
        },
      ]);
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(1),
            entity: hydrated(controls),
          },
          {
            key: entityKey({
              _tag: "link",
              environmentId,
              localProjectId: localProjectId("local-project"),
            }),
            changedAt: revision(1),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: "local-project",
                sharedProjectId: "project-one",
                generation: 1,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 1,
              },
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: true,
      });
      yield* store.commitCapture({ throughSequence: 1, units: [unit], gaps: [] });
      expect(yield* Workers.uploadOnce).toEqual({ kind: "held", reason: "relay-unreachable" });
      expect(publications.length).toBe(1);
      expect(yield* Workers.syncOnce).toEqual({ kind: "applied", through: 2, caughtUp: true });
      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      expect(publications.length).toBe(2);
      const [first, second] = publications;
      expect(second).toEqual(first);
      expect(chunkTexts).toEqual(["password=******\n", "password=******\n"]);
      expect(yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);
const controls = {
  _tag: "controls",
  controls: {
    capturePaused: false,
    captureChangedAt: 1,
    routine: {
      enabled: false,
      schedule: { localTime: "02:00", timeZone: "UTC" },
      profile: null,
      changedAt: 1,
    },
    exposures: [],
    providerRoots: [],
  },
};
const routineLink = (
  environmentId: EnvironmentId,
  state: "active" | "unlinked",
  changedAt: number,
) => ({
  key: entityKey({
    _tag: "link",
    environmentId,
    localProjectId: localProjectId("local-project"),
  }),
  changedAt: revision(changedAt),
  entity: hydrated({
    _tag: "link",
    link: {
      environmentId,
      localProjectId: "local-project",
      sharedProjectId: "project-one",
      generation: 1,
      state,
      captureEnabled: true,
      captureChangedAt: 1,
    },
  }),
});
const routineAuthorityEntities = (
  environmentId: string,
  run: {
    readonly runId: string;
    readonly dueKey?: string;
    readonly claimEpoch?: number;
    readonly leaseExpiresAt?: string;
    readonly inputCount?: number;
  },
  links: ReadonlyArray<{
    readonly localProjectId: string;
    readonly sharedProjectId: string;
    readonly state?: "active" | "unlinked";
  }> = [{ localProjectId: "local-project", sharedProjectId: "project-one", state: "active" }],
) => [
  {
    changedAt: 1,
    entity: {
      _tag: "controls" as const,
      controls: {
        ...controls.controls,
        routine: { ...controls.controls.routine, enabled: true },
      },
    },
  },
  {
    changedAt: 1,
    entity: {
      _tag: "run" as const,
      run: {
        runId: run.runId,
        purpose: "day-dream" as const,
        dueKey: run.dueKey ?? run.runId,
        state: {
          _tag: "claimed" as const,
          environmentId,
          claimEpoch: run.claimEpoch ?? 1,
          leaseExpiresAt: run.leaseExpiresAt ?? "2099-01-01T00:00:00.000Z",
        },
        inputCount: run.inputCount ?? 1,
        joinedRequests: 1,
      },
    },
  },
  ...links.map((entry) => ({
    changedAt: 1,
    entity: {
      _tag: "link" as const,
      link: {
        environmentId,
        localProjectId: entry.localProjectId,
        sharedProjectId: entry.sharedProjectId,
        generation: 1,
        state: entry.state ?? "active",
        captureEnabled: (entry.state ?? "active") === "active",
        captureChangedAt: 1,
      },
    },
  })),
];
const initializeRoutine = Effect.gen(function* () {
  yield* link;
  const unit = yield* captured;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const store = yield* Store.SharedContextStore;
  yield* store.writePartitions([
    {
      kind: "active",
      accountId: unit.accountId,
      bindingId: bindingId("binding-one"),
      epoch: epoch(1),
      cursor: null,
      lastChangeId: null,
      mode: "snapshot-needed",
    },
  ]);
  yield* store.applySyncPage({
    accountId: unit.accountId,
    bindingId: bindingId("binding-one"),
    through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
    mode: "current",
    replaceSnapshot: true,
    entities: [
      {
        key: entityKey({ _tag: "controls" }),
        changedAt: revision(1),
        entity: hydrated({
          _tag: "controls",
          controls: {
            ...controls.controls,
            routine: { ...controls.controls.routine, enabled: true },
          },
        }),
      },
      {
        key: entityKey({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId }),
        changedAt: revision(1),
        entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
      },
      routineLink(environmentId, "active", 1),
    ],
  });
  return unit;
});

it.effect(
  "reopens a started routine journal without making an automatic second model call [control:sc-routine-started-restart]",
  () => {
    const publications: PublicationEnvelope[] = [];
    const paths: string[] = [];
    let modelCalls = 0;
    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const layer = workerLayer(
        (request) => {
          paths.push(request.path);
          if (request.path.endsWith("/binding"))
            return Promise.resolve(
              Response.json({
                accountId: "account-one",
                bindingId: "binding-one",
                environmentId: request.environmentId,
                enabled: true,
                epoch: 1,
                head: 1,
                headChangeId: "change-one",
              }),
            );
          if (request.path.endsWith("/publications")) {
            publications.push(publication(request.body));
            return Promise.resolve(
              Response.json({ accountRevision: 2, replayed: false, items: [] }),
            );
          }
          return Promise.reject(new Error(`Restart must not call ${request.path}`));
        },
        Sqlite.layerFromPath(config.dbPath),
        Layer.succeed(ServerConfig.ServerConfig, config),
      );
      const started = yield* Effect.gen(function* () {
        const unit = yield* initializeRoutine;
        const journal: RoutineStore.RoutineJournal = {
          accountId: unit.accountId,
          bindingId: bindingId("binding-one"),
          runId: DayDreamRunId.make("run-one"),
          claimEpoch: ClaimEpoch.make(1),
          inputs: [{ sourceUnitId: unit.manifest.sourceUnitId }],
          result: null,
        };
        expect(yield* (yield* RoutineStore.SharedContextRoutineStore).begin(journal)).toBe(true);
        return journal;
      }).pipe(Effect.provide(layer));
      yield* Effect.gen(function* () {
        const journal = yield* RoutineStore.SharedContextRoutineStore;
        expect(yield* journal.read(started.accountId)).toEqual(started);
        expect(yield* Workers.routineOnce).toEqual({ kind: "published", runId: "run-one" });
        expect(yield* journal.read(started.accountId)).toBeNull();
      }).pipe(Effect.provide(layer));
      expect(modelCalls).toBe(0);
      expect(paths.map((path) => path.slice(path.lastIndexOf("/")))).toEqual([
        "/binding",
        "/publications",
      ]);
      expect(publications).toEqual([
        {
          idempotencyKey: "shared-run:run-one:1",
          batch: {
            _tag: "run-result",
            runId: "run-one",
            claimEpoch: 1,
            candidates: [],
            outcomes: [
              {
                input: { sourceUnitId: "source-one" },
                outcome: "failed",
                reason: "generation-failed",
              },
            ],
          },
        },
      ]);
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, {
        status: Effect.die("Restart cannot check the model again"),
        distill: () =>
          Effect.sync(() => {
            modelCalls += 1;
          }).pipe(Effect.andThen(Effect.die("Restart cannot repeat generation"))),
      }),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "cocode-routine-restart-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);

it.effect(
  "publishes a durable run result after a lost response without a second model call [control:sc-routine-durable-result]",
  () => {
    let unit: Store.CapturedUnit | undefined;
    let calls = 0;
    const published: PublicationEnvelope[] = [];
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/claims"))
        return Promise.resolve(
          Response.json({
            _tag: "claimed",
            run: {
              runId: "run-one",
              purpose: "day-dream",
              dueKey: "manual-one",
              state: {
                _tag: "claimed",
                environmentId: request.environmentId,
                claimEpoch: 1,
                leaseExpiresAt: "2099-01-01T00:00:00.000Z",
              },
              inputCount: 1,
              joinedRequests: 1,
            },
            claimEpoch: 1,
            leaseExpiresAt: "2099-01-01T00:00:00.000Z",
            inputs: [{ sourceUnitId: "source-one" }],
            contextRecords: [],
          }),
        );
      if (request.path.endsWith("/renew"))
        return Promise.resolve(
          Response.json({ _tag: "renewed", leaseExpiresAt: "2099-01-01T00:00:00.000Z" }),
        );
      if (request.path.endsWith("/hydrate") && unit !== undefined)
        return Promise.resolve(
          Response.json({
            epoch: 1,
            revision: 1,
            changeId: "change-one",
            entities: [
              {
                changedAt: 1,
                entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
              },
              ...routineAuthorityEntities(request.environmentId, {
                runId: "run-one",
                dueKey: "manual-one",
              }),
            ],
          }),
        );
      if (request.path.endsWith("/changes"))
        return Promise.resolve(
          Response.json({
            _tag: "changes",
            epoch: 1,
            entries: [],
            through: 1,
            throughChangeId: "change-one",
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/publications")) {
        published.push(publication(request.body));
        return published.length === 1
          ? Promise.reject(new Error("Lost run response"))
          : Promise.resolve(Response.json({ accountRevision: 2, replayed: true, items: [] }));
      }
      return Promise.reject(new Error(`Unexpected routine endpoint ${request.path}`));
    });
    return Effect.gen(function* () {
      yield* link;
      unit = yield* captured;
      const store = yield* Store.SharedContextStore;
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: unit.accountId,
          bindingId: bindingId("binding-one"),
          epoch: epoch(1),
          cursor: revision(1),
          lastChangeId: changeId("change-one"),
          mode: "current",
        },
      ]);
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(1),
            entity: hydrated({
              _tag: "controls",
              controls: {
                ...controls.controls,
                routine: { ...controls.controls.routine, enabled: true },
              },
            }),
          },
          routineLink(unit.manifest.origin.environmentId, "active", 1),
        ],
        mode: "current",
        replaceSnapshot: true,
      });
      expect(yield* Workers.routineOnce).toEqual({
        kind: "ineligible",
        reason: "relay-unreachable",
      });
      expect(calls).toBe(1);
      yield* Workers.syncOnce;
      expect(yield* Workers.routineOnce).toEqual({ kind: "published", runId: "run-one" });
      expect(calls).toBe(1);
      expect(published).toHaveLength(2);
      expect(published[1]).toEqual(published[0]);
      const journal = yield* RoutineStore.SharedContextRoutineStore;
      expect(yield* journal.read(unit.accountId)).toBeNull();
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, {
        status: modelReady,
        distill: ({ inputs }) =>
          Effect.sync(() => {
            calls++;
            return {
              candidates: [],
              outcomes: inputs.map((input) => ({
                input: { sourceUnitId: input.manifest.sourceUnitId },
                outcome: "processed" as const,
              })),
              failure: null,
            };
          }),
      }),
      Effect.provide(layer),
    );
  },
);

const claimingRelay = (receipts: ReadonlyArray<unknown>) => {
  const state: {
    unit: Store.CapturedUnit | undefined;
    readonly claims: unknown[];
    readonly published: PublicationEnvelope[];
  } = { unit: undefined, claims: [], published: [] };
  const layer = workerLayer((request) => {
    if (request.path.endsWith("/binding"))
      return Promise.resolve(
        Response.json({
          accountId: "account-one",
          environmentId: request.environmentId,
          bindingId: "binding-one",
          enabled: true,
          epoch: 1,
          head: 1,
          headChangeId: "change-one",
        }),
      );
    if (request.path.endsWith("/claims")) {
      state.claims.push(request.body);
      return Promise.resolve(
        Response.json({
          _tag: "claimed",
          run: {
            runId: "run-one",
            purpose: "day-dream",
            dueKey: "manual:1",
            state: {
              _tag: "claimed",
              environmentId: request.environmentId,
              claimEpoch: 1,
              leaseExpiresAt: "2099-01-01T00:00:00.000Z",
            },
            inputCount: 1,
            joinedRequests: 1,
          },
          claimEpoch: 1,
          leaseExpiresAt: "2099-01-01T00:00:00.000Z",
          inputs: [{ sourceUnitId: "source-one" }],
          contextRecords: [],
        }),
      );
    }
    if (request.path.endsWith("/renew"))
      return Promise.resolve(
        Response.json({ _tag: "renewed", leaseExpiresAt: "2099-01-01T00:00:00.000Z" }),
      );
    if (request.path.endsWith("/hydrate") && state.unit !== undefined)
      return Promise.resolve(
        Response.json({
          epoch: 1,
          revision: 1,
          changeId: "change-one",
          entities: [
            {
              changedAt: 1,
              entity: {
                _tag: "source",
                manifest: state.unit.manifest,
                maskedText: state.unit.body.text,
              },
            },
            ...routineAuthorityEntities(request.environmentId, {
              runId: "run-one",
              dueKey: "manual:1",
            }),
          ],
        }),
      );
    if (request.path.endsWith("/publications")) {
      const receipt = receipts[state.published.length] ?? receipts.at(-1);
      state.published.push(publication(request.body));
      return Promise.resolve(Response.json(receipt));
    }
    return Promise.reject(new Error(`Unexpected routine endpoint ${request.path}`));
  });
  return { state, layer };
};
const accepted = { accountRevision: 2, replayed: false, items: [] };
const processingRunner = (calls: { count: number }) =>
  DistillRunner.DistillRunner.of({
    status: modelReady,
    distill: ({ inputs }) =>
      Effect.sync(() => {
        calls.count += 1;
        return {
          candidates: [],
          outcomes: inputs.map((input) => ({
            input: { sourceUnitId: input.manifest.sourceUnitId },
            outcome: "processed" as const,
          })),
          failure: null,
        };
      }),
  });

it.effect(
  "runs day dream with this environment's text generation model once the routine is on [control:sc-routine-enabled-claim]",
  () => {
    const relay = claimingRelay([accepted]);
    return Effect.gen(function* () {
      relay.state.unit = yield* initializeRoutine;
      expect(yield* Workers.routineOnce).toEqual({ kind: "published", runId: "run-one" });
      expect(relay.state.claims).toEqual([{ purpose: "day-dream", claimGate: true }]);
      expect(relay.state.published.map((envelope) => envelope.batch)).toEqual([
        {
          _tag: "run-result",
          runId: "run-one",
          claimEpoch: 1,
          candidates: [],
          outcomes: [{ input: { sourceUnitId: "source-one" }, outcome: "processed" }],
        },
      ]);
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, processingRunner({ count: 0 })),
      Effect.provide(relay.layer),
    );
  },
);

it.effect(
  "does not claim day dream while this environment's text generation model is not ready [control:sc-routine-ready-claim]",
  () => {
    const relay = claimingRelay([accepted]);
    return Effect.gen(function* () {
      relay.state.unit = yield* initializeRoutine;
      expect(yield* Workers.routineOnce).toEqual({ kind: "ineligible", reason: "no-model" });
      expect(relay.state.claims).toEqual([]);
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, {
        status: Effect.succeed<DayDreamReadiness>({
          _tag: "unavailable",
          reason: "not-ready",
          provider: "Codex",
        }),
        distill: () => Effect.die("A model that is not ready must not generate"),
      }),
      Effect.provide(relay.layer),
    );
  },
);

it.effect(
  "fails a claim once when the relay rejects its whole batch, with no second model call [control:sc-runner-rejected-batch-terminal]",
  () => {
    const relay = claimingRelay([
      {
        accountRevision: 2,
        replayed: false,
        items: [{ index: 0, result: { _tag: "rejected", reason: "integrity-mismatch" } }],
      },
      accepted,
    ]);
    const calls = { count: 0 };
    return Effect.gen(function* () {
      relay.state.unit = yield* initializeRoutine;
      expect(yield* Workers.routineOnce).toEqual({ kind: "failed", runId: "run-one" });
      expect(calls.count).toBe(1);
      expect(relay.state.published.map((envelope) => envelope.idempotencyKey)).toEqual([
        "shared-run:run-one:1",
        "shared-run:run-one:1:failed",
      ]);
      expect(relay.state.published[1]?.batch).toEqual({
        _tag: "run-result",
        runId: "run-one",
        claimEpoch: 1,
        candidates: [],
        outcomes: [
          { input: { sourceUnitId: "source-one" }, outcome: "failed", reason: "generation-failed" },
        ],
      });
      expect(
        yield* (yield* RoutineStore.SharedContextRoutineStore).read(accountId("account-one")),
      ).toBeNull();
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, processingRunner(calls)),
      Effect.provide(relay.layer),
    );
  },
);

it.effect(
  "asks the relay for a claim again only when a run is waiting, the routine changed, or the next run is due [control:sc-routine-claim-gating]",
  () => {
    const claims: unknown[] = [];
    const nextDue = { at: "1970-01-01T02:00:00.000Z" };
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/claims")) {
        claims.push(request.body);
        return Promise.resolve(Response.json({ _tag: "nothing-due", nextDueAt: nextDue.at }));
      }
      return Promise.reject(new Error(`Unexpected gating endpoint ${request.path}`));
    });
    const sync = (changedAt: number, entity: unknown, key: Parameters<typeof entityKey>[0]) =>
      Effect.gen(function* () {
        const store = yield* Store.SharedContextStore;
        yield* store.applySyncPage({
          accountId: accountId("account-one"),
          bindingId: bindingId("binding-one"),
          through: {
            epoch: epoch(1),
            revision: revision(changedAt),
            changeId: changeId(`change-${changedAt}`),
          },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            { key: entityKey(key), changedAt: revision(changedAt), entity: hydrated(entity) },
          ],
        });
      });
    const runState = (changedAt: number, state: unknown, inputCount = 1) =>
      sync(
        changedAt,
        {
          _tag: "run",
          run: {
            runId: "run-waiting",
            purpose: "day-dream",
            dueKey: "manual:3",
            state,
            inputCount,
            joinedRequests: 1,
            changedAt,
          },
        },
        { _tag: "run", runId: DayDreamRunId.make("run-waiting") },
      );
    return Effect.gen(function* () {
      yield* initializeRoutine;
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(1);
      yield* TestClock.adjust(Date.parse(nextDue.at) - 1);
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(1);
      nextDue.at = "2099-01-01T02:00:00.000Z";
      yield* TestClock.adjust(1);
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(2);
      yield* sync(
        2,
        {
          _tag: "controls",
          controls: {
            ...controls.controls,
            routine: { ...controls.controls.routine, enabled: true, changedAt: 2 },
          },
        },
        { _tag: "controls" },
      );
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(3);
      const self = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity).getEnvironmentId;
      const waiting = { _tag: "pending", reason: "no-eligible-environment" };
      yield* runState(3, waiting);
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(4);
      yield* runState(4, waiting, 2);
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(4);
      yield* TestClock.adjust(Workers.CLAIM_RECHECK_MS);
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(5);
      yield* sync(
        5,
        {
          _tag: "link",
          link: {
            environmentId: self,
            localProjectId: "second-project",
            sharedProjectId: "project-two",
            generation: 1,
            state: "active",
            captureEnabled: true,
            captureChangedAt: 1,
          },
        },
        { _tag: "link", environmentId: self, localProjectId: localProjectId("second-project") },
      );
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(6);
      const claimed = (environmentId: string, leaseExpiresAt: string) => ({
        _tag: "claimed",
        environmentId,
        claimEpoch: 1,
        leaseExpiresAt,
      });
      yield* runState(6, claimed(self, "2099-01-01T00:00:00.000Z"));
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(7);
      yield* runState(7, claimed("environment-other", "2099-01-01T00:00:00.000Z"));
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(7);
      yield* runState(8, claimed("environment-other", "1970-01-01T00:00:00.000Z"));
      expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(8);
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, {
        status: modelReady,
        distill: () => Effect.die("Nothing is due, so nothing generates"),
      }),
      Effect.provide(layer),
    );
  },
);

it.effect(
  "asks the relay for a claim again after a failed claim only once its retry delay passes, doubles the delay, and asks a minute after another environment holds the run [control:sc-routine-claim-retry]",
  () => {
    const claims: unknown[] = [];
    const relay = { holder: false };
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/changes"))
        return Promise.resolve(
          Response.json({
            _tag: "changes",
            epoch: 1,
            entries: [],
            through: 1,
            throughChangeId: "change-one",
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/claims")) {
        claims.push(request.body);
        return relay.holder
          ? Promise.resolve(Response.json({ _tag: "held-by-other", runId: "run-other" }))
          : Promise.reject(new Error("The claim outlived its deadline"));
      }
      return Promise.reject(new Error(`Unexpected retry endpoint ${request.path}`));
    });
    const tick = Workers.syncOnce.pipe(Effect.andThen(Workers.routineOnce));
    const failed = { kind: "ineligible", reason: "relay-unreachable" };
    return Effect.gen(function* () {
      yield* initializeRoutine;
      expect(yield* tick).toEqual(failed);
      expect(yield* tick).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(1);
      yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual(failed);
      expect(claims).toHaveLength(2);
      yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(2);
      yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual(failed);
      expect(claims).toHaveLength(3);
      relay.holder = true;
      yield* TestClock.adjust(4 * Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual({ kind: "idle" });
      expect(yield* tick).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(4);
      yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual({ kind: "idle" });
      expect(claims).toHaveLength(5);
      relay.holder = false;
      yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual(failed);
      yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
      expect(yield* tick).toEqual(failed);
      expect(claims).toHaveLength(7);
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, {
        status: modelReady,
        distill: () => Effect.die("A failed claim never generates"),
      }),
      Effect.provide(layer),
    );
  },
);

it.effect(
  "does not ask the relay for a claim while this environment has no active project link [control:sc-routine-link-gating]",
  () => {
    const claims: unknown[] = [];
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/claims")) {
        claims.push(request.body);
        return Promise.resolve(Response.json({ _tag: "ineligible", reason: "no-active-link" }));
      }
      return Promise.reject(new Error(`Unexpected link gating endpoint ${request.path}`));
    });
    return Effect.gen(function* () {
      const unit = yield* initializeRoutine;
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const store = yield* Store.SharedContextStore;
      const linkState = (changedAt: number, state: "active" | "unlinked") =>
        store.applySyncPage({
          accountId: unit.accountId,
          bindingId: bindingId("binding-one"),
          through: {
            epoch: epoch(1),
            revision: revision(changedAt),
            changeId: changeId(`change-${changedAt}`),
          },
          mode: "current",
          replaceSnapshot: false,
          entities: [routineLink(environmentId, state, changedAt)],
        });
      const ineligible = { kind: "ineligible", reason: "no-active-link" };
      yield* linkState(2, "unlinked");
      expect(yield* Workers.routineOnce).toEqual(ineligible);
      expect(yield* Workers.routineOnce).toEqual(ineligible);
      expect(claims).toHaveLength(0);
      yield* linkState(3, "active");
      expect(yield* Workers.routineOnce).toEqual(ineligible);
      expect(claims).toHaveLength(1);
    }).pipe(
      Effect.provideService(DistillRunner.DistillRunner, {
        status: modelReady,
        distill: () => Effect.die("An environment with no active link never generates"),
      }),
      Effect.provide(layer),
    );
  },
);

it.effect.each(["routine-disabled", "reassigned"] as const)(
  "renews an active routine claim and cancels generation when authority is %s [control:sc-routine-heartbeat-cancellation]",
  (reason) => {
    let unit: Store.CapturedUnit | undefined;
    let modelCalls = 0;
    let renewals = 0;
    let publications = 0;
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/claims"))
        return Promise.resolve(
          Response.json({
            _tag: "claimed",
            run: {
              runId: "run-one",
              purpose: "day-dream",
              dueKey: "heartbeat-one",
              state: {
                _tag: "claimed",
                environmentId: request.environmentId,
                claimEpoch: 1,
                leaseExpiresAt: "2099-01-01T00:00:00.000Z",
              },
              inputCount: 1,
              joinedRequests: 1,
            },
            claimEpoch: 1,
            leaseExpiresAt: "2099-01-01T00:00:00.000Z",
            inputs: [{ sourceUnitId: "source-one" }],
            contextRecords: [],
          }),
        );
      if (request.path.endsWith("/hydrate") && unit !== undefined)
        return Promise.resolve(
          Response.json({
            epoch: 1,
            revision: 1,
            changeId: "change-one",
            entities: [
              {
                changedAt: 1,
                entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
              },
              ...routineAuthorityEntities(request.environmentId, {
                runId: "run-one",
                dueKey: "manual-one",
              }),
            ],
          }),
        );
      if (request.path.endsWith("/renew")) {
        renewals += 1;
        if (renewals === 1) {
          return Promise.resolve(
            Response.json({ _tag: "renewed", leaseExpiresAt: "2099-01-01T00:02:00.000Z" }),
          );
        }
        return Promise.resolve(Response.json({ _tag: "fenced", reason }));
      }
      if (request.path.endsWith("/publications")) {
        publications += 1;
        return Promise.resolve(Response.json({ accountRevision: 2, replayed: false, items: [] }));
      }
      return Promise.reject(new Error(`Unexpected heartbeat endpoint ${request.path}`));
    });
    return Effect.gen(function* () {
      unit = yield* initializeRoutine;
      const started = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      const release = yield* Deferred.make<DistillRunner.DistillOutput>();
      const renewed = yield* Deferred.make<void>();
      const relay = yield* Client.SharedContextRelayClient;
      const pending = yield* Workers.routineOnce.pipe(
        Effect.provideService(
          Client.SharedContextRelayClient,
          Client.SharedContextRelayClient.of({
            ...relay,
            renewClaim: (input, expected) =>
              relay
                .renewClaim(input, expected)
                .pipe(
                  Effect.tap((result) =>
                    result._tag === "renewed" ? Deferred.succeed(renewed, undefined) : Effect.void,
                  ),
                ),
          }),
        ),
        Effect.provideService(DistillRunner.DistillRunner, {
          status: modelReady,
          distill: () =>
            Effect.sync(() => {
              modelCalls += 1;
            }).pipe(
              Effect.andThen(Deferred.succeed(started, undefined)),
              Effect.andThen(Deferred.await(release)),
              Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
            ),
        }),
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust(DAY_DREAM_BOUNDS.timeoutMs / 3);
      yield* Deferred.await(renewed);
      expect(renewals).toBe(1);
      expect(
        (yield* (yield* RoutineStore.SharedContextRoutineStore).read(accountId("account-one")))
          ?.result,
      ).toBeNull();
      yield* TestClock.adjust(DAY_DREAM_BOUNDS.timeoutMs / 3);
      yield* Deferred.await(cancelled);
      expect(yield* Fiber.join(pending)).toEqual({ kind: "fenced", runId: "run-one" });
      expect(modelCalls).toBe(1);
      expect(renewals).toBe(2);
      expect(publications).toBe(0);
      expect(
        yield* (yield* RoutineStore.SharedContextRoutineStore).read(accountId("account-one")),
      ).toBeNull();
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "purges a stored routine result atomically with source deletion while another account remains intact [control:sc-routine-deleted-journal]",
  () =>
    Effect.gen(function* () {
      const unit = yield* initializeRoutine;
      const store = yield* Store.SharedContextStore;
      const journal = yield* RoutineStore.SharedContextRoutineStore;
      const otherAccount = accountId("other-account");
      yield* store.writePartitions([
        { kind: "held", accountId: otherAccount, reason: "account-switched" },
      ]);
      const completed = (
        owner: AccountId,
        runId: DayDreamRunId,
        claim: string,
      ): RoutineStore.RoutineJournal => ({
        accountId: owner,
        bindingId: bindingId("binding-one"),
        runId,
        claimEpoch: ClaimEpoch.make(1),
        inputs: [{ sourceUnitId: unit.manifest.sourceUnitId }],
        result: publication({
          idempotencyKey: `shared-run:${runId}:1`,
          batch: {
            _tag: "run-result",
            runId,
            claimEpoch: 1,
            candidates: [
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: unit.manifest.sharedProjectId },
                claim,
                certainty: "clear",
                evidence: [{ sourceUnitId: unit.manifest.sourceUnitId }],
                supersedes: null,
              },
            ],
            outcomes: [
              { input: { sourceUnitId: unit.manifest.sourceUnitId }, outcome: "processed" },
            ],
          },
        }),
      });
      const removed = completed(
        unit.accountId,
        DayDreamRunId.make("run-one"),
        "Deleted local journal content",
      );
      const retained = completed(
        otherAccount,
        DayDreamRunId.make("other-run"),
        "Retained other account content",
      );
      for (const entry of [removed, retained]) {
        expect(yield* journal.begin({ ...entry, result: null })).toBe(true);
        yield* journal.complete(entry);
        expect(yield* journal.read(entry.accountId)).toEqual(entry);
      }
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("deleted-source") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId }),
            changedAt: revision(2),
            entity: {
              _tag: "tombstone",
              ref: { _tag: "source", sourceUnitId: unit.manifest.sourceUnitId },
              changedAt: revision(2),
            },
          },
        ],
      });
      expect(yield* journal.read(unit.accountId)).toBeNull();
      expect(yield* journal.read(otherAccount)).toEqual(retained);
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* decodeJournalRows(
        yield* sql`SELECT account_id, journal_json FROM shared_context_routine_journal ORDER BY account_id`,
      );
      expect(rows.map((row) => row.account_id)).toEqual([otherAccount]);
      expect(rows[0]?.journal_json).toContain("Retained other account content");
      expect(rows.some((row) => row.journal_json.includes("Deleted local journal content"))).toBe(
        false,
      );
    }).pipe(
      Effect.provide(
        workerLayer((request) =>
          Promise.reject(new Error(`Journal cleanup must not call ${request.path}`)),
        ),
      ),
    ),
);

it.effect.each(["before-save", "after-save"] as const)(
  "rejects a late model result when deletion purges its journal %s [control:sc-routine-deleted-inflight-result]",
  (phase) => {
    let unit: Store.CapturedUnit | undefined;
    let second: SourceUnitManifest | undefined;
    let publications = 0;
    const renewStarted = Promise.withResolvers<void>();
    const renewReply = Promise.withResolvers<Response>();
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
      if (request.path.endsWith("/claims"))
        return Promise.resolve(
          Response.json({
            _tag: "claimed",
            run: {
              runId: "run-one",
              purpose: "day-dream",
              dueKey: "deleted-inflight",
              state: {
                _tag: "claimed",
                environmentId: request.environmentId,
                claimEpoch: 1,
                leaseExpiresAt: "2099-01-01T00:00:00.000Z",
              },
              inputCount: 2,
              joinedRequests: 1,
            },
            claimEpoch: 1,
            leaseExpiresAt: "2099-01-01T00:00:00.000Z",
            inputs: [{ sourceUnitId: "source-one" }, { sourceUnitId: "source-two" }],
            contextRecords: [],
          }),
        );
      if (request.path.endsWith("/hydrate") && unit !== undefined && second !== undefined)
        return Promise.resolve(
          Response.json({
            epoch: 1,
            revision: 1,
            changeId: "change-one",
            entities: [
              ...[unit.manifest, second].map((manifest) => ({
                changedAt: 1,
                entity: { _tag: "source", manifest, maskedText: unit?.body.text },
              })),
              ...routineAuthorityEntities(request.environmentId, {
                runId: "run-one",
                dueKey: "deleted-inflight",
                inputCount: 2,
              }),
            ],
          }),
        );
      if (request.path.endsWith("/renew")) {
        if (phase === "after-save") {
          renewStarted.resolve();
          return renewReply.promise;
        }
        return Promise.resolve(
          Response.json({ _tag: "renewed", leaseExpiresAt: "2099-01-01T00:00:00.000Z" }),
        );
      }
      if (request.path.endsWith("/publications")) {
        publications += 1;
        return Promise.resolve(Response.json({ accountRevision: 2, replayed: false, items: [] }));
      }
      return Promise.reject(new Error(`Unexpected inflight endpoint ${request.path}`));
    });
    return Effect.gen(function* () {
      unit = yield* initializeRoutine;
      second = manifest({ ...unit.manifest, sourceUnitId: "source-two", streamKey: "stream-two" });
      const store = yield* Store.SharedContextStore;
      const journal = yield* RoutineStore.SharedContextRoutineStore;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<DistillRunner.DistillOutput>();
      const generated: DistillRunner.DistillOutput = {
        candidates: [
          {
            claimFingerprint: ContentDigest.make("c".repeat(64)),
            candidate: {
              _tag: "memory",
              scope: { _tag: "project", sharedProjectId: unit.manifest.sharedProjectId },
              claim: "Late content from deleted evidence",
              certainty: "clear",
              evidence: [{ sourceUnitId: unit.manifest.sourceUnitId }],
              supersedes: null,
            },
          },
        ],
        outcomes: [unit.manifest, second].map((source): InputOutcome => ({
          input: { sourceUnitId: source.sourceUnitId },
          outcome: "processed",
        })),
        failure: null,
      };
      const pending = yield* Workers.routineOnce.pipe(
        Effect.provideService(DistillRunner.DistillRunner, {
          status: modelReady,
          distill: () =>
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
        }),
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      if (phase === "after-save") {
        yield* Deferred.succeed(release, generated);
        yield* Effect.promise(() => renewStarted.promise);
        expect((yield* journal.read(unit.accountId))?.result?.batch).toMatchObject({
          _tag: "run-result",
          candidates: [{ claim: "Late content from deleted evidence" }],
        });
      }
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("deleted-inflight") },
        replaceSnapshot: false,
        mode: "current",
        entities: [
          {
            key: entityKey({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId }),
            changedAt: revision(2),
            entity: {
              _tag: "tombstone",
              ref: { _tag: "source", sourceUnitId: unit.manifest.sourceUnitId },
              changedAt: revision(2),
            },
          },
        ],
      });
      expect(yield* journal.read(unit.accountId)).toBeNull();
      if (phase === "before-save") yield* Deferred.succeed(release, generated);
      else
        renewReply.resolve(
          Response.json({ _tag: "renewed", leaseExpiresAt: "2099-01-01T00:00:00.000Z" }),
        );
      expect(yield* Fiber.join(pending)).toEqual({ kind: "fenced", runId: "run-one" });
      expect(publications).toBe(0);
      expect(yield* journal.read(unit.accountId)).toBeNull();
    }).pipe(Effect.provide(layer));
  },
);
const memory = {
  _tag: "record",
  record: {
    recordId: "memory-one",
    revision: 1,
    changedAt: 2,
    author: { _tag: "user", accountId: "account-one" },
    body: {
      _tag: "memory",
      scope: { _tag: "project", sharedProjectId: "project-one" },
      claim: "Remote memory.",
      basis: "owner-input",
      evidence: [],
    },
  },
};
const seedCache = Effect.gen(function* () {
  const store = yield* Store.SharedContextStore;
  yield* store.writePartitions([
    {
      kind: "active",
      accountId: accountId("account-one"),
      bindingId: bindingId("binding-one"),
      epoch: epoch(1),
      cursor: revision(1),
      lastChangeId: changeId("change-one"),
      mode: "current",
    },
  ]);
  yield* store.applySyncPage({
    accountId: accountId("account-one"),
    bindingId: bindingId("binding-one"),
    through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
    entities: [
      { key: entityKey({ _tag: "controls" }), changedAt: revision(1), entity: hydrated(controls) },
      {
        key: entityKey({ _tag: "record", recordId: recordId("memory-one") }),
        changedAt: revision(1),
        entity: hydrated({
          ...memory,
          record: {
            ...memory.record,
            changedAt: 1,
            body: { ...memory.record.body, claim: "Preserved old memory." },
          },
        }),
      },
    ],
    mode: "current",
    replaceSnapshot: true,
  });
});

it.effect.each(["sync", "upload"] as const)(
  "serializes %s observations with cursor advancement [control:sc-binding-observation-order]",
  (firstCaller) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const stamp = yield* decodeConnectionStamp("a".repeat(64));
      let bindingReads = 0;
      const unexpected = Effect.die(new Error("Unexpected relay operation"));
      const remote = Client.SharedContextRelayClient.of({
        connection: Effect.succeed(stamp),
        binding: () =>
          Effect.gen(function* () {
            const head = ++bindingReads === 1 ? 1 : 2;
            if (head === 1) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            return yield* decodeBindingView({
              accountId: "account-one",
              environmentId,
              bindingId: "binding-one",
              enabled: true,
              epoch: 1,
              head,
              headChangeId: head === 1 ? "change-one" : "change-two",
            }).pipe(Effect.orDie);
          }),
        pull: () => {
          const head = bindingReads === 1 ? 1 : 2;
          const identity = changeId(head === 1 ? "change-one" : "change-two");
          return Effect.succeed({
            _tag: "changes",
            epoch: epoch(1),
            through: revision(head),
            throughChangeId: identity,
            head: revision(head),
            headChangeId: identity,
            entries:
              head === 1
                ? []
                : [{ revision: revision(2), changeId: identity, ref: { _tag: "controls" } }],
          });
        },
        hydrate: () =>
          Effect.succeed({
            epoch: epoch(1),
            revision: revision(2),
            changeId: changeId("change-two"),
            entities: [
              {
                changedAt: revision(2),
                entity: hydrated({
                  ...controls,
                  controls: { ...controls.controls, captureChangedAt: 2 },
                }),
              },
            ],
          }),
        stageChunk: () => unexpected,
        publish: () => unexpected,
        snapshot: () => unexpected,
        claim: () => unexpected,
        renewClaim: () => unexpected,
      });
      yield* Effect.gen(function* () {
        yield* seedCache;
        if (firstCaller === "upload")
          yield* (yield* Store.SharedContextStore).commitCapture({
            throughSequence: 1,
            units: [yield* captured],
            gaps: [],
          });
        const first = yield* Effect.forkChild(
          firstCaller === "sync" ? Workers.syncOnce : Workers.uploadOnce,
        );
        yield* Deferred.await(started);
        const second = yield* Effect.forkChild(Workers.syncOnce, { startImmediately: true });
        if (bindingReads === 2) yield* Fiber.join(second);
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(first)).toEqual(
          firstCaller === "sync" ? { kind: "idle" } : { kind: "held", reason: "link-inactive" },
        );
        expect(yield* Fiber.join(second)).toEqual({ kind: "applied", through: 2, caughtUp: true });
        expect(yield* (yield* Store.SharedContextStore).readPartitions).toEqual([
          {
            kind: "active",
            accountId: "account-one",
            bindingId: "binding-one",
            epoch: 1,
            cursor: 2,
            lastChangeId: "change-two",
            mode: "current",
          },
        ]);
      }).pipe(Effect.provideService(Client.SharedContextRelayClient, remote));
    }).pipe(Effect.provide(workerLayer(() => Promise.reject(new Error("Unexpected HTTP call"))))),
);

it.effect.each(["initial", "revision-too-large", "recovery-hold"] as const)(
  "collects a pinned full snapshot after %s before replacing the account cache [control:sc-horizon-snapshot]",
  (reason) => {
    const requests: Request[] = [];
    let snapshots = 0;
    const layer = workerLayer((request) => {
      requests.push(request);
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 3,
            headChangeId: "change-three",
          }),
        );
      if (request.path.endsWith("/changes"))
        return Promise.resolve(
          Response.json({ _tag: "snapshot-required", epoch: 1, reason: "revision-too-large" }),
        );
      if (request.path.endsWith("/snapshot"))
        return Promise.resolve(
          Response.json({
            epoch: 1,
            revision: 3,
            changeId: "change-three",
            refs:
              snapshots++ === 0
                ? [{ _tag: "controls" }]
                : [{ _tag: "record", recordId: "memory-one" }],
            nextAfter: snapshots === 1 ? { _tag: "controls" } : null,
          }),
        );
      if (request.path.endsWith("/hydrate"))
        return Promise.resolve(
          Response.json({
            epoch: 1,
            revision: 3,
            changeId: "change-three",
            entities: [
              { changedAt: 1, entity: controls },
              { changedAt: 2, entity: memory },
            ],
          }),
        );
      return Promise.reject(new Error(`Unexpected fixture endpoint ${request.path}`));
    });

    return Effect.gen(function* () {
      yield* link;
      const store = yield* Store.SharedContextStore;
      if (reason !== "initial") yield* seedCache;
      if (reason === "recovery-hold")
        yield* store.writePartitions([
          { kind: "held", accountId: accountId("account-one"), reason: "recovery-hold" },
        ]);
      expect(yield* Workers.syncOnce).toEqual({ kind: "snapshot-page", refs: 2, done: true });
      const snapshot = yield* store.cacheSnapshot({
        accountId: accountId("account-one"),
        sharedProjectId: projectId("project-one"),
      });
      expect({
        partition: snapshot?.partition,
        claims: snapshot?.records.flatMap((record) =>
          record.body._tag === "memory" ? [record.body.claim] : [],
        ),
      }).toEqual({
        partition: {
          kind: "active",
          accountId: "account-one",
          bindingId: "binding-one",
          epoch: 1,
          cursor: 3,
          lastChangeId: "change-three",
          mode: "current",
        },
        claims: ["Remote memory."],
      });
      expect(
        requests
          .filter((request) => request.path.endsWith("/snapshot"))
          .map((request) => request.body),
      ).toEqual([
        { after: null, limit: 100 },
        {
          after: { _tag: "controls" },
          position: { epoch: 1, revision: 3, changeId: "change-three" },
          limit: 100,
        },
      ]);
      expect(
        requests
          .filter((request) => request.path.endsWith("/hydrate"))
          .map((request) => request.body),
      ).toEqual([
        {
          refs: [{ _tag: "controls" }, { _tag: "record", recordId: "memory-one" }],
          sourceBodies: "bounded",
        },
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "holds a changed snapshot without applying a partial suffix [control:sc-cursor-atomic-apply]",
  () => {
    const paths: string[] = [];
    let pages = 0;
    const layer = workerLayer((request) => {
      paths.push(request.path);
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 3,
            headChangeId: "change-three",
          }),
        );
      if (request.path.endsWith("/snapshot")) {
        pages += 1;
        return Promise.resolve(
          Response.json({
            epoch: 1,
            revision: pages === 1 ? 3 : 4,
            changeId: pages === 1 ? "change-three" : "change-four",
            refs:
              pages === 1 ? [{ _tag: "controls" }] : [{ _tag: "record", recordId: "memory-one" }],
            nextAfter: pages === 1 ? { _tag: "controls" } : null,
          }),
        );
      }
      return Promise.reject(new Error("Partial snapshots must not hydrate"));
    });
    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const store = yield* Store.SharedContextStore;
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: accountId("account-one"),
          bindingId: bindingId("binding-one"),
          epoch: epoch(1),
          cursor: revision(1),
          lastChangeId: changeId("change-one"),
          mode: "snapshot-needed",
        },
      ]);
      expect(yield* Workers.syncOnce).toEqual({
        kind: "relay-failed",
        failure: "snapshot-changed",
      });
      const cached = yield* store.cacheSnapshot({
        accountId: accountId("account-one"),
        sharedProjectId: projectId("project-one"),
      });
      expect({
        partition: cached?.partition,
        claims: cached?.records.flatMap((record) =>
          record.body._tag === "memory" ? [record.body.claim] : [],
        ),
      }).toEqual({
        partition: {
          kind: "active",
          accountId: "account-one",
          bindingId: "binding-one",
          epoch: 1,
          cursor: 1,
          lastChangeId: "change-one",
          mode: "snapshot-needed",
        },
        claims: ["Preserved old memory."],
      });
      expect(paths).toEqual([
        "/v1/shared-context/environment/binding",
        "/v1/shared-context/environment/snapshot",
        "/v1/shared-context/environment/snapshot",
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each(["provider-root", "project-link", "active", "capture-paused"] as const)(
  "reconciles %s imports without blocking other sources [control:sc-import-upload-quarantine]",
  (revoked) => {
    const stagedUnits: string[] = [];
    const publications: PublicationEnvelope[] = [];
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding"))
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 2,
            headChangeId: "change-two",
          }),
        );
      if (request.path.endsWith("/changes"))
        return Promise.resolve(
          Response.json({
            _tag: "changes",
            epoch: 1,
            through: 2,
            throughChangeId: "change-two",
            head: 2,
            headChangeId: "change-two",
            entries: [],
          }),
        );
      if (request.path.endsWith("/chunks")) {
        const item = staged(request.body).manifest;
        stagedUnits.push(item.sourceUnitId);
        return Promise.resolve(
          item.origin._tag === "import" && item.origin.importGrantId === "grant-revoked"
            ? Response.json(
                {
                  _tag: "SharedContextUploadRejectedError",
                  code: "upload_rejected",
                  reason: "policy",
                  traceId: "trace",
                },
                { status: 409 },
              )
            : Response.json({ staged: true }),
        );
      }
      if (request.path.endsWith("/publications")) {
        const envelope = publication(request.body);
        publications.push(envelope);
        if (envelope.batch._tag !== "captured" && envelope.batch._tag !== "imported")
          return Promise.reject(new Error("Expected source publication"));
        return Promise.resolve(
          Response.json({
            accountRevision: 3,
            replayed: false,
            items: envelope.batch.items.map((item, index) => ({
              index,
              result: {
                _tag: "published",
                ref: { _tag: "source", sourceUnitId: item.sourceUnitId },
              },
            })),
          }),
        );
      }
      return Promise.reject(new Error("Unexpected fixture endpoint"));
    });
    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const unit = yield* captured;
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const store = yield* Store.SharedContextStore;
      const imports = yield* Effect.forEach(["revoked", "allowed"] as const, (label) =>
        Effect.gen(function* () {
          const grant = yield* decodeImportGrant({
            importGrantId: `grant-${label}`,
            environmentId,
            bindingId: "binding-one",
            previewId: `preview-${label}`,
            rootId: `root-${label}`,
            sharedProjectId: label === "revoked" ? "project-import" : "project-one",
            selections: [
              {
                artifactKey: `artifact-${label}`,
                revision: unit.manifest.contentDigest,
                fingerprint: unit.manifest.contentDigest,
                ranges: [{ first: 0, last: 0 }],
                sourceKind: "memory",
              },
            ],
            generation: 1,
            state: "authorized",
            grantedBy: unit.accountId,
          });
          const selection = grant.selections[0];
          if (selection === undefined) throw new Error("Missing fixture selection");
          const artifact = {
            artifactKey: selection.artifactKey,
            rootId: grant.rootId,
            relativePath: "selected.md",
            format: "markdown" as const,
            parserVersion: "selected-markdown-v1" as const,
            sourceKind: "memory" as const,
            revision: selection.revision,
            byteLength: unit.manifest.byteLength,
          };
          const bound = bindGrant(
            [
              {
                previewId: grant.previewId,
                environmentId,
                bindingId: grant.bindingId,
                accountId: unit.accountId,
                sharedProjectId: grant.sharedProjectId,
                generation: grant.generation,
                reviewedText: unit.body.text,
                fingerprint: selection.fingerprint,
                artifact,
                parsed: parseArtifact(artifact, new TextEncoder().encode(unit.body.text)),
              },
            ],
            grant,
          );
          if (bound.kind !== "bound" || bound.units[0] === undefined)
            throw new Error("Fixture import is not bound");
          const imported = bound.units[0];
          return {
            grant,
            unit: {
              ...unit,
              manifest: manifest({
                ...unit.manifest,
                sourceUnitId: imported.sourceUnitId,
                sharedProjectId: grant.sharedProjectId,
                range: imported.range,
                sourceClass: "imported-artifact",
                origin: {
                  _tag: "import",
                  environmentId,
                  importGrantId: grant.importGrantId,
                  previewId: grant.previewId,
                  rootId: grant.rootId,
                  artifactKey: imported.artifactKey,
                  artifactRevision: imported.revision,
                  sourceFingerprint: imported.fingerprint,
                  importGeneration: grant.generation,
                },
              }),
            },
          };
        }),
      );
      const denied = imports[0];
      const allowed = imports[1];
      if (denied === undefined || allowed === undefined) throw new Error("Missing fixture import");
      yield* store.commitCapture({
        throughSequence: 2,
        units:
          revoked === "active"
            ? [allowed.unit]
            : revoked === "capture-paused"
              ? [
                  {
                    ...unit,
                    manifest: manifest({ ...unit.manifest, sourceUnitId: "0-paused-capture" }),
                  },
                  allowed.unit,
                ]
              : [
                  denied.unit,
                  { ...unit, manifest: manifest({ ...unit.manifest, sourceUnitId: "z-active" }) },
                ],
        gaps: [],
      });
      const entities: CachedEntity[] = [
        {
          key: entityKey({ _tag: "controls" }),
          changedAt: revision(2),
          entity: hydrated({
            ...controls,
            controls: {
              ...controls.controls,
              capturePaused: revoked === "capture-paused",
              providerRoots: imports.map(({ grant }) => ({
                rootId: grant.rootId,
                environmentId,
                kind: "configured",
                canonicalPath: `/fixture/${grant.rootId}`,
                originLabel: grant.rootId,
                state:
                  grant.importGrantId === denied.grant.importGrantId && revoked === "provider-root"
                    ? "revoked"
                    : "active",
              })),
            },
          }),
        },
        ...imports.map(({ grant }) => ({
          key: entityKey({ _tag: "import-grant", importGrantId: grant.importGrantId }),
          changedAt: revision(2),
          entity: hydrated({
            _tag: "import-grant",
            grant: {
              ...grant,
              state:
                grant.importGrantId === denied.grant.importGrantId && revoked === "provider-root"
                  ? "revoked"
                  : "authorized",
            },
          }),
        })),
        ...imports.map(({ grant }) => {
          const local = localProjectId(
            grant.sharedProjectId === denied.grant.sharedProjectId
              ? "local-import"
              : "local-project",
          );
          return {
            key: entityKey({ _tag: "link", environmentId, localProjectId: local }),
            changedAt: revision(2),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: local,
                sharedProjectId: grant.sharedProjectId,
                generation: 1,
                state:
                  grant.sharedProjectId === denied.grant.sharedProjectId &&
                  revoked === "project-link"
                    ? "unlinked"
                    : "active",
                captureEnabled: true,
                captureChangedAt: 1,
              },
            }),
          };
        }),
      ];
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
        entities,
        mode: "current",
        replaceSnapshot: false,
      });
      const importsOnly = revoked === "active" || revoked === "capture-paused";
      if (importsOnly) {
        expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      } else {
        const rejected = yield* Workers.uploadOnce;
        expect(yield* Workers.syncOnce).toEqual({ kind: "idle" });
        const published = yield* Workers.uploadOnce;
        expect({ rejected, published }).toEqual({
          rejected: { kind: "held", reason: "grant-mismatch" },
          published: { kind: "published", items: 1 },
        });
        const sql = yield* SqlClient.SqlClient;
        const outboxManifests = yield* decodeOutboxRows(
          yield* sql`SELECT manifest_json FROM shared_context_outbox WHERE account_id = ${unit.accountId}`,
        );
        expect(
          outboxManifests.find(
            (row) => row.manifest_json.sourceUnitId === denied.unit.manifest.sourceUnitId,
          )?.manifest_json.origin,
        ).toEqual(denied.unit.manifest.origin);
        expect(
          (yield* store.retainedHistory({ accountId: unit.accountId })).sources.find(
            (source) => source.sourceUnitId === denied.unit.manifest.sourceUnitId,
          ),
        ).toBeUndefined();
      }
      expect(stagedUnits).toEqual([importsOnly ? allowed.unit.manifest.sourceUnitId : "z-active"]);
      expect(publications.map((envelope) => envelope.batch._tag)).toEqual([
        importsOnly ? "imported" : "captured",
      ]);
      expect(yield* store.uploadSummary({ accountId: unit.accountId })).toEqual({
        pending: revoked === "capture-paused" ? 1 : 0,
        held: [],
        rejected: importsOnly ? 0 : 1,
        rejectedReasons: importsOnly ? [] : [{ reason: "grant-mismatch", count: 1 }],
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  { failureAt: "binding", head: 1, change: "change-one", mode: "relay-unreachable" },
  { failureAt: "changes", head: 2, change: "change-two", mode: "reconciling" },
  { failureAt: "hydrate", head: 2, change: "change-two", mode: "reconciling" },
])(
  "keeps offline cache safe after $failureAt at head $head [control:sc-switch-offline-vs-revoked]",
  ({ failureAt, head, change, mode }) => {
    let disconnected = false;
    const layer = workerLayer((request) => {
      if (!disconnected) {
        if (failureAt !== "binding" && request.path.endsWith("/binding"))
          return Promise.resolve(
            Response.json({
              accountId: "account-one",
              environmentId: request.environmentId,
              bindingId: "binding-one",
              enabled: true,
              epoch: 1,
              head,
              headChangeId: change,
            }),
          );
        if (failureAt === "hydrate" && request.path.endsWith("/changes"))
          return Promise.resolve(
            Response.json({
              _tag: "changes",
              epoch: 1,
              through: 2,
              throughChangeId: "change-two",
              head: 2,
              headChangeId: "change-two",
              entries: [{ revision: 2, changeId: "change-two", ref: { _tag: "controls" } }],
            }),
          );
        disconnected = true;
        return Promise.reject(new Error("Transport is offline"));
      }
      return Promise.resolve(
        Response.json(
          {
            _tag: "SharedContextBindingRevokedError",
            code: "binding_revoked",
            traceId: "trace",
          },
          { status: 403 },
        ),
      );
    });
    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const store = yield* Store.SharedContextStore;
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-unreachable" });
      const offline = yield* store.cacheSnapshot({
        accountId: accountId("account-one"),
        sharedProjectId: projectId("project-one"),
      });
      expect({
        mode: offline?.partition.kind === "active" ? offline.partition.mode : undefined,
        claims: offline?.records.flatMap((record) =>
          record.body._tag === "memory" ? [record.body.claim] : [],
        ),
      }).toEqual({ mode, claims: ["Preserved old memory."] });
      expect(yield* Workers.syncOnce).toEqual({
        kind: "relay-failed",
        failure: "authority-revoked",
      });
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "revoked" },
      ]);
      expect(
        yield* store.cacheSnapshot({
          accountId: accountId("account-one"),
          sharedProjectId: projectId("project-one"),
        }),
      ).toBeNull();
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "holds the previous account when its in-flight binding response becomes stale [control:sc-switch-partition]",
  () =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<Request>();
      const response = Promise.withResolvers<Response>();
      const paths: string[] = [];
      const layer = workerLayer((request) => {
        paths.push(request.path);
        Queue.offerUnsafe(requests, request);
        return response.promise;
      });
      yield* Effect.gen(function* () {
        yield* link;
        yield* seedCache;
        const store = yield* Store.SharedContextStore;
        const before = yield* store.cacheSnapshot({
          accountId: accountId("account-one"),
          sharedProjectId: projectId("project-one"),
        });
        expect(
          before?.records.flatMap((record) =>
            record.body._tag === "memory" ? [record.body.claim] : [],
          ),
        ).toEqual(["Preserved old memory."]);
        const running = yield* Effect.forkChild(Workers.syncOnce);
        const request = yield* Queue.take(requests);
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        yield* secrets.set(
          RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
          new TextEncoder().encode("fixture-new-account-credential"),
        );
        response.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 1,
            headChangeId: "change-one",
          }),
        );
        expect(yield* Fiber.join(running)).toEqual({
          kind: "relay-failed",
          failure: "connection-changed",
        });
        expect(yield* store.readPartitions).toEqual([
          { kind: "held", accountId: "account-one", reason: "account-switched" },
        ]);
        expect(
          yield* store.cacheSnapshot({
            accountId: accountId("account-one"),
            sharedProjectId: projectId("project-one"),
          }),
        ).toBeNull();
        expect(paths).toEqual(["/v1/shared-context/environment/binding"]);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect.each([
  { target: "project-two", reason: "link-inactive" },
  { target: "project-one", reason: "link-generation-stale" },
])(
  "quarantines $reason captures without blocking current targets [control:sc-relink-queue-target]",
  ({ target, reason }) => {
    const stagedUnits: string[] = [];
    const publications: PublicationEnvelope[] = [];
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/chunks")) {
        stagedUnits.push(staged(request.body).manifest.sourceUnitId);
        return Promise.resolve(Response.json({ staged: true }));
      }
      if (request.path.endsWith("/publications")) {
        const envelope = publication(request.body);
        publications.push(envelope);
        if (envelope.batch._tag !== "captured")
          return Promise.reject(new Error("Expected captured fixture publication"));
        return Promise.resolve(
          Response.json({
            accountRevision: 3,
            replayed: false,
            items: envelope.batch.items.map((item, index) => ({
              index,
              result: {
                _tag: "published",
                ref: { _tag: "source", sourceUnitId: item.sourceUnitId },
              },
            })),
          }),
        );
      }
      if (!request.path.endsWith("/binding"))
        return Promise.reject(new Error(`Unexpected fixture endpoint ${request.path}`));
      return Promise.resolve(
        Response.json({
          accountId: "account-one",
          environmentId: request.environmentId,
          bindingId: "binding-one",
          enabled: true,
          epoch: 1,
          head: 2,
          headChangeId: "change-two",
        }),
      );
    });
    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const unit = yield* captured;
      const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const environmentId = yield* identity.getEnvironmentId;
      const store = yield* Store.SharedContextStore;
      const origin = unit.manifest.origin;
      if (origin._tag !== "capture") throw new Error("Expected captured fixture source");
      const stale = Array.from({ length: 33 }, (_, index) => ({
        ...unit,
        manifest: manifest({
          ...unit.manifest,
          sourceUnitId: `a-stale-${String(index).padStart(2, "0")}`,
          range: { first: index, last: index },
        }),
      }));
      yield* store.commitCapture({ throughSequence: 33, units: stale, gaps: [] });
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
        entities: [
          {
            key: entityKey({
              _tag: "link",
              environmentId,
              localProjectId: localProjectId("local-project"),
            }),
            changedAt: revision(2),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: "local-project",
                sharedProjectId: target,
                generation: 2,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 2,
              },
            }),
          },
          {
            key: entityKey({
              _tag: "link",
              environmentId,
              localProjectId: localProjectId("other-local"),
            }),
            changedAt: revision(2),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: "other-local",
                sharedProjectId: "project-three",
                generation: 1,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 2,
              },
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      yield* store.commitCapture({
        throughSequence: 35,
        gaps: [],
        units: [
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "z-active",
              sharedProjectId: target,
              origin: { ...origin, linkGeneration: 2, policyRevision: 2 },
            }),
          },
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "z-other",
              sharedProjectId: "project-three",
              origin: { ...origin, localProjectId: "other-local", policyRevision: 2 },
            }),
          },
        ],
      });
      expect(yield* Workers.uploadOnce).toEqual({ kind: "held", reason });
      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 2 });
      expect(stagedUnits).toEqual(["z-active", "z-other"]);
      expect(
        publications.flatMap((envelope) =>
          envelope.batch._tag === "captured"
            ? envelope.batch.items.map((item) => ({
                id: item.sourceUnitId,
                project: item.sharedProjectId,
                generation: item.origin._tag === "capture" ? item.origin.linkGeneration : null,
              }))
            : [],
        ),
      ).toEqual([
        { id: "z-active", project: target, generation: 2 },
        { id: "z-other", project: "project-three", generation: 1 },
      ]);
      const sql = yield* SqlClient.SqlClient;
      const outboxManifests = yield* decodeOutboxRows(
        yield* sql`SELECT manifest_json FROM shared_context_outbox WHERE account_id = ${unit.accountId}`,
      );
      expect(
        outboxManifests
          .filter((row) => row.manifest_json.sourceUnitId.startsWith("a-stale-"))
          .map((row) => ({
            project: row.manifest_json.sharedProjectId,
            origin:
              row.manifest_json.origin._tag === "capture"
                ? row.manifest_json.origin.linkGeneration
                : null,
          })),
      ).toEqual(Array.from({ length: 33 }, () => ({ project: "project-one", origin: 1 })));
      expect(
        (yield* store.retainedHistory({ accountId: unit.accountId })).sources.filter((source) =>
          source.sourceUnitId.startsWith("a-stale-"),
        ),
      ).toEqual([]);
      expect(yield* store.uploadSummary({ accountId: unit.accountId })).toEqual({
        pending: 0,
        held: [],
        rejected: 0,
        rejectedReasons: [],
      });
      expect(yield* store.pendingUploads({ accountId: unit.accountId, limit: 32 })).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  {
    rejected: "capacity",
    summary: {
      pending: 0,
      held: [{ reason: "capacity", count: 2 }],
      rejected: 0,
      rejectedReasons: [],
    },
  },
  {
    rejected: "integrity",
    summary: {
      pending: 1,
      held: [],
      rejected: 1,
      rejectedReasons: [{ reason: "integrity-mismatch", count: 1 }],
    },
  },
] as const)(
  "settles a $rejected chunk rejection on its uploads and keeps the account in sync",
  ({ rejected, summary }) => {
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/chunks"))
        return Promise.resolve(
          Response.json(
            {
              _tag: "SharedContextUploadRejectedError",
              code: "upload_rejected",
              reason: rejected,
              traceId: "trace",
            },
            { status: 409 },
          ),
        );
      if (!request.path.endsWith("/binding"))
        return Promise.reject(new Error(`Unexpected fixture endpoint ${request.path}`));
      return Promise.resolve(
        Response.json({
          accountId: "account-one",
          environmentId: request.environmentId,
          bindingId: "binding-one",
          enabled: true,
          epoch: 1,
          head: 2,
          headChangeId: "change-two",
        }),
      );
    });
    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const unit = yield* captured;
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const store = yield* Store.SharedContextStore;
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
        entities: [
          {
            key: entityKey({
              _tag: "link",
              environmentId,
              localProjectId: localProjectId("local-project"),
            }),
            changedAt: revision(2),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: "local-project",
                sharedProjectId: "project-one",
                generation: 1,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 2,
              },
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      const second = {
        ...unit,
        manifest: manifest({
          ...unit.manifest,
          sourceUnitId: "source-two",
          range: { first: 1, last: 1 },
        }),
      };
      yield* store.commitCapture({ throughSequence: 2, units: [unit, second], gaps: [] });
      expect(yield* Workers.uploadOnce).toEqual({
        kind: "held",
        reason: rejected === "capacity" ? "capacity" : "integrity-mismatch",
      });
      expect(yield* store.uploadSummary({ accountId: unit.accountId })).toEqual(summary);
      expect(
        (yield* store.readPartitions).map(
          (partition) => partition.kind === "active" && partition.mode,
        ),
      ).toEqual(["current"]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "publishes a password before a private key and rejects only a stored text that changed [control:sc-upload-stable-mask]",
  () => {
    const stagedTexts = new Map<string, string>();
    const publishedUnits: string[] = [];
    const layer = workerLayer((request) => {
      if (request.path.endsWith("/chunks")) {
        const chunk = staged(request.body);
        const bytes = Result.getOrThrow(Base64.decode(chunk.base64));
        stagedTexts.set(chunk.manifest.sourceUnitId, new TextDecoder().decode(bytes));
        return Promise.resolve(Response.json({ staged: true }));
      }
      if (request.path.endsWith("/publications")) {
        const { batch } = publication(request.body);
        if (batch._tag !== "captured")
          return Promise.reject(new Error("Expected captured fixture publication"));
        for (const item of batch.items) publishedUnits.push(item.sourceUnitId);
        return Promise.resolve(
          Response.json({
            accountRevision: 3,
            replayed: false,
            items: batch.items.map((item, index) => ({
              index,
              result: {
                _tag: "published",
                ref: { _tag: "source", sourceUnitId: item.sourceUnitId },
              },
            })),
          }),
        );
      }
      if (!request.path.endsWith("/binding"))
        return Promise.reject(new Error(`Unexpected fixture endpoint ${request.path}`));
      return Promise.resolve(
        Response.json({
          accountId: "account-one",
          environmentId: request.environmentId,
          bindingId: "binding-one",
          enabled: true,
          epoch: 1,
          head: 2,
          headChangeId: "change-two",
        }),
      );
    });
    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const label = "PRIVATE KEY";
      const key = `-----BEGIN ${label}-----\nMIIFixtureOnly9+\n-----END ${label}-----`;
      const unit = yield* capturedText(`password: ${key}x`);
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const store = yield* Store.SharedContextStore;
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
        entities: [
          {
            key: entityKey({
              _tag: "link",
              environmentId,
              localProjectId: localProjectId("local-project"),
            }),
            changedAt: revision(2),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: "local-project",
                sharedProjectId: "project-one",
                generation: 1,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 2,
              },
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      const changed = {
        ...unit,
        manifest: manifest({ ...unit.manifest, sourceUnitId: "a-changed-text" }),
      };
      yield* store.commitCapture({ throughSequence: 1, units: [changed, unit], gaps: [] });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE shared_context_outbox SET masked_text = 'password=longer-secret'
        WHERE item_id = 'a-changed-text'`;

      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      expect(publishedUnits).toEqual(["source-one"]);
      expect([...stagedTexts]).toEqual([["source-one", `password: ${"*".repeat(key.length + 1)}`]]);
      expect(yield* store.uploadSummary({ accountId: unit.accountId })).toEqual({
        pending: 0,
        held: [],
        rejected: 1,
        rejectedReasons: [{ reason: "integrity-mismatch", count: 1 }],
      });
    }).pipe(Effect.provide(layer));
  },
);

interface BackgroundCall {
  readonly operation: string;
  readonly atSeconds: number;
}
const pullResult = Schema.decodeUnknownSync(PullResult);
const hydrateResult = Schema.decodeUnknownSync(HydrateResult);
const claimResult = Schema.decodeUnknownSync(ClaimResult);
const publicationReceipt = Schema.decodeUnknownSync(PublicationReceipt);
const bindingView = Schema.decodeUnknownSync(BindingView);
const connectionStamp = Schema.decodeSync(Client.RelayConnectionStamp);
const changeAt = (head: number) => (head === 1 ? "change-one" : `change-${head}`);
const countCalls = (calls: ReadonlyArray<BackgroundCall>) => ({
  total: calls.length,
  operations: Object.fromEntries(
    [...new Set(calls.map((call) => call.operation))].map((operation) => [
      operation,
      calls.filter((call) => call.operation === operation).length,
    ]),
  ),
});
const callTimes = (calls: ReadonlyArray<BackgroundCall>, operation: string) =>
  calls.filter((call) => call.operation === operation).map((call) => call.atSeconds);
const domainEvent = Schema.decodeUnknownSync(OrchestrationV2DomainEventJson);
const ownerMessage = (sequence: number): OrchestrationV2StoredEvent => ({
  sequence,
  commandId: null,
  event: domainEvent({
    id: `event-${sequence}`,
    type: "message.updated",
    threadId: "thread-one",
    occurredAt: "2026-11-14T00:00:00.000Z",
    payload: {
      id: `message-${sequence}`,
      threadId: "thread-one",
      runId: null,
      nodeId: null,
      role: "user",
      createdBy: "user",
      creationSource: "web",
      text: "Keep the probe quiet while nothing changes",
      attachments: [],
      streaming: false,
      createdAt: "2026-11-14T00:00:00.000Z",
      updatedAt: "2026-11-14T00:00:00.000Z",
    },
  }),
});

const backgroundRelay = Effect.gen(function* () {
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const state: {
    head: number;
    stamp: Client.RelayConnectionStamp | null;
    failure: Client.RelayCallFailure | null;
    readonly failOn: Map<string, Client.RelayCallFailure>;
    claim: "nothing-due" | "claimed";
    heldPublications: boolean;
    unit: Store.CapturedUnit | undefined;
    readonly calls: BackgroundCall[];
    readonly cursors: Array<SyncCursor | null>;
  } = {
    head: 1,
    stamp: connectionStamp("a".repeat(64)),
    failure: null,
    failOn: new Map(),
    claim: "nothing-due",
    heldPublications: false,
    unit: undefined,
    calls: [],
    cursors: [],
  };
  const call = Effect.fn("test.backgroundRelayCall")(function* (operation: string) {
    state.calls.push({ operation, atSeconds: (yield* Clock.currentTimeMillis) / 1000 });
    const failure = state.failure ?? state.failOn.get(operation);
    if (failure !== undefined)
      return yield* new Client.SharedContextRelayCallError({ operation, failure });
  });
  const answerBinding = (cursor: SyncCursor | null) =>
    call("binding").pipe(
      Effect.andThen(
        Effect.sync(() => {
          state.cursors.push(cursor);
          return bindingView({
            accountId: "account-one",
            environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: state.head,
            headChangeId: changeAt(state.head),
          });
        }),
      ),
    );
  const service = Client.SharedContextRelayClient.of({
    connection: Effect.sync(() => state.stamp),
    binding: answerBinding,
    pull: (request) =>
      call("pull").pipe(
        Effect.andThen(
          Effect.sync(() =>
            pullResult({
              _tag: "changes",
              epoch: 1,
              through: state.head,
              throughChangeId: changeAt(state.head),
              head: state.head,
              headChangeId: changeAt(state.head),
              entries:
                state.head > (request.cursor?.revision ?? 0)
                  ? [
                      {
                        revision: state.head,
                        changeId: changeAt(state.head),
                        ref: { _tag: "record", recordId: "memory-one" },
                      },
                    ]
                  : [],
            }),
          ),
        ),
      ),
    hydrate: (request) =>
      call("hydrate").pipe(
        Effect.andThen(
          Effect.sync(() =>
            hydrateResult({
              epoch: 1,
              revision: state.head,
              changeId: changeAt(state.head),
              entities: request.refs.flatMap((ref): ReadonlyArray<unknown> =>
                ref._tag === "record"
                  ? [{ changedAt: state.head, entity: memory }]
                  : ref._tag === "source" && state.unit !== undefined
                    ? [
                        {
                          changedAt: 1,
                          entity: {
                            _tag: "source",
                            manifest: state.unit.manifest,
                            maskedText: state.unit.body.text,
                          },
                        },
                      ]
                    : ref._tag === "controls"
                      ? routineAuthorityEntities(environmentId, {
                          runId: "run-one",
                          dueKey: "manual:1",
                        }).slice(0, 1)
                      : ref._tag === "run"
                        ? routineAuthorityEntities(environmentId, {
                            runId: String(ref.runId),
                            dueKey: "manual:1",
                          }).slice(1, 2)
                        : ref._tag === "link"
                          ? routineAuthorityEntities(environmentId, {
                              runId: "run-one",
                              dueKey: "manual:1",
                            }).slice(2)
                          : [],
              ),
            }),
          ),
        ),
      ),
    stageChunk: () => call("stageChunk").pipe(Effect.as(true)),
    publish: ({ batch }) =>
      call("publish").pipe(
        Effect.andThen(
          Effect.sync(() => {
            const uploaded =
              batch._tag === "captured" || batch._tag === "imported" ? batch.items : null;
            if (uploaded !== null) state.head += 1;
            return publicationReceipt({
              accountRevision: state.head,
              replayed: false,
              items:
                uploaded !== null
                  ? uploaded.map((item, index) => ({
                      index,
                      result: {
                        _tag: "published",
                        ref: { _tag: "source", sourceUnitId: item.sourceUnitId },
                      },
                    }))
                  : state.heldPublications
                    ? [{ index: 0, result: { _tag: "held", reason: "capacity" } }]
                    : [],
            });
          }),
        ),
      ),
    claim: () =>
      call("claim").pipe(
        Effect.andThen(
          Effect.sync(() =>
            claimResult(
              state.claim === "claimed"
                ? {
                    _tag: "claimed",
                    run: {
                      runId: "run-one",
                      purpose: "day-dream",
                      dueKey: "manual:1",
                      state: {
                        _tag: "claimed",
                        environmentId,
                        claimEpoch: 1,
                        leaseExpiresAt: "2099-01-01T00:00:00.000Z",
                      },
                      inputCount: 1,
                      joinedRequests: 1,
                    },
                    claimEpoch: 1,
                    leaseExpiresAt: "2099-01-01T00:00:00.000Z",
                    inputs: [{ sourceUnitId: "source-one" }],
                    contextRecords: [],
                  }
                : { _tag: "nothing-due", nextDueAt: "2099-01-01T00:00:00.000Z" },
            ),
          ),
        ),
      ),
    renewClaim: () =>
      call("renewClaim").pipe(
        Effect.as({ _tag: "renewed" as const, leaseExpiresAt: "2099-01-01T00:00:00.000Z" }),
      ),
    snapshot: () => Effect.die(new Error("A current partition never asks for a snapshot")),
  });
  return { state, service };
});

const backgroundWorker = () => {
  const sources: Array<Effect.Effect<void>> = [];
  const events: OrchestrationV2StoredEvent[] = [];
  const layer = SharedContextRuntime.layerWorker.pipe(
    Layer.provide(
      Layer.succeed(
        Scheduler.Scheduler,
        Scheduler.Scheduler.of({
          register: <E, R>(_name: string, runDueWork: Effect.Effect<void, E, R>) =>
            Effect.gen(function* () {
              const context = yield* Effect.context<R>();
              const run = runDueWork.pipe(Effect.provideContext(context), Effect.orDie);
              sources.push(run);
              yield* run;
            }),
        }),
      ),
    ),
    Layer.provide(
      Layer.effect(
        EventStore.EventStoreV2,
        Effect.map(EventStore.EventStoreV2, (base) =>
          EventStore.EventStoreV2.of({
            ...base,
            read: (input) =>
              Stream.fromIterable(
                events.filter((stored) => stored.sequence > (input?.afterSequence ?? 0)),
              ),
          }),
        ),
      ).pipe(Layer.provide(EventStore.layer)),
    ),
  );
  const runFor = Effect.fn("test.runBackgroundTicks")(function* (seconds: number) {
    for (let elapsed = 0; elapsed < seconds; elapsed += 5) {
      yield* TestClock.adjust("5 seconds");
      yield* Effect.forEach(sources, (run) => run, { discard: true });
    }
  });
  return { layer, runFor, events };
};

const inBackground = <A, E, R>(
  jitter: -1 | 1,
  body: (input: {
    readonly relay: Effect.Success<typeof backgroundRelay>;
    readonly runFor: (seconds: number) => Effect.Effect<void>;
    readonly unit: Store.CapturedUnit;
    readonly events: OrchestrationV2StoredEvent[];
  }) => Effect.Effect<A, E, R>,
  prepare: (state: Effect.Success<typeof backgroundRelay>["state"]) => void = () => {},
) =>
  Effect.gen(function* () {
    const unit = yield* initializeRoutine;
    const relay = yield* backgroundRelay;
    relay.state.unit = unit;
    prepare(relay.state);
    const worker = backgroundWorker();
    return yield* body({ relay, runFor: worker.runFor, unit, events: worker.events }).pipe(
      Effect.provide(worker.layer),
      Effect.provideService(Client.SharedContextRelayClient, relay.service),
    );
  }).pipe(
    Effect.provideService(Random.Random, {
      nextDoubleUnsafe: () => (jitter + 1) / 2,
      nextIntUnsafe: () => 0,
    }),
    Effect.provideService(DistillRunner.DistillRunner, processingRunner({ count: 0 })),
    Effect.provide(workerLayer(() => Promise.reject(new Error("Background tests use no HTTP")))),
  );

it.effect.each([
  { jitter: -1, calls: 15 },
  { jitter: 1, calls: 10 },
] as const)(
  "sends $calls relay calls in an idle hour after warm-up with day dream on at jitter $jitter [control:sc-sync-idle]",
  ({ jitter, calls }) =>
    inBackground(jitter, ({ relay, runFor }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        const warm = relay.state.calls.length;
        yield* runFor(3600);
        expect(countCalls(relay.state.calls.slice(warm))).toEqual({
          total: calls,
          operations: { binding: calls },
        });
      }),
    ),
);

it.effect(
  "applies a revision from another machine within 365 s with no turn and sends the applied cursor on binding [control:sc-sync-live]",
  () =>
    inBackground(1, ({ relay, runFor }) =>
      Effect.gen(function* () {
        yield* runFor(745);
        expect(relay.state.calls.at(-1)).toEqual({ operation: "binding", atSeconds: 745 });
        const quiet = relay.state.calls.length;
        relay.state.head = 2;
        yield* runFor(370);
        expect(relay.state.calls.slice(quiet)).toEqual([
          { operation: "binding", atSeconds: 1105 },
          { operation: "pull", atSeconds: 1105 },
          { operation: "hydrate", atSeconds: 1105 },
          { operation: "binding", atSeconds: 1115 },
        ]);
        expect(relay.state.cursors.slice(-2)).toEqual([
          { epoch: 1, revision: 1, changeId: "change-one" },
          { epoch: 1, revision: 2, changeId: "change-2" },
        ]);
        expect(yield* (yield* Store.SharedContextStore).readPartitions).toEqual([
          {
            kind: "active",
            accountId: "account-one",
            bindingId: "binding-one",
            epoch: 1,
            cursor: 2,
            lastChangeId: "change-2",
            mode: "current",
          },
        ]);
      }),
    ),
);

it.effect.each([
  {
    commit: "queued",
    headMoved: false,
    calls: [
      { operation: "binding", atSeconds: 605 },
      { operation: "stageChunk", atSeconds: 605 },
      { operation: "publish", atSeconds: 605 },
    ],
  },
  {
    commit: "queued",
    headMoved: true,
    calls: [
      { operation: "binding", atSeconds: 605 },
      { operation: "binding", atSeconds: 605 },
      { operation: "pull", atSeconds: 605 },
      { operation: "hydrate", atSeconds: 605 },
      { operation: "binding", atSeconds: 605 },
      { operation: "stageChunk", atSeconds: 605 },
      { operation: "publish", atSeconds: 605 },
      { operation: "binding", atSeconds: 610 },
      { operation: "pull", atSeconds: 610 },
      { operation: "hydrate", atSeconds: 610 },
      { operation: "binding", atSeconds: 615 },
      { operation: "binding", atSeconds: 625 },
      { operation: "binding", atSeconds: 645 },
      { operation: "binding", atSeconds: 680 },
    ],
  },
  {
    commit: "captured",
    headMoved: false,
    calls: [
      { operation: "binding", atSeconds: 605 },
      { operation: "stageChunk", atSeconds: 605 },
      { operation: "publish", atSeconds: 605 },
      { operation: "binding", atSeconds: 610 },
      { operation: "pull", atSeconds: 610 },
      { operation: "hydrate", atSeconds: 610 },
      { operation: "binding", atSeconds: 615 },
      { operation: "binding", atSeconds: 625 },
      { operation: "binding", atSeconds: 645 },
      { operation: "binding", atSeconds: 680 },
    ],
  },
] as const)(
  "uploads a $commit unit by the next tick at the maximum probe delay (head moved by another machine: $headMoved) [control:sc-sync-wake]",
  ({ commit, headMoved, calls }) =>
    inBackground(-1, ({ relay, runFor, unit, events }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        const warm = relay.state.calls.length;
        if (headMoved) relay.state.head = 2;
        if (commit === "queued")
          yield* (yield* Store.SharedContextStore).commitCapture({
            throughSequence: 1,
            units: [unit],
            gaps: [],
          });
        else {
          yield* stampCaptureHeader({
            sequence: 1,
            projectId: localProjectId("local-project"),
            threadId: ThreadId.make("thread-one"),
            sourceClass: "owner-input",
          });
          events.push(ownerMessage(1));
        }
        yield* runFor(85);
        expect(relay.state.calls.slice(warm)).toEqual(calls);
      }),
    ),
);

it.effect.each([
  {
    outcome: "applied",
    step: { kind: "applied", through: 2, caughtUp: true },
    probes: [605, 615, 635, 670, 735],
  },
  { outcome: "unchanged", step: { kind: "idle" }, probes: [740] },
  { outcome: "failed", step: { kind: "relay-unreachable" }, probes: [740] },
] as const)(
  "resets the background probe delay only when an on-demand sync applied changes, here $outcome [control:sc-sync-turn]",
  ({ outcome, step, probes }) =>
    inBackground(-1, ({ relay, runFor }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        if (outcome === "applied") relay.state.head = 2;
        if (outcome === "failed") relay.state.failure = "relay-unreachable";
        expect(yield* Workers.syncOnce).toEqual(step);
        relay.state.failure = null;
        const onDemand = relay.state.calls.length;
        yield* runFor(140);
        expect(callTimes(relay.state.calls.slice(onDemand), "binding")).toEqual(probes);
      }),
    ),
);

it.effect.each([
  "relay-unreachable",
  "snapshot-changed",
  "protocol-error",
  "authority-revoked",
  "relink-required",
] as const)(
  "backs off the background probe after %s like a quiet probe [control:sc-sync-backoff]",
  (failure) =>
    inBackground(-1, ({ relay, runFor }) =>
      Effect.gen(function* () {
        relay.state.failure = failure;
        yield* runFor(600);
        const warm = relay.state.calls.length;
        yield* runFor(3600);
        expect(countCalls(relay.state.calls.slice(warm))).toEqual({
          total: 15,
          operations: { binding: 15 },
        });
      }),
    ),
);

it.effect(
  "keeps backing off after the empty pull that reconciles a transient protocol-error [control:sc-sync-backoff-reconcile]",
  () =>
    inBackground(-1, ({ relay, runFor }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        const warm = relay.state.calls.length;
        relay.state.failure = "protocol-error";
        yield* runFor(240);
        relay.state.failure = null;
        yield* runFor(3360);
        const hour = relay.state.calls.slice(warm);
        expect(callTimes(hour, "binding")).toEqual(
          Array.from({ length: 15 }, (_, probe) => 740 + 240 * probe),
        );
        expect(countCalls(hour)).toEqual({ total: 16, operations: { binding: 15, pull: 1 } });
      }),
    ),
);

it.effect.each([
  {
    failure: "capacity",
    stages: [605, 665, 785, 1025, 1505, 2465],
    calls: { total: 27, operations: { binding: 21, stageChunk: 6 } },
  },
  {
    failure: "policy",
    stages: [605, 665, 785, 1025, 1505, 2465],
    calls: { total: 27, operations: { binding: 21, stageChunk: 6 } },
  },
] as const)(
  "retries an upload that the relay holds or rejects for $failure only after a doubling delay, without waking the probe [control:sc-sync-held]",
  ({ failure, stages, calls }) =>
    inBackground(-1, ({ relay, runFor, unit }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        const warm = relay.state.calls.length;
        relay.state.failOn.set("stageChunk", failure);
        const store = yield* Store.SharedContextStore;
        yield* store.commitCapture({
          throughSequence: 1,
          units: [unit],
          gaps: [],
        });
        yield* runFor(3600);
        const hour = relay.state.calls.slice(warm);
        expect(callTimes(hour, "stageChunk")).toEqual(stages);
        expect(countCalls(hour)).toEqual(calls);
        const active = (yield* store.readPartitions).find((state) => state.kind === "active");
        expect(active?.mode).toBe("current");
        expect(yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).toHaveLength(
          1,
        );
      }),
    ),
);

it.effect.each(["relay-unreachable", "protocol-error"] as const)(
  "keeps the probe delay for an upload that waits behind a head it cannot pull, when pull fails with %s [control:sc-sync-behind-held]",
  (failure) =>
    inBackground(-1, ({ relay, runFor, unit }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        const warm = relay.state.calls.length;
        relay.state.head = 2;
        relay.state.failOn.set("pull", failure);
        yield* (yield* Store.SharedContextStore).commitCapture({
          throughSequence: 1,
          units: [unit],
          gaps: [],
        });
        yield* runFor(3600);
        const hour = relay.state.calls.slice(warm);
        expect(callTimes(hour, "pull")).toEqual(
          Array.from({ length: 15 }, (_, probe) => 605 + 240 * probe),
        );
        expect(countCalls(hour)).toEqual({ total: 31, operations: { binding: 16, pull: 15 } });
      }),
    ),
);

it.effect.each(["held", "protocol-error"] as const)(
  "retries a day dream publication that the relay answers with %s after a doubling delay, not on each tick [control:sc-routine-held]",
  (answer) =>
    inBackground(
      -1,
      ({ relay, runFor }) =>
        Effect.gen(function* () {
          yield* runFor(3600);
          expect(callTimes(relay.state.calls, "claim")).toEqual([0]);
          expect(callTimes(relay.state.calls, "publish")).toEqual([0, 60, 180, 420, 900, 1860]);
        }),
      (state) => {
        state.claim = "claimed";
        if (answer === "held") state.heldPublications = true;
        else state.failOn.set("publish", answer);
      },
    ),
);

it.effect(
  "probes on the next tick after a new connection stamp at the maximum delay [control:sc-sync-relink]",
  () =>
    inBackground(-1, ({ relay, runFor }) =>
      Effect.gen(function* () {
        yield* runFor(600);
        const warm = relay.state.calls.length;
        relay.state.stamp = connectionStamp("b".repeat(64));
        yield* runFor(5);
        expect(relay.state.calls.slice(warm)).toEqual([{ operation: "binding", atSeconds: 605 }]);
      }),
    ),
);

it.effect(
  "bounds pre-binding upload failures, no-model ticks, binding mismatches, and protects active gates from late failures [control:sco-s1-retry-transition]",
  () =>
    Effect.gen(function* () {
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const store = yield* Store.SharedContextStore;
      const unit = yield* initializeRoutine;
      yield* store.commitCapture({ throughSequence: 1, units: [unit], gaps: [] });

      let stamp: Client.RelayConnectionStamp = connectionStamp("a".repeat(64));
      let currentBindingId = "binding-one";
      let bindingFail: Client.RelayCallFailure | null = "relay-unreachable";
      let bindingGate: Deferred.Deferred<void> | null = null;
      let bindingEntered: Deferred.Deferred<void> | null = null;
      let readiness: DayDreamReadiness = {
        _tag: "unavailable",
        reason: "not-ready",
        provider: "Codex",
      };
      const calls: BackgroundCall[] = [];
      const recordCall = Effect.fn("test.retryTransitionCall")(function* (operation: string) {
        calls.push({ operation, atSeconds: (yield* Clock.currentTimeMillis) / 1000 });
      });

      const remote = Client.SharedContextRelayClient.of({
        connection: Effect.sync(() => stamp),
        binding: () =>
          Effect.gen(function* () {
            yield* recordCall("binding");
            const entered = bindingEntered;
            const gate = bindingGate;
            if (entered !== null && gate !== null) {
              bindingEntered = null;
              bindingGate = null;
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(gate);
              return yield* new Client.SharedContextRelayCallError({
                operation: "binding",
                failure: "relay-unreachable",
              });
            }
            if (bindingFail !== null)
              return yield* new Client.SharedContextRelayCallError({
                operation: "binding",
                failure: bindingFail,
              });
            return bindingView({
              accountId: "account-one",
              environmentId,
              bindingId: currentBindingId,
              enabled: true,
              epoch: 1,
              head: 1,
              headChangeId: "change-one",
            });
          }),
        pull: () =>
          recordCall("pull").pipe(
            Effect.as(
              pullResult({
                _tag: "changes",
                epoch: 1,
                through: 1,
                throughChangeId: "change-one",
                head: 1,
                headChangeId: "change-one",
                entries: [],
              }),
            ),
          ),
        hydrate: () =>
          recordCall("hydrate").pipe(
            Effect.as(
              hydrateResult({
                epoch: 1,
                revision: 1,
                changeId: "change-one",
                entities: [
                  {
                    changedAt: 1,
                    entity: hydrated({
                      _tag: "controls",
                      controls: {
                        ...controls.controls,
                        routine: { ...controls.controls.routine, enabled: true },
                      },
                    }),
                  },
                  {
                    changedAt: 1,
                    entity: hydrated(routineLink(environmentId, "active", 1).entity),
                  },
                ],
              }),
            ),
          ),
        snapshot: () =>
          recordCall("snapshot").pipe(
            Effect.as({
              epoch: epoch(1),
              revision: revision(1),
              changeId: changeId("change-one"),
              refs: [
                { _tag: "controls" as const },
                {
                  _tag: "link" as const,
                  environmentId,
                  localProjectId: localProjectId("local-project"),
                },
              ],
              nextAfter: null,
            }),
          ),
        stageChunk: () => recordCall("stageChunk").pipe(Effect.as(true)),
        publish: ({ batch }) =>
          recordCall("publish").pipe(
            Effect.as(
              publicationReceipt({
                accountRevision: 1,
                replayed: false,
                items:
                  batch._tag === "captured"
                    ? batch.items.map((item, index) => ({
                        index,
                        result: {
                          _tag: "published",
                          ref: { _tag: "source", sourceUnitId: item.sourceUnitId },
                        },
                      }))
                    : [],
              }),
            ),
          ),
        claim: () =>
          recordCall("claim").pipe(
            Effect.as(claimResult({ _tag: "nothing-due", nextDueAt: "2099-01-01T00:00:00.000Z" })),
          ),
        renewClaim: () =>
          recordCall("renewClaim").pipe(
            Effect.as({ _tag: "renewed" as const, leaseExpiresAt: "2099-01-01T00:00:00.000Z" }),
          ),
      });

      const runner = DistillRunner.DistillRunner.of({
        status: Effect.sync(() => readiness),
        distill: () => Effect.die("No generation expected in retry transition test"),
      });

      // 1. Direct pre-binding uploadOnce outage must hold via probe cadence (<= 15 calls/h after warm-up).
      yield* Effect.gen(function* () {
        const restoreCurrent = store.writePartitions([
          {
            kind: "active",
            accountId: unit.accountId,
            bindingId: bindingId("binding-one"),
            epoch: epoch(1),
            cursor: revision(1),
            lastChangeId: changeId("change-one"),
            mode: "current",
          },
        ]);
        for (let elapsed = 0; elapsed < 600; elapsed += 5) {
          yield* restoreCurrent;
          yield* Workers.uploadOnce;
          yield* TestClock.adjust("5 seconds");
        }
        const warmUploads = calls.length;
        for (let elapsed = 0; elapsed < 3600; elapsed += 5) {
          yield* restoreCurrent;
          yield* Workers.uploadOnce;
          yield* TestClock.adjust("5 seconds");
        }
        expect(calls.slice(warmUploads).length).toBeLessThanOrEqual(15);
        expect(calls.slice(warmUploads).length).toBeGreaterThanOrEqual(10);

        // 2. Drive both scheduler sources through outage, then no-model state, then readiness change.
        const worker = backgroundWorker();
        yield* Effect.gen(function* () {
          // Outage with both scheduler sources
          yield* worker.runFor(600);
          const warmOutage = calls.length;
          yield* worker.runFor(3600);
          expect(calls.slice(warmOutage).length).toBeLessThanOrEqual(15);

          // Relay recovers while runner is still not ready (no-model state)
          bindingFail = null;
          stamp = connectionStamp("b".repeat(64));
          yield* worker.runFor(600);
          const warmNoModel = calls.length;
          yield* worker.runFor(3600);
          const noModelWindow = calls.slice(warmNoModel);
          expect(noModelWindow.length).toBeLessThanOrEqual(15);
          expect(callTimes(noModelWindow, "claim")).toEqual([]);

          // Model becomes ready -> next tick makes one claim attempt immediately
          readiness = { _tag: "ready", provider: "Codex", model: "GPT-5", replaces: null };
          const beforeReady = calls.length;
          yield* worker.runFor(5);
          expect(callTimes(calls.slice(beforeReady), "claim")).toHaveLength(1);

          // Binding mismatch in routineOnce holds claim gate instead of hammering binding every 5s
          currentBindingId = "binding-two";
          yield* store.applySyncPage({
            accountId: unit.accountId,
            bindingId: bindingId("binding-one"),
            through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
            mode: "current",
            replaceSnapshot: false,
            entities: [
              {
                key: entityKey({ _tag: "controls" }),
                changedAt: revision(2),
                entity: hydrated({
                  _tag: "controls",
                  controls: {
                    ...controls.controls,
                    routine: { ...controls.controls.routine, enabled: true, changedAt: 2 },
                  },
                }),
              },
            ],
          });
          const beforeMismatch = calls.length;
          yield* Workers.routineOnce;
          yield* TestClock.adjust("5 seconds");
          yield* Workers.routineOnce;
          expect(callTimes(calls.slice(beforeMismatch), "binding")).toHaveLength(1);

          // Late failure from an old request cannot close the active binding's gate
          bindingEntered = yield* Deferred.make<void>();
          bindingGate = yield* Deferred.make<void>();
          const oldGate = bindingGate;
          const oldEntered = bindingEntered;
          yield* TestClock.adjust(Workers.CLAIM_RETRY_BASE_MS);
          const lateFiber = yield* Effect.forkChild(Workers.routineOnce);
          yield* Deferred.await(oldEntered);

          // Rediscovery updates the active partition to binding-two while old request is in flight
          stamp = connectionStamp("c".repeat(64));
          yield* Workers.syncOnce;

          // Now the old request fails late
          yield* Deferred.succeed(oldGate, undefined);
          yield* Fiber.join(lateFiber);

          // Active binding's gate must stay open and make 1 claim attempt on the next eligible tick
          const beforeActive = calls.length;
          expect(yield* Workers.routineOnce).toEqual({ kind: "idle" });
          expect(callTimes(calls.slice(beforeActive), "claim")).toHaveLength(1);
        }).pipe(Effect.provide(worker.layer));
      }).pipe(
        Effect.provideService(Client.SharedContextRelayClient, remote),
        Effect.provideService(DistillRunner.DistillRunner, runner),
      );
    }).pipe(
      Effect.provideService(Random.Random, {
        nextDoubleUnsafe: () => 0,
        nextIntUnsafe: () => 0,
      }),
      Effect.provide(
        workerLayer(() => Promise.reject(new Error("Transition test uses mock relay"))),
      ),
    ),
);

it.effect(
  "retries transient renew failures inside the confirmed lease without cancelling generation and stops on expiry or takeover [control:sco-s1-renew-retry]",
  () =>
    Effect.gen(function* () {
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const baseRelay = yield* Client.SharedContextRelayClient;
      const store = yield* Store.SharedContextStore;
      const journalStore = yield* RoutineStore.SharedContextRoutineStore;
      const unit = yield* initializeRoutine;
      const stamp = connectionStamp("a".repeat(64));

      // Case 1: Transient renew errors recover inside the original lease and commit one result
      {
        let renewAttempts = 0;
        let modelCalls = 0;
        let publications = 0;
        let cancelledCount = 0;
        const renewAtSeconds: number[] = [];
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<DistillRunner.DistillOutput>();
        const recovered = yield* Deferred.make<void>();

        const remote = Client.SharedContextRelayClient.of({
          ...baseRelay,
          connection: Effect.succeed(stamp),
          binding: () =>
            Effect.succeed(
              bindingView({
                accountId: "account-one",
                environmentId,
                bindingId: "binding-one",
                enabled: true,
                epoch: 1,
                head: 1,
                headChangeId: "change-one",
              }),
            ),
          claim: () =>
            Effect.succeed(
              claimResult({
                _tag: "claimed",
                run: {
                  runId: "run-recover",
                  purpose: "day-dream",
                  dueKey: "renew-recover",
                  state: {
                    _tag: "claimed",
                    environmentId,
                    claimEpoch: 1,
                    leaseExpiresAt: "1970-01-01T00:03:00.000Z",
                  },
                  inputCount: 1,
                  joinedRequests: 1,
                },
                claimEpoch: 1,
                leaseExpiresAt: "1970-01-01T00:03:00.000Z",
                inputs: [{ sourceUnitId: "source-one" }],
                contextRecords: [],
              }),
            ),
          hydrate: () =>
            Effect.succeed(
              hydrateResult({
                epoch: 1,
                revision: 1,
                changeId: "change-one",
                entities: [
                  {
                    changedAt: 1,
                    entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
                  },
                  ...routineAuthorityEntities(environmentId, {
                    runId: "run-recover",
                    dueKey: "renew-recover",
                    leaseExpiresAt: "1970-01-01T00:03:00.000Z",
                  }),
                ],
              }),
            ),
          renewClaim: () =>
            Effect.gen(function* () {
              renewAttempts += 1;
              renewAtSeconds.push((yield* Clock.currentTimeMillis) / 1000);
              if (renewAttempts <= 2)
                return yield* new Client.SharedContextRelayCallError({
                  operation: "renewClaim",
                  failure: "relay-unreachable",
                });
              if (renewAttempts === 3) yield* Deferred.succeed(recovered, undefined);
              return { _tag: "renewed" as const, leaseExpiresAt: "1970-01-01T00:05:00.000Z" };
            }),
          publish: () =>
            Effect.sync(() => {
              publications += 1;
              return publicationReceipt({ accountRevision: 2, replayed: false, items: [] });
            }),
        });

        const pending = yield* Workers.routineOnce.pipe(
          Effect.provideService(Client.SharedContextRelayClient, remote),
          Effect.provideService(DistillRunner.DistillRunner, {
            status: modelReady,
            distill: () =>
              Effect.sync(() => {
                modelCalls += 1;
              }).pipe(
                Effect.andThen(Deferred.succeed(started, undefined)),
                Effect.andThen(Deferred.await(release)),
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    cancelledCount += 1;
                  }),
                ),
              ),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        // Heartbeat at 60s fails, retries at 65s (+5s) fail, retries at 75s (+10s) succeed!
        yield* TestClock.adjust("60 seconds");
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("10 seconds");
        const outcome = yield* Effect.raceFirst(
          Deferred.await(recovered).pipe(Effect.as({ kind: "recovered" as const })),
          Fiber.join(pending).pipe(Effect.map((step) => ({ kind: "ended-early" as const, step }))),
        );
        expect(outcome).toEqual({ kind: "recovered" });
        expect(cancelledCount).toBe(0);
        expect(renewAtSeconds).toEqual([60, 65, 75]);
        yield* Deferred.succeed(release, {
          candidates: [],
          outcomes: [{ input: { sourceUnitId: unit.manifest.sourceUnitId }, outcome: "processed" }],
          failure: null,
        });
        expect(yield* Fiber.join(pending)).toEqual({ kind: "published", runId: "run-recover" });
        expect(modelCalls).toBe(1);
        expect(publications).toBe(1);
        expect(yield* journalStore.read(unit.accountId)).toBeNull();
      }

      // Case 2: Every renew fails through lease expiry + takeover -> stops at expiry, zero stale publications, zero second model calls
      {
        const now = yield* Clock.currentTimeMillis;
        const expiryIso = DateTime.formatIso(DateTime.makeUnsafe(now + 90_000));
        let modelCalls = 0;
        let publications = 0;
        const started = yield* Deferred.make<void>();
        const cancelled = yield* Deferred.make<void>();
        const neverRelease = yield* Deferred.make<DistillRunner.DistillOutput>();

        const remote = Client.SharedContextRelayClient.of({
          ...baseRelay,
          connection: Effect.succeed(stamp),
          binding: () =>
            Effect.succeed(
              bindingView({
                accountId: "account-one",
                environmentId,
                bindingId: "binding-one",
                enabled: true,
                epoch: 1,
                head: 1,
                headChangeId: "change-one",
              }),
            ),
          claim: () =>
            Effect.succeed(
              claimResult({
                _tag: "claimed",
                run: {
                  runId: "run-expire",
                  purpose: "day-dream",
                  dueKey: "renew-expire",
                  state: {
                    _tag: "claimed",
                    environmentId,
                    claimEpoch: 1,
                    leaseExpiresAt: expiryIso,
                  },
                  inputCount: 1,
                  joinedRequests: 1,
                },
                claimEpoch: 1,
                leaseExpiresAt: expiryIso,
                inputs: [{ sourceUnitId: "source-one" }],
                contextRecords: [],
              }),
            ),
          hydrate: () =>
            Effect.succeed(
              hydrateResult({
                epoch: 1,
                revision: 1,
                changeId: "change-one",
                entities: [
                  {
                    changedAt: 1,
                    entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
                  },
                  ...routineAuthorityEntities(environmentId, {
                    runId: "run-expire",
                    dueKey: "renew-expire",
                    leaseExpiresAt: expiryIso,
                  }),
                ],
              }),
            ),
          renewClaim: () =>
            Effect.fail(
              new Client.SharedContextRelayCallError({
                operation: "renewClaim",
                failure: "relay-unreachable",
              }),
            ),
          publish: () =>
            Effect.sync(() => {
              publications += 1;
              return publicationReceipt({
                accountRevision: 2,
                replayed: false,
                items: [{ index: 0, result: { _tag: "rejected", reason: "stale-claim" } }],
              });
            }),
        });

        const pending = yield* Workers.routineOnce.pipe(
          Effect.provideService(Client.SharedContextRelayClient, remote),
          Effect.provideService(DistillRunner.DistillRunner, {
            status: modelReady,
            distill: () =>
              Effect.sync(() => {
                modelCalls += 1;
              }).pipe(
                Effect.andThen(Deferred.succeed(started, undefined)),
                Effect.andThen(Deferred.await(neverRelease)),
                Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
              ),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        yield* TestClock.adjust("90 seconds");
        yield* Deferred.await(cancelled);
        expect(yield* Fiber.join(pending)).toEqual({ kind: "fenced", runId: "run-expire" });
        expect(modelCalls).toBe(1);
        expect(publications).toBe(0);
        expect(yield* journalStore.read(unit.accountId)).toBeNull();

        // After takeover at expiry, a subsequent tick publishes nothing under the old claim and makes no second model call.
        const afterTakeover = Client.SharedContextRelayClient.of({
          ...remote,
          claim: () => Effect.succeed(claimResult({ _tag: "held-by-other", runId: "run-expire" })),
        });
        yield* store.writePartitions([
          {
            kind: "active",
            accountId: unit.accountId,
            bindingId: bindingId("binding-one"),
            epoch: epoch(1),
            cursor: revision(1),
            lastChangeId: changeId("change-one"),
            mode: "current",
          },
        ]);
        expect(
          yield* Workers.routineOnce.pipe(
            Effect.provideService(Client.SharedContextRelayClient, afterTakeover),
            Effect.provideService(DistillRunner.DistillRunner, {
              status: modelReady,
              distill: () => Effect.die("Takeover must not trigger a second model call"),
            }),
          ),
        ).toEqual({ kind: "idle" });
        expect(publications).toBe(0);
        expect(modelCalls).toBe(1);
      }

      // Case 3: Environment clock +4 minutes ahead of relay (within 300s DPoP skew) still renews & publishes
      // both with relayNow (S1+ relay) and without relayNow (pre-S1 relay); -4 minutes behind still fences at real TTL.
      for (const includeRelayNow of [true, false]) {
        yield* TestClock.adjust("10 minutes");
        const localNowMs = yield* Clock.currentTimeMillis;
        const relayOffsetMs = -240_000; // relay clock is 4 minutes behind local clock
        const relayLeaseAt = (atLocalMs: number) => ({
          leaseExpiresAt: DateTime.formatIso(
            DateTime.makeUnsafe(atLocalMs + relayOffsetMs + 180_000),
          ),
          ...(includeRelayNow
            ? { relayNow: DateTime.formatIso(DateTime.makeUnsafe(atLocalMs + relayOffsetMs)) }
            : {}),
        });
        let renewCount = 0;
        let publishedCount = 0;
        const started = yield* Deferred.make<void>();
        const renewed = yield* Deferred.make<void>();
        const release = yield* Deferred.make<DistillRunner.DistillOutput>();
        const initialLease = relayLeaseAt(localNowMs);
        const runId = includeRelayNow ? "run-skew-ahead-relay-now" : "run-skew-ahead-legacy";

        const skewedRemote = Client.SharedContextRelayClient.of({
          ...baseRelay,
          connection: Effect.succeed(stamp),
          binding: () =>
            Effect.succeed(
              bindingView({
                accountId: "account-one",
                environmentId,
                bindingId: "binding-one",
                enabled: true,
                epoch: 1,
                head: 1,
                headChangeId: "change-one",
              }),
            ),
          claim: () =>
            Effect.succeed(
              claimResult({
                _tag: "claimed",
                run: {
                  runId,
                  purpose: "day-dream",
                  dueKey: runId,
                  state: {
                    _tag: "claimed",
                    environmentId,
                    claimEpoch: 1,
                    leaseExpiresAt: initialLease.leaseExpiresAt,
                  },
                  inputCount: 1,
                  joinedRequests: 1,
                },
                claimEpoch: 1,
                ...initialLease,
                inputs: [{ sourceUnitId: "source-one" }],
                contextRecords: [],
              }),
            ),
          hydrate: () =>
            Effect.succeed(
              hydrateResult({
                epoch: 1,
                revision: 1,
                changeId: "change-one",
                entities: [
                  {
                    changedAt: 1,
                    entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
                  },
                  ...routineAuthorityEntities(environmentId, {
                    runId,
                    dueKey: runId,
                    leaseExpiresAt: initialLease.leaseExpiresAt,
                  }),
                ],
              }),
            ),
          renewClaim: () =>
            Effect.gen(function* () {
              renewCount += 1;
              if (renewCount === 1) yield* Deferred.succeed(renewed, undefined);
              const now = yield* Clock.currentTimeMillis;
              return { _tag: "renewed" as const, ...relayLeaseAt(now) };
            }),
          publish: () =>
            Effect.sync(() => {
              publishedCount += 1;
              return publicationReceipt({ accountRevision: 2, replayed: false, items: [] });
            }),
        });

        const pending = yield* Workers.routineOnce.pipe(
          Effect.provideService(Client.SharedContextRelayClient, skewedRemote),
          Effect.provideService(DistillRunner.DistillRunner, {
            status: modelReady,
            distill: () =>
              Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        yield* TestClock.adjust("60 seconds");
        yield* Deferred.await(renewed);
        yield* Deferred.succeed(release, {
          candidates: [],
          outcomes: [{ input: { sourceUnitId: unit.manifest.sourceUnitId }, outcome: "processed" }],
          failure: null,
        });
        expect(yield* Fiber.join(pending)).toEqual({ kind: "published", runId });
        expect(renewCount).toBe(2);
        expect(publishedCount).toBe(1);
      }

      // Case 4: Environment clock -4 minutes behind relay fences at real 180s lease TTL (does not overrun to 420s).
      {
        const localNowMs = yield* Clock.currentTimeMillis;
        const relayNowMs = localNowMs + 240_000;
        const leaseIso = DateTime.formatIso(DateTime.makeUnsafe(relayNowMs + 180_000));
        const relayNowIso = DateTime.formatIso(DateTime.makeUnsafe(relayNowMs));
        const started = yield* Deferred.make<void>();
        const cancelled = yield* Deferred.make<void>();
        const neverRelease = yield* Deferred.make<DistillRunner.DistillOutput>();

        const behindRemote = Client.SharedContextRelayClient.of({
          ...baseRelay,
          connection: Effect.succeed(stamp),
          binding: () =>
            Effect.succeed(
              bindingView({
                accountId: "account-one",
                environmentId,
                bindingId: "binding-one",
                enabled: true,
                epoch: 1,
                head: 1,
                headChangeId: "change-one",
              }),
            ),
          claim: () =>
            Effect.succeed(
              claimResult({
                _tag: "claimed",
                run: {
                  runId: "run-skew-behind",
                  purpose: "day-dream",
                  dueKey: "run-skew-behind",
                  state: {
                    _tag: "claimed",
                    environmentId,
                    claimEpoch: 1,
                    leaseExpiresAt: leaseIso,
                  },
                  inputCount: 1,
                  joinedRequests: 1,
                },
                claimEpoch: 1,
                leaseExpiresAt: leaseIso,
                relayNow: relayNowIso,
                inputs: [{ sourceUnitId: "source-one" }],
                contextRecords: [],
              }),
            ),
          hydrate: () =>
            Effect.succeed(
              hydrateResult({
                epoch: 1,
                revision: 1,
                changeId: "change-one",
                entities: [
                  {
                    changedAt: 1,
                    entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
                  },
                  ...routineAuthorityEntities(environmentId, {
                    runId: "run-skew-behind",
                    dueKey: "run-skew-behind",
                    leaseExpiresAt: leaseIso,
                  }),
                ],
              }),
            ),
          renewClaim: () =>
            Effect.fail(
              new Client.SharedContextRelayCallError({
                operation: "renewClaim",
                failure: "relay-unreachable",
              }),
            ),
          publish: () => Effect.die("Expired skewed lease must not publish"),
        });

        const pending = yield* Workers.routineOnce.pipe(
          Effect.provideService(Client.SharedContextRelayClient, behindRemote),
          Effect.provideService(DistillRunner.DistillRunner, {
            status: modelReady,
            distill: () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(neverRelease)),
                Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
              ),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        yield* TestClock.adjust("180 seconds");
        yield* Deferred.await(cancelled);
        expect(yield* Fiber.join(pending)).toEqual({ kind: "fenced", runId: "run-skew-behind" });
      }
    }).pipe(
      Effect.provide(
        workerLayer(() => Promise.reject(new Error("Renew retry test uses mock relay"))),
      ),
    ),
);

it.effect(
  "syncs per-thread capture policies, enforces capture/upload fences, clears policy retry gates on sync, and holds fresh rollbacks until verified snapshot recovery [control:sco-s2-capture-sync-workers]",
  () => {
    let remoteEpoch = 1;
    let remoteHead = 1;
    let remoteChangeId = "change-one";
    let remotePolicies:
      | Array<{
          readonly environmentId: string;
          readonly threadId: string;
          readonly excluded: boolean;
          readonly changedAt: number;
          readonly lastExcludedAt: number;
        }>
      | undefined = [];
    let failStagePolicyFor: string | null = null;
    let failStagePolicyRejection: string | undefined;
    let failSnapshot = false;
    const stagedUnits: string[] = [];
    const publishedUnits: string[] = [];
    let snapshotCalls = 0;

    const layer = workerLayer((request) => {
      if (request.path.endsWith("/binding")) {
        return Promise.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: request.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: remoteEpoch,
            head: remoteHead,
            headChangeId: remoteChangeId,
          }),
        );
      }
      if (request.path.endsWith("/changes")) {
        return Promise.resolve(
          Response.json({
            _tag: "changes",
            epoch: remoteEpoch,
            through: remoteHead,
            throughChangeId: remoteChangeId,
            head: remoteHead,
            headChangeId: remoteChangeId,
            entries: [
              { revision: remoteHead, changeId: remoteChangeId, ref: { _tag: "controls" } },
            ],
          }),
        );
      }
      if (request.path.endsWith("/snapshot")) {
        snapshotCalls += 1;
        if (failSnapshot) {
          return Promise.reject(new TypeError("relay offline during recovery"));
        }
        return Promise.resolve(
          Response.json({
            epoch: remoteEpoch,
            revision: remoteHead,
            changeId: remoteChangeId,
            refs: [
              { _tag: "controls" },
              {
                _tag: "link",
                environmentId: request.environmentId,
                localProjectId: "local-project",
              },
            ],
            nextAfter: null,
          }),
        );
      }
      if (request.path.endsWith("/hydrate")) {
        const hydrateBody = request.body as {
          readonly refs?: ReadonlyArray<{ readonly _tag: string }>;
        };
        const wantsLink = hydrateBody.refs?.some((ref) => ref._tag === "link") ?? false;
        return Promise.resolve(
          Response.json({
            epoch: remoteEpoch,
            revision: remoteHead,
            changeId: remoteChangeId,
            entities: [
              {
                changedAt: remoteHead,
                entity: {
                  ...controls,
                  ...(remotePolicies === undefined
                    ? {}
                    : { threadCapturePolicies: remotePolicies }),
                },
              },
              ...(wantsLink
                ? [
                    {
                      changedAt: remoteHead,
                      entity: {
                        _tag: "link",
                        link: {
                          environmentId: request.environmentId,
                          localProjectId: "local-project",
                          sharedProjectId: "project-one",
                          generation: 1,
                          state: "active",
                          captureEnabled: true,
                          captureChangedAt: remoteHead,
                        },
                      },
                    },
                  ]
                : []),
            ],
          }),
        );
      }
      if (request.path.endsWith("/chunks")) {
        const item = staged(request.body).manifest;
        stagedUnits.push(item.sourceUnitId);
        if (failStagePolicyFor !== null && item.sourceUnitId === failStagePolicyFor) {
          return Promise.resolve(
            Response.json(
              {
                _tag: "SharedContextUploadRejectedError",
                code: "upload_rejected",
                reason: "policy",
                ...(failStagePolicyRejection === undefined
                  ? {}
                  : { rejection: failStagePolicyRejection }),
                traceId: "trace-policy",
              },
              { status: 409 },
            ),
          );
        }
        return Promise.resolve(Response.json({ staged: true }));
      }
      if (request.path.endsWith("/publications")) {
        const envelope = publication(request.body);
        if (envelope.batch._tag !== "captured") {
          return Promise.reject(new Error("Expected captured publication"));
        }
        for (const item of envelope.batch.items) publishedUnits.push(item.sourceUnitId);
        return Promise.resolve(
          Response.json({
            accountRevision: remoteHead,
            replayed: false,
            items: envelope.batch.items.map((item, index) => ({
              index,
              result: {
                _tag: "published",
                ref: { _tag: "source", sourceUnitId: item.sourceUnitId },
              },
            })),
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected endpoint ${request.path}`));
    });

    return Effect.gen(function* () {
      yield* link;
      yield* seedCache;
      const store = yield* Store.SharedContextStore;
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
        .getEnvironmentId;
      const unit = yield* captured;
      const baseOrigin = unit.manifest.origin;
      if (baseOrigin._tag !== "capture") throw new Error("Expected capture origin");
      const excludedThread = ThreadId.make("thread-excluded");
      const allowedThread = ThreadId.make("thread-allowed");
      const localProject = localProjectId("local-project");

      // Seed active link at revision 1 so capture and upload are eligible.
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "link", environmentId, localProjectId: localProject }),
            changedAt: revision(1),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: localProject,
                sharedProjectId: "project-one",
                generation: 1,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 1,
              },
            }),
          },
        ],
      });

      // Stage race: relay returns 409 policy for thread-excluded before local sync catches up.
      yield* store.commitCapture({
        throughSequence: 1,
        gaps: [],
        units: [
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "a-excluded-pre-sync",
              origin: { ...baseOrigin, threadId: excludedThread, policyRevision: 1 },
            }),
          },
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "b-allowed-thread",
              origin: { ...baseOrigin, threadId: allowedThread, policyRevision: 1 },
            }),
          },
        ],
      });
      failStagePolicyFor = "a-excluded-pre-sync";
      expect(yield* Workers.uploadOnce).toEqual({ kind: "held", reason: "policy" });
      // While backed off and before sync applies updated controls, uploadOnce stays held without hitting relay.
      const stagedCountDuringHold = stagedUnits.length;
      expect(yield* Workers.uploadOnce).toEqual({ kind: "held", reason: "policy" });
      expect(stagedUnits.length).toBe(stagedCountDuringHold);

      // Policy-only sync update at rev 2 excludes thread-excluded and clears the upload "policy" retry gate.
      remoteHead = 2;
      remoteChangeId = "change-policy-2";
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: true,
          changedAt: 2,
          lastExcludedAt: 2,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "applied", through: 2, caughtUp: true });
      failStagePolicyFor = null;

      // Without advancing TestClock past the 60s backoff, uploadOnce immediately settles the doomed unit locally and publishes the allowed thread.
      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      expect(publishedUnits).toEqual(["b-allowed-thread"]);
      expect(
        (yield* store.retainedHistory({ accountId: unit.accountId })).sources.find(
          (source) => source.sourceUnitId === "a-excluded-pre-sync",
        ),
      ).toBeUndefined();

      // loadCapturePolicy, stampCaptureHeader, and direct capture enforce thread exclusion.
      expect(
        yield* loadCapturePolicy({
          projectId: localProject,
          threadId: excludedThread,
          environmentId,
        }),
      ).toMatchObject({ _tag: "gap", reason: "capture-paused" });
      expect(
        yield* loadCapturePolicy({
          projectId: localProject,
          threadId: allowedThread,
          environmentId,
        }),
      ).toMatchObject({ _tag: "capture" });
      yield* stampCaptureHeader({
        sequence: 10,
        projectId: localProject,
        threadId: excludedThread,
        sourceClass: "owner-input",
      });
      expect((yield* readCaptureHeader(10))?.stamp).toMatchObject({
        _tag: "gap",
        reason: "capture-paused",
      });
      expect(
        yield* capture({
          projectId: localProject,
          threadId: excludedThread,
          driver: ProviderDriverKind.make("codex"),
          sourceKey: "direct-excluded",
          sourceClass: "owner-input",
          text: "Do not capture",
          ordinal: 11,
        }),
      ).toEqual({ kind: "gap", reason: "capture-paused" });

      // Re-enable at rev 4 (lastExcludedAt: 2): legacy stamp at rev 3 is rejected locally, rev 4 publishes.
      remoteHead = 4;
      remoteChangeId = "change-policy-4";
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: false,
          changedAt: 4,
          lastExcludedAt: 2,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "applied", through: 4, caughtUp: true });
      expect(
        yield* loadCapturePolicy({
          projectId: localProject,
          threadId: excludedThread,
          environmentId,
        }),
      ).toMatchObject({ _tag: "capture", origin: { policyRevision: 4 } });

      yield* store.commitCapture({
        throughSequence: 12,
        gaps: [],
        units: [
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "c-legacy-rev-3",
              origin: { ...baseOrigin, threadId: excludedThread, policyRevision: 3 },
            }),
          },
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "d-reenabled-rev-4",
              origin: { ...baseOrigin, threadId: excludedThread, policyRevision: 4 },
            }),
          },
        ],
      });
      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      expect(publishedUnits).toEqual(["b-allowed-thread", "d-reenabled-rev-4"]);
      expect(stagedUnits).not.toContain("c-legacy-rev-3");

      // Rollback detection (epoch 1 -> epoch 2): first sync holds recovery-hold without fetching snapshot.
      const epoch2Policies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: false,
          changedAt: 4,
          lastExcludedAt: 2,
        },
      ];
      remoteEpoch = 2;
      remoteHead = 4;
      remoteChangeId = "epoch2-change-4";
      remotePolicies = epoch2Policies;
      expect(yield* Workers.syncOnce).toEqual({ kind: "held", reason: "recovery-hold" });
      expect(snapshotCalls).toBe(0);
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);

      // Failed recovery snapshot preserves recovery-hold instead of leaving partition active.
      failSnapshot = true;
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-unreachable" });
      expect(snapshotCalls).toBe(1);
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);

      // Successful recovery snapshot atomically exits recovery-hold and replaces cache with epoch 2.
      failSnapshot = false;
      expect(yield* Workers.syncOnce).toEqual({ kind: "snapshot-page", refs: 2, done: true });
      const recovered = yield* store.cacheSnapshot({
        accountId: unit.accountId,
        sharedProjectId: null,
      });
      expect(recovered?.partition).toEqual({
        kind: "active",
        accountId: "account-one",
        bindingId: "binding-one",
        epoch: 2,
        cursor: 4,
        lastChangeId: "epoch2-change-4",
        mode: "current",
      });
      expect(recovered?.controlsChangedAt).toBe(4);
      expect(recovered?.threadCapturePolicies).toEqual(epoch2Policies);

      // Evicted re-enable fence on a normal forward sync: relay returns terminal rejection on stageChunk -> item settles rejected while unrelated upload publishes in same batch.
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        through: { epoch: epoch(2), revision: revision(4), changeId: changeId("epoch2-change-4") },
        mode: "current",
        replaceSnapshot: true,
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(4),
            entity: hydrated({
              _tag: "controls",
              controls: {
                capturePaused: false,
                captureChangedAt: 1,
                routine: {
                  enabled: false,
                  schedule: { localTime: "02:00", timeZone: "UTC" },
                  profile: null,
                  changedAt: 1,
                },
                exposures: [],
                providerRoots: [],
              },
              threadCapturePolicies: [],
            }),
          },
          {
            key: entityKey({ _tag: "link", environmentId, localProjectId: localProject }),
            changedAt: revision(4),
            entity: hydrated({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: localProject,
                sharedProjectId: "project-one",
                generation: 1,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 4,
              },
            }),
          },
        ],
      });
      yield* store.commitCapture({
        throughSequence: 13,
        gaps: [],
        units: [
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "e-evicted-fence-stale",
              origin: {
                ...baseOrigin,
                threadId: ThreadId.make("thread-evicted-remotely"),
                policyRevision: 1,
              },
            }),
          },
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "f-unrelated-eligible",
              origin: { ...baseOrigin, threadId: allowedThread, policyRevision: 4 },
            }),
          },
        ],
      });
      failStagePolicyFor = "e-evicted-fence-stale";
      failStagePolicyRejection = "capture-disabled-after-capture";
      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      expect(stagedUnits).toContain("e-evicted-fence-stale");
      expect(publishedUnits).toEqual([
        "b-allowed-thread",
        "d-reenabled-rev-4",
        "f-unrelated-eligible",
      ]);
      expect(
        (yield* store.retainedHistory({ accountId: unit.accountId })).sources.find(
          (source) => source.sourceUnitId === "e-evicted-fence-stale",
        ),
      ).toBeUndefined();
      failStagePolicyFor = null;
      failStagePolicyRejection = undefined;

      // Active exclusion synced at epoch 2 rev 5; pre-fence relay downgrade (omitting threadCapturePolicies) enters recovery-hold instead of clearing fences.
      remoteHead = 5;
      remoteChangeId = "epoch2-change-5";
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: true,
          changedAt: 5,
          lastExcludedAt: 5,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "applied", through: 5, caughtUp: true });
      remoteHead = 6;
      remoteChangeId = "epoch2-change-6";
      remotePolicies = undefined;
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-failed", failure: "recovery-hold" });
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);

      // Pre-policy backup restore (epoch 2 -> epoch 3 with empty threadCapturePolicies dropping an active exclusion) stays in recovery-hold until fences return.
      remoteEpoch = 3;
      remoteHead = 2;
      remoteChangeId = "epoch3-change-2";
      remotePolicies = [];
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-failed", failure: "recovery-hold" });
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);
      // Restoring an older re-enabled row for a locally excluded thread also stays in recovery-hold instead of reopening uploads.
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: false,
          changedAt: 2,
          lastExcludedAt: 1,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-failed", failure: "recovery-hold" });
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);
      // Restoring an older still-excluded row (rev 2 < known rev 5) also stays in recovery-hold so later re-enables cannot undercut the stronger local fence.
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: true,
          changedAt: 2,
          lastExcludedAt: 2,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-failed", failure: "recovery-hold" });
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);
      // Once the restored relay preserves the monotonic exclusion lineage (>= rev 5), snapshot recovery releases recovery-hold safely.
      remoteHead = 5;
      remoteChangeId = "epoch3-change-5";
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: true,
          changedAt: 5,
          lastExcludedAt: 5,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "snapshot-page", refs: 2, done: true });
      const recoveredWithFence = yield* store.cacheSnapshot({
        accountId: unit.accountId,
        sharedProjectId: null,
      });
      expect(recoveredWithFence?.partition.kind).toBe("active");
      expect(recoveredWithFence?.threadCapturePolicies).toEqual(remotePolicies);

      // Re-enable fence at rev 6 with a pre-existing stale queued capture (policyRevision 4), unread stale header, and in-flight already-read header followed by recovery on epoch 4.
      remoteHead = 6;
      remoteChangeId = "epoch3-change-6";
      remotePolicies = [
        {
          environmentId,
          threadId: excludedThread,
          excluded: false,
          changedAt: 6,
          lastExcludedAt: 5,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "applied", through: 6, caughtUp: true });
      yield* store.commitCapture({
        throughSequence: 14,
        gaps: [],
        units: [
          {
            ...unit,
            manifest: manifest({
              ...unit.manifest,
              sourceUnitId: "h-valid-after-reenable",
              origin: { ...baseOrigin, threadId: excludedThread, policyRevision: 6 },
            }),
          },
        ],
      });
      // Seed a pre-existing unsettled outbox capture (as if queued before rev 5) and an unread pre-fence capture header (sequence 15 > cursor 14).
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO shared_context_outbox (account_id, item_id, manifest_json, masked_text)
        VALUES (${unit.accountId}, 'g-stale-before-recovery', ${JSON.stringify(
          manifest({
            ...unit.manifest,
            sourceUnitId: "g-stale-before-recovery",
            origin: { ...baseOrigin, threadId: excludedThread, policyRevision: 4 },
          }),
        )}, ${unit.body.text})`;
      yield* sql`INSERT INTO shared_context_capture_headers (sequence, account_id, header_json)
        VALUES (15, ${unit.accountId}, ${JSON.stringify({
          sequence: 15,
          projectId: localProject,
          threadId: excludedThread,
          sourceClass: "owner-input",
          stamp: {
            _tag: "capture",
            accountId: unit.accountId,
            sharedProjectId: "project-one",
            origin: { ...baseOrigin, threadId: excludedThread, policyRevision: 4 },
          },
        })})`;
      const inflightHeader = yield* readCaptureHeader(15);
      expect(inflightHeader).not.toBeNull();
      remoteEpoch = 4;
      remoteHead = 1;
      remoteChangeId = "epoch4-change-1";
      remotePolicies = [];
      expect(yield* Workers.syncOnce).toEqual({ kind: "held", reason: "recovery-hold" });
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-failed", failure: "recovery-hold" });
      // Another thread's policy in the restored snapshot does NOT excuse dropping excludedThread's re-enable fence.
      remotePolicies = [
        {
          environmentId,
          threadId: ThreadId.make("unrelated-restored-thread"),
          excluded: false,
          changedAt: 2,
          lastExcludedAt: 1,
        },
      ];
      expect(yield* Workers.syncOnce).toEqual({ kind: "relay-failed", failure: "recovery-hold" });
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "recovery-hold" },
      ]);
      // A full hydration window (200 newer re-enables) allows recovery and atomically settles stale queued captures and unread headers so subsequent ordinary syncs can never reopen them.
      remoteHead = 210;
      remoteChangeId = "epoch4-change-210";
      remotePolicies = Array.from({ length: 200 }, (_, index) => ({
        environmentId,
        threadId: ThreadId.make(`newer-reenabled-${index}`),
        excluded: false,
        changedAt: 10 + index,
        lastExcludedAt: 5 + index,
      }));
      expect(yield* Workers.syncOnce).toEqual({ kind: "snapshot-page", refs: 2, done: true });
      expect(yield* readCaptureHeader(15)).toBeNull();
      // Subsequent ordinary controls sync clears cached re-enables, and a late in-flight capture holding the pre-recovery header still settles rejected in commitCapture while valid h-valid-after-reenable publishes.
      remoteHead = 211;
      remoteChangeId = "epoch4-change-211";
      remotePolicies = [];
      expect(yield* Workers.syncOnce).toEqual({ kind: "applied", through: 211, caughtUp: true });
      if (inflightHeader === null) throw new Error("Expected in-flight header fixture");
      yield* capture({
        projectId: localProject,
        threadId: excludedThread,
        driver: ProviderDriverKind.make("codex"),
        sourceKey: "inflight-pre-recovery",
        sourceClass: "owner-input",
        text: "Late in-flight capture from pre-recovery header",
        ordinal: 15,
        header: inflightHeader,
        throughSequence: 15,
      });
      expect(yield* Workers.uploadOnce).toEqual({ kind: "published", items: 1 });
      expect(stagedUnits).not.toContain("g-stale-before-recovery");
      expect(publishedUnits).not.toContain("g-stale-before-recovery");
      expect(publishedUnits).toEqual([
        "b-allowed-thread",
        "d-reenabled-rev-4",
        "f-unrelated-eligible",
        "h-valid-after-reenable",
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "recovers transient null Day dream bodies via single-ref hydrate, labels only proven tombstones cancelled/deleted, preserves 64 KiB and multi-fragment skip rules, and checks old/new outcome decoders [control:sco-s3-daydream-missing-body]",
  () =>
    Effect.gen(function* () {
      const digests = yield* Digest.Digest;
      const digestOf = (text: string) =>
        digests
          .digest(Digest.sha256, new TextEncoder().encode(text))
          .pipe(Effect.map((hash) => Hex.encode(hash)));
      const stamp = yield* decodeConnectionStamp("d".repeat(64));
      const account = accountId("account-missing-body");
      const binding = bindingId("binding-missing-body");
      const envId = EnvironmentId.make("env-missing-body");
      const makeSource = Effect.fn("test.makeDayDreamSource")(function* (input: {
        readonly id: string;
        readonly text: string;
        readonly fragment?: {
          readonly group: string;
          readonly index: number;
          readonly count: number;
        };
      }) {
        const bytes = new TextEncoder().encode(input.text);
        const digest = yield* digestOf(input.text);
        return manifest({
          sourceUnitId: input.id,
          sharedProjectId: "project-one",
          streamKey: `stream:${input.id}`,
          range: { first: 0, last: 0 },
          origin: {
            _tag: "capture",
            environmentId: envId,
            bindingId: binding,
            localProjectId: "local-project",
            threadId: "thread-one",
            linkGeneration: 1,
            policyRevision: 1,
          },
          sourceClass: "owner-input",
          gaps: [],
          masking: [],
          byteLength: bytes.byteLength,
          contentDigest: digest,
          chunks: [{ index: 0, digest, byteLength: bytes.byteLength }],
          ...(input.fragment === undefined ? {} : { fragment: input.fragment }),
        });
      });

      const recoveredText = "Recovered transient null body";
      const exactLimitText = "e".repeat(DAY_DREAM_BOUNDS.maxInputBytes);
      const overLimitText = "o".repeat(DAY_DREAM_BOUNDS.maxInputBytes + 1);
      const extraText = "x".repeat(100);
      const fragGroup = yield* digestOf("frag-group-key");

      const mTransient = yield* makeSource({ id: "src-transient-null", text: recoveredText });
      const mStillNull = yield* makeSource({ id: "src-still-null", text: "never returned" });
      const mOverLimit = yield* makeSource({ id: "src-over-65537", text: overLimitText });
      const mFrag0 = yield* makeSource({
        id: "src-frag-0",
        text: "fragment zero",
        fragment: { group: fragGroup, index: 0, count: 2 },
      });
      const mFrag1 = yield* makeSource({
        id: "src-frag-1",
        text: "fragment one",
        fragment: { group: fragGroup, index: 1, count: 2 },
      });
      const mExactLimit = yield* makeSource({ id: "src-exact-65536", text: exactLimitText });
      const mExtra = yield* makeSource({ id: "src-extra-100", text: extraText });

      const hydrateCalls: ReadonlyArray<string>[] = [];
      const runnerInputsByRun: ReadonlyArray<string>[] = [];
      const publishedBatches: ReadonlyArray<InputOutcome>[] = [];
      let claimIndex = 0;

      const relayImpl: Client.SharedContextRelayClient["Service"] = {
        connection: Effect.succeed(stamp),
        binding: () =>
          decodeBindingView({
            accountId: account,
            environmentId: envId,
            bindingId: binding,
            enabled: true,
            epoch: 1,
            head: 5,
            headChangeId: "change-5",
          }).pipe(Effect.orDie),
        stageChunk: () => Effect.die("Unused stageChunk"),
        pull: () => Effect.die("Unused pull"),
        snapshot: () => Effect.die("Unused snapshot"),
        claim: () => {
          claimIndex += 1;
          if (claimIndex === 1) {
            return Effect.succeed(
              decodeClaimResult({
                _tag: "claimed",
                run: {
                  runId: "run-missing-1",
                  purpose: "day-dream",
                  dueKey: "UTC:2026-01-01",
                  state: {
                    _tag: "claimed",
                    environmentId: envId,
                    claimEpoch: 1,
                    leaseExpiresAt: "2026-01-01T01:00:00Z",
                  },
                  inputCount: 6,
                  joinedRequests: 1,
                },
                claimEpoch: 1,
                leaseExpiresAt: "2026-01-01T01:00:00Z",
                relayNow: "2026-01-01T00:00:00Z",
                inputs: [
                  { sourceUnitId: "src-transient-null" },
                  { sourceUnitId: "src-tombstone" },
                  { sourceUnitId: "src-still-null" },
                  { sourceUnitId: "src-over-65537" },
                  { sourceUnitId: "src-frag-0" },
                  { sourceUnitId: "src-frag-1" },
                ],
                contextRecords: [],
              }),
            );
          }
          return Effect.succeed(
            decodeClaimResult({
              _tag: "claimed",
              run: {
                runId: "run-budget-2",
                purpose: "day-dream",
                dueKey: "UTC:2026-01-01",
                state: {
                  _tag: "claimed",
                  environmentId: envId,
                  claimEpoch: 1,
                  leaseExpiresAt: "2026-01-01T01:00:00Z",
                },
                inputCount: 2,
                joinedRequests: 1,
              },
              claimEpoch: 1,
              leaseExpiresAt: "2026-01-01T01:00:00Z",
              relayNow: "2026-01-01T00:00:00Z",
              inputs: [{ sourceUnitId: "src-exact-65536" }, { sourceUnitId: "src-extra-100" }],
              contextRecords: [],
            }),
          );
        },
        hydrate: (request) => {
          const ids: string[] = request.refs.map((r) =>
            r._tag === "source" ? String(r.sourceUnitId) : r._tag,
          );
          hydrateCalls.push(ids);
          if (ids.length > 1 && ids.includes("src-transient-null")) {
            return Effect.succeed(
              hydrateResult({
                revision: 5,
                epoch: 1,
                changeId: "change-5",
                entities: [
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mTransient, maskedText: null },
                  },
                  {
                    changedAt: 3,
                    entity: {
                      _tag: "tombstone",
                      ref: { _tag: "source", sourceUnitId: "src-tombstone" },
                      changedAt: 3,
                    },
                  },
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mStillNull, maskedText: null },
                  },
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mOverLimit, maskedText: null },
                  },
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mFrag0, maskedText: null },
                  },
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mFrag1, maskedText: null },
                  },
                ],
              }),
            );
          }
          if (ids.length === 1 && ids[0] === "src-transient-null") {
            return Effect.succeed(
              hydrateResult({
                revision: 5,
                epoch: 1,
                changeId: "change-5",
                entities: [
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mTransient, maskedText: recoveredText },
                  },
                ],
              }),
            );
          }
          if (ids.length === 1 && ids[0] === "src-still-null") {
            return Effect.succeed(
              hydrateResult({
                revision: 5,
                epoch: 1,
                changeId: "change-5",
                entities: [
                  {
                    changedAt: 2,
                    entity: { _tag: "source", manifest: mStillNull, maskedText: null },
                  },
                ],
              }),
            );
          }
          if (request.sourceBodies === "none") {
            const runRef = request.refs.find((r) => r._tag === "run");
            return Effect.succeed(
              hydrateResult({
                revision: 5,
                epoch: 1,
                changeId: "change-5",
                entities: routineAuthorityEntities(envId, {
                  runId: runRef?._tag === "run" ? String(runRef.runId) : "run-missing-1",
                  dueKey: "UTC:2026-01-01",
                  leaseExpiresAt: "2026-01-01T01:00:00Z",
                }),
              }),
            );
          }
          return Effect.succeed(
            hydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "change-5",
              entities: [
                {
                  changedAt: 2,
                  entity: { _tag: "source", manifest: mExactLimit, maskedText: exactLimitText },
                },
                {
                  changedAt: 2,
                  entity: { _tag: "source", manifest: mExtra, maskedText: extraText },
                },
              ],
            }),
          );
        },
        renewClaim: () =>
          Effect.succeed(
            decodeRenewResult({
              _tag: "renewed",
              leaseExpiresAt: "2026-01-01T01:00:00Z",
              relayNow: "2026-01-01T00:00:00Z",
            }),
          ),
        publish: (envelope) => {
          if (envelope.batch._tag === "run-result") {
            publishedBatches.push(envelope.batch.outcomes);
          }
          return Effect.succeed(
            decodePublicationReceipt({
              accountRevision: 6,
              replayed: false,
              items: [
                {
                  index: 0,
                  result: {
                    _tag: "published",
                    ref: {
                      _tag: "run",
                      runId:
                        envelope.batch._tag === "run-result"
                          ? envelope.batch.runId
                          : "run-missing-1",
                    },
                  },
                },
              ],
            }),
          );
        },
      };

      const runnerImpl = DistillRunner.DistillRunner.of({
        status: modelReady,
        distill: ({ inputs }) => {
          runnerInputsByRun.push(inputs.map((item) => item.manifest.sourceUnitId));
          let load = EMPTY_BATCH_LOAD;
          const outcomes: InputOutcome[] = inputs.map((item) => {
            const captureLoad = { inputs: 1, textBytes: item.manifest.byteLength };
            if (!fitsBatch(load, captureLoad)) {
              return {
                input: { sourceUnitId: item.manifest.sourceUnitId },
                outcome: "ineligible",
                reason: "budget",
              };
            }
            load = {
              inputs: load.inputs + 1,
              textBytes: load.textBytes + captureLoad.textBytes,
            };
            return {
              input: { sourceUnitId: item.manifest.sourceUnitId },
              outcome: "processed",
            };
          });
          return Effect.succeed({ candidates: [], outcomes, failure: null });
        },
      });

      const layer = Layer.mergeAll(
        Store.layer,
        RoutineStore.layer,
        Workers.layerReconciliation,
        Workers.layerClaimGates,
        Layer.succeed(Client.SharedContextRelayClient, relayImpl),
        Layer.succeed(DistillRunner.DistillRunner, runnerImpl),
        Layer.succeed(
          ServerEnvironment.ServerEnvironmentIdentity,
          ServerEnvironment.ServerEnvironmentIdentity.of({
            getEnvironmentId: Effect.succeed(envId),
          }),
        ),
      ).pipe(
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const store = yield* Store.SharedContextStore;
        yield* store.writePartitions([
          {
            kind: "active",
            accountId: account,
            bindingId: binding,
            epoch: null,
            cursor: null,
            lastChangeId: null,
            mode: "snapshot-needed",
          },
        ]);
        yield* store.applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(5), changeId: changeId("change-5") },
          mode: "current",
          replaceSnapshot: true,
          entities: [
            {
              key: entityKey({ _tag: "controls" }),
              changedAt: revision(1),
              entity: hydrated({
                _tag: "controls",
                controls: {
                  capturePaused: false,
                  captureChangedAt: 1,
                  routine: {
                    enabled: true,
                    schedule: { localTime: "02:00", timeZone: "UTC" },
                    profile: null,
                    changedAt: 1,
                  },
                  exposures: [],
                  providerRoots: [],
                },
              }),
            },
            {
              key: entityKey({
                _tag: "link",
                environmentId: envId,
                localProjectId: localProjectId("local-project"),
              }),
              changedAt: revision(1),
              entity: hydrated({
                _tag: "link",
                link: {
                  environmentId: envId,
                  localProjectId: "local-project",
                  sharedProjectId: "project-one",
                  generation: 1,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 1,
                },
              }),
            },
          ],
        });

        // Batch 1: transient null recovered by single-ref, tombstone cancelled/deleted, still-null failed/unavailable, 65,537 bytes & 2-fragment group skipped too-large without single-ref fetches.
        expect(yield* Workers.routineOnce).toEqual({ kind: "published", runId: "run-missing-1" });
        expect(hydrateCalls).toEqual([
          [
            "src-transient-null",
            "src-tombstone",
            "src-still-null",
            "src-over-65537",
            "src-frag-0",
            "src-frag-1",
          ],
          ["src-transient-null"],
          ["src-still-null"],
          ["controls", "run", "link"],
        ]);
        expect(runnerInputsByRun[0]).toEqual(["src-transient-null"]);
        expect(publishedBatches[0]).toEqual([
          { input: { sourceUnitId: "src-transient-null" }, outcome: "processed" },
          { input: { sourceUnitId: "src-tombstone" }, outcome: "cancelled", reason: "deleted" },
          { input: { sourceUnitId: "src-still-null" }, outcome: "failed", reason: "unavailable" },
          {
            input: { sourceUnitId: "src-over-65537" },
            outcome: "ineligible",
            reason: "budget",
            detail: "too-large",
          },
          {
            input: { sourceUnitId: "src-frag-0" },
            outcome: "ineligible",
            reason: "budget",
            detail: "too-large",
          },
          {
            input: { sourceUnitId: "src-frag-1" },
            outcome: "ineligible",
            reason: "budget",
            detail: "too-large",
          },
        ]);

        // Batch 2: exact 65,536-byte input succeeds while overflow 100-byte input hits shared batch budget (without detail: "too-large").
        expect(yield* Workers.routineOnce).toEqual({ kind: "published", runId: "run-budget-2" });
        expect(runnerInputsByRun[1]).toEqual(["src-exact-65536", "src-extra-100"]);
        expect(publishedBatches[1]).toEqual([
          { input: { sourceUnitId: "src-exact-65536" }, outcome: "processed" },
          { input: { sourceUnitId: "src-extra-100" }, outcome: "ineligible", reason: "budget" },
        ]);

        // Check both new and legacy (pre-detail) InputOutcome decoders across every published outcome.
        for (const batch of publishedBatches) {
          for (const outcome of batch) {
            expect(decodeInputOutcome(outcome)).toEqual(outcome);
            const legacy = decodeLegacyInputOutcome(outcome);
            expect(legacy.input).toEqual(outcome.input);
            expect(legacy.outcome).toBe(outcome.outcome);
            expect(legacy.reason).toBe(outcome.reason);
          }
        }
        expect(
          isInputOutcome({
            input: { sourceUnitId: SourceUnitId.make("src-bad") },
            outcome: "failed",
            reason: "unavailable",
            detail: "too-large",
          }),
        ).toBe(false);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "re-verifies active links and suppressions before Day dream generation when a link revokes during hydration [control:sco-s3-daydream-context-scope-worker]",
  () =>
    Effect.gen(function* () {
      const digests = yield* Digest.Digest;
      const digestOf = (text: string) =>
        digests
          .digest(Digest.sha256, new TextEncoder().encode(text))
          .pipe(Effect.map((hash) => Hex.encode(hash)));
      const stamp = yield* decodeConnectionStamp("e".repeat(64));
      const account = accountId("account-scope-worker");
      const binding = bindingId("binding-scope-worker");
      const envId = EnvironmentId.make("env-scope-worker");
      const makeUnit = Effect.fn("test.makeScopedUnit")(function* (
        id: string,
        sharedProjectId: string,
        localProject: string,
        workScopeId: string,
        text: string,
      ) {
        const bytes = new TextEncoder().encode(text);
        const digest = yield* digestOf(text);
        return manifest({
          sourceUnitId: id,
          sharedProjectId,
          streamKey: `stream:${id}`,
          range: { first: 0, last: 0 },
          workScopeId,
          origin: {
            _tag: "capture",
            environmentId: envId,
            bindingId: binding,
            localProjectId: localProject,
            threadId: "thread-scope",
            linkGeneration: 1,
            policyRevision: 1,
          },
          sourceClass: "owner-input",
          gaps: [],
          masking: [],
          byteLength: bytes.byteLength,
          contentDigest: digest,
          chunks: [{ index: 0, digest, byteLength: bytes.byteLength }],
        });
      });

      const mA = yield* makeUnit("src-proj-a", "project-a", "local-a", "topic-a", "Use pnpm.");
      const mB = yield* makeUnit("src-proj-b", "project-b", "local-b", "topic-b", "Use uv.");
      const hydrateStarted = yield* Deferred.make<void>();
      const releaseHydrate = yield* Deferred.make<void>();
      let seenDistillInputs: ReadonlyArray<string> = [];
      let seenDistillContextIds: ReadonlyArray<string> = [];
      let publishedOutcomes: ReadonlyArray<InputOutcome> = [];
      let distillCalls = 0;
      let relayLinkBState: "active" | "unlinked" = "active";
      let claimSequence = 0;
      let holdHydrate = true;

      const relayImpl: Client.SharedContextRelayClient["Service"] = {
        connection: Effect.succeed(stamp),
        binding: () =>
          decodeBindingView({
            accountId: account,
            environmentId: envId,
            bindingId: binding,
            enabled: true,
            epoch: 1,
            head: 5,
            headChangeId: "change-5",
          }).pipe(Effect.orDie),
        stageChunk: () => Effect.die("Unused stageChunk"),
        pull: () => Effect.die("Unused pull"),
        snapshot: () => Effect.die("Unused snapshot"),
        claim: () => {
          claimSequence += 1;
          const runId = `run-scope-${claimSequence}`;
          return Effect.succeed(
            decodeClaimResult({
              _tag: "claimed",
              run: {
                runId,
                purpose: "day-dream",
                dueKey: "UTC:2026-01-01",
                state: {
                  _tag: "claimed",
                  environmentId: envId,
                  claimEpoch: 1,
                  leaseExpiresAt: "2026-01-01T01:00:00Z",
                },
                inputCount: 2,
                joinedRequests: 1,
              },
              claimEpoch: 1,
              leaseExpiresAt: "2026-01-01T01:00:00Z",
              relayNow: "2026-01-01T00:00:00Z",
              inputs: [{ sourceUnitId: "src-proj-a" }, { sourceUnitId: "src-proj-b" }],
              contextRecords: [
                {
                  recordId: "snap-topic-a",
                  revision: 1,
                  changedAt: 4,
                  author: { _tag: "routine", runId: "run-prev", claimEpoch: 1 },
                  body: {
                    _tag: "working-snapshot",
                    workScope: {
                      workScopeId: "topic-a",
                      sharedProjectId: "project-a",
                      environmentId: envId,
                      threadId: "thread-scope",
                      branch: "feat/a",
                      label: "Topic A",
                    },
                    summary: "Topic A snapshot",
                    covers: [],
                    gaps: [],
                    acceptedPlan: null,
                  },
                },
                {
                  recordId: "snap-topic-b",
                  revision: 1,
                  changedAt: 4,
                  author: { _tag: "routine", runId: "run-prev", claimEpoch: 1 },
                  body: {
                    _tag: "working-snapshot",
                    workScope: {
                      workScopeId: "topic-b",
                      sharedProjectId: "project-b",
                      environmentId: envId,
                      threadId: "thread-scope",
                      branch: "feat/b",
                      label: "Topic B",
                    },
                    summary: "Topic B snapshot",
                    covers: [],
                    gaps: [],
                    acceptedPlan: null,
                  },
                },
                {
                  recordId: "snap-foreign",
                  revision: 1,
                  changedAt: 5,
                  author: { _tag: "routine", runId: "run-prev", claimEpoch: 1 },
                  body: {
                    _tag: "working-snapshot",
                    workScope: {
                      workScopeId: "topic-foreign",
                      sharedProjectId: "project-foreign",
                      environmentId: envId,
                      threadId: "thread-f",
                      branch: "feat/f",
                      label: "Foreign",
                    },
                    summary: "Foreign snapshot",
                    covers: [],
                    gaps: [],
                    acceptedPlan: null,
                  },
                },
                {
                  recordId: "mem-suppressed-a",
                  revision: 1,
                  changedAt: 4,
                  author: { _tag: "user", accountId: account },
                  body: {
                    _tag: "memory",
                    scope: { _tag: "project", sharedProjectId: "project-a" },
                    claim: "Suppressed memory",
                    basis: "owner-input",
                    evidence: [],
                  },
                },
              ],
            }),
          );
        },
        hydrate: (request) =>
          Effect.gen(function* () {
            if (request.sourceBodies === "none") {
              const runRef = request.refs.find((r) => r._tag === "run");
              return hydrateResult({
                revision: 6,
                epoch: 1,
                changeId: "change-6",
                entities: routineAuthorityEntities(
                  envId,
                  {
                    runId: runRef?._tag === "run" ? String(runRef.runId) : "run-scope-1",
                    dueKey: "UTC:2026-01-01",
                    leaseExpiresAt: "2026-01-01T01:00:00Z",
                    inputCount: 2,
                  },
                  [
                    { localProjectId: "local-a", sharedProjectId: "project-a", state: "active" },
                    {
                      localProjectId: "local-b",
                      sharedProjectId: "project-b",
                      state: relayLinkBState,
                    },
                  ],
                ),
              });
            }
            if (holdHydrate) {
              yield* Deferred.succeed(hydrateStarted, undefined);
              yield* Deferred.await(releaseHydrate);
            }
            return hydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "change-5",
              entities: [
                { changedAt: 2, entity: { _tag: "source", manifest: mA, maskedText: "Use pnpm." } },
                { changedAt: 2, entity: { _tag: "source", manifest: mB, maskedText: "Use uv." } },
              ],
            });
          }),
        renewClaim: () =>
          Effect.succeed(
            decodeRenewResult({
              _tag: "renewed",
              leaseExpiresAt: "2026-01-01T01:00:00Z",
              relayNow: "2026-01-01T00:00:00Z",
            }),
          ),
        publish: (envelope) => {
          if (envelope.batch._tag === "run-result") publishedOutcomes = envelope.batch.outcomes;
          return Effect.succeed(
            decodePublicationReceipt({
              accountRevision: 7,
              replayed: false,
              items: [
                {
                  index: 0,
                  result: {
                    _tag: "published",
                    ref: {
                      _tag: "run",
                      runId:
                        envelope.batch._tag === "run-result" ? envelope.batch.runId : "run-scope-1",
                    },
                  },
                },
              ],
            }),
          );
        },
      };

      const runnerImpl = DistillRunner.DistillRunner.of({
        status: modelReady,
        distill: ({ inputs, contextRecords = [] }) => {
          distillCalls += 1;
          seenDistillInputs = inputs.map((item) => item.manifest.sourceUnitId);
          seenDistillContextIds = contextRecords.map((record) => record.recordId);
          return Effect.succeed({
            candidates: [],
            outcomes: inputs.map((item) => ({
              input: { sourceUnitId: item.manifest.sourceUnitId },
              outcome: "processed" as const,
            })),
            failure: null,
          });
        },
      });

      const layer = Layer.mergeAll(
        Store.layer,
        RoutineStore.layer,
        Workers.layerReconciliation,
        Workers.layerClaimGates,
        Layer.succeed(Client.SharedContextRelayClient, relayImpl),
        Layer.succeed(DistillRunner.DistillRunner, runnerImpl),
        Layer.succeed(
          ServerEnvironment.ServerEnvironmentIdentity,
          ServerEnvironment.ServerEnvironmentIdentity.of({
            getEnvironmentId: Effect.succeed(envId),
          }),
        ),
      ).pipe(
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const store = yield* Store.SharedContextStore;
        yield* store.writePartitions([
          {
            kind: "active",
            accountId: account,
            bindingId: binding,
            epoch: null,
            cursor: null,
            lastChangeId: null,
            mode: "snapshot-needed",
          },
        ]);
        yield* store.applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(5), changeId: changeId("change-5") },
          mode: "current",
          replaceSnapshot: true,
          entities: [
            {
              key: entityKey({ _tag: "controls" }),
              changedAt: revision(1),
              entity: hydrated({
                _tag: "controls",
                controls: {
                  capturePaused: false,
                  captureChangedAt: 1,
                  routine: {
                    enabled: true,
                    schedule: { localTime: "02:00", timeZone: "UTC" },
                    profile: null,
                    changedAt: 1,
                  },
                  exposures: [],
                  providerRoots: [],
                },
              }),
            },
            {
              key: entityKey({
                _tag: "link",
                environmentId: envId,
                localProjectId: localProjectId("local-a"),
              }),
              changedAt: revision(1),
              entity: hydrated({
                _tag: "link",
                link: {
                  environmentId: envId,
                  localProjectId: "local-a",
                  sharedProjectId: "project-a",
                  generation: 1,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 1,
                },
              }),
            },
            {
              key: entityKey({
                _tag: "link",
                environmentId: envId,
                localProjectId: localProjectId("local-b"),
              }),
              changedAt: revision(1),
              entity: hydrated({
                _tag: "link",
                link: {
                  environmentId: envId,
                  localProjectId: "local-b",
                  sharedProjectId: "project-b",
                  generation: 1,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 1,
                },
              }),
            },
          ],
        });

        const fiber = yield* Effect.forkChild(Workers.routineOnce);
        yield* Deferred.await(hydrateStarted);
        // Revoke project-b link and suppress mem-suppressed-a while hydration is in flight.
        yield* store.applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(6), changeId: changeId("change-6") },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({
                _tag: "link",
                environmentId: envId,
                localProjectId: localProjectId("local-b"),
              }),
              changedAt: revision(6),
              entity: hydrated({
                _tag: "link",
                link: {
                  environmentId: envId,
                  localProjectId: "local-b",
                  sharedProjectId: "project-b",
                  generation: 1,
                  state: "unlinked",
                  captureEnabled: false,
                  captureChangedAt: 6,
                },
              }),
            },
            {
              key: entityKey({ _tag: "suppression", suppressionId: "sup-a" as never }),
              changedAt: revision(6),
              entity: hydrated({
                _tag: "suppression",
                suppression: {
                  suppressionId: "sup-a",
                  record: { recordId: "mem-suppressed-a", revision: 1 },
                  units: [],
                  claimFingerprint: "f".repeat(64),
                  state: "active",
                  changedAt: 6,
                },
              }),
            },
          ],
        });
        yield* Deferred.succeed(releaseHydrate, undefined);
        expect(yield* Fiber.join(fiber)).toEqual({ kind: "published", runId: "run-scope-1" });
        expect(seenDistillInputs).toEqual(["src-proj-a"]);
        expect(seenDistillContextIds).toEqual(["snap-topic-a"]);
        expect(publishedOutcomes).toEqual([
          { input: { sourceUnitId: "src-proj-a" }, outcome: "processed" },
          { input: { sourceUnitId: "src-proj-b" }, outcome: "cancelled", reason: "link-revoked" },
        ]);

        // Case 2: Relay unlinks project-b without a local syncOnce; pre-generation authority check blocks project-b.
        yield* store.applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(7), changeId: changeId("change-7") },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({
                _tag: "link",
                environmentId: envId,
                localProjectId: localProjectId("local-b"),
              }),
              changedAt: revision(7),
              entity: hydrated({
                _tag: "link",
                link: {
                  environmentId: envId,
                  localProjectId: "local-b",
                  sharedProjectId: "project-b",
                  generation: 2,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 7,
                },
              }),
            },
          ],
        });
        holdHydrate = false;
        relayLinkBState = "unlinked";
        seenDistillInputs = [];
        seenDistillContextIds = [];
        publishedOutcomes = [];
        expect(yield* Workers.routineOnce).toEqual({ kind: "published", runId: "run-scope-2" });
        expect(seenDistillInputs).toEqual(["src-proj-a"]);
        expect(seenDistillContextIds).toEqual(["snap-topic-a"]);
        expect(publishedOutcomes).toEqual([
          { input: { sourceUnitId: "src-proj-a" }, outcome: "processed" },
          { input: { sourceUnitId: "src-proj-b" }, outcome: "cancelled", reason: "link-revoked" },
        ]);

        // Case 3: Missing local cache during hydration holds generation instead of running unrestricted.
        const hydrate3Started = yield* Deferred.make<void>();
        const release3Hydrate = yield* Deferred.make<void>();
        const callsBeforeMissingCache = distillCalls;
        const missingCacheRelay: Client.SharedContextRelayClient["Service"] = {
          ...relayImpl,
          hydrate: (request) =>
            Effect.gen(function* () {
              if (request.sourceBodies === "bounded") {
                yield* Deferred.succeed(hydrate3Started, undefined);
                yield* Deferred.await(release3Hydrate);
                return hydrateResult({
                  revision: 5,
                  epoch: 1,
                  changeId: "change-5",
                  entities: [
                    {
                      changedAt: 2,
                      entity: { _tag: "source", manifest: mA, maskedText: "Use pnpm." },
                    },
                  ],
                });
              }
              return yield* relayImpl.hydrate(request, stamp);
            }),
        };
        const fiber3 = yield* Workers.routineOnce.pipe(
          Effect.provideService(Client.SharedContextRelayClient, missingCacheRelay),
          Effect.forkChild,
        );
        yield* Deferred.await(hydrate3Started);
        yield* store.applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(8), changeId: changeId("change-8") },
          mode: "current",
          replaceSnapshot: true,
          entities: [],
        });
        yield* Deferred.succeed(release3Hydrate, undefined);
        expect(yield* Fiber.join(fiber3)).toEqual({
          kind: "ineligible",
          reason: "authority-unavailable",
        });
        expect(distillCalls).toBe(callsBeforeMissingCache);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
