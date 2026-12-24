import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  ProviderSessionId,
} from "@cocode/contracts/baseSchemas";
import { ThreadGuestShare } from "@cocode/contracts/guestShare";
import {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import {
  AccountId,
  AccountRevision,
  AgentProposalCommand,
  BindingId,
  BindingView,
  ChangeId,
  HydratedEntity,
  HydrateResult,
  SyncEpoch,
  PublicationEnvelope,
  PublicationReceipt,
  ProviderRootId,
  SourceUnitId,
  SourceUnitManifest,
  RecordId,
  RecordRevision,
} from "@cocode/contracts/sharedContext";
import { entityKey } from "./sync.ts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import { maskCredentials, SOURCE_CHUNK_BYTES } from "@cocode/shared/sharedContext/capture";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as McpServer from "effect/ai/McpServer";
import * as McpSchema from "effect/ai/McpSchema";
import * as SourceCapture from "@cocode/provider-core/server/SourceCapture";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { authorizeView, bodyStateOf } from "./brief.ts";
import * as Service from "./SharedContext.ts";
import * as Relay from "./SharedContextRelayClient.ts";
import * as Store from "./SharedContextStore.ts";
import * as Workers from "./SharedContextWorkers.ts";
import * as Scanner from "./imports/ProviderArtifactScanner.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import { RetrievalOutcome } from "../mcp/toolkits/sharedContext/tools.ts";

const accountId = AccountId.make("service-account");
const bindingId = BindingId.make("service-binding");
const environmentId = EnvironmentId.make("service-environment");
const projectId = ProjectId.make("service-project");
const threadId = ThreadId.make("service-thread");
const revision = Schema.decodeSync(AccountRevision);
const recordRevision = Schema.decodeSync(RecordRevision);
const epoch = Schema.decodeSync(SyncEpoch)(1);
const entity = Schema.decodeUnknownSync(HydratedEntity);
const manifest = Schema.decodeUnknownSync(SourceUnitManifest);
const decodeRetrieval = Schema.decodeUnknownEffect(RetrievalOutcome);
const decodeCommand = Schema.decodeSync(AgentProposalCommand);
const decodeReceipt = Schema.decodeSync(PublicationReceipt);
const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "shared-context", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "shared-context", version: "1" },
  },
  getClient: Effect.die("Unused test client"),
});
const decodeEpoch = Schema.decodeSync(SyncEpoch);
const decodeBindingView = Schema.decodeSync(BindingView);
const decodeHydrateResult = Schema.decodeUnknownSync(HydrateResult);
const decodeConnectionStamp = Schema.decodeSync(Relay.RelayConnectionStamp);
const binding = decodeBindingView({
  accountId,
  environmentId,
  bindingId,
  enabled: true,
  epoch,
  head: 2,
  headChangeId: "service-change-2",
});
const stamp = decodeConnectionStamp("a".repeat(64));
const time = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const guestShare = Schema.decodeSync(ThreadGuestShare)({
  id: "guest-share",
  host: "fixture.example.test",
  createdAt: "2026-01-01T00:00:00Z",
  expiresAt: "9999-01-01T00:00:00Z",
  guestName: null,
  messages: [],
});
const localThread = Schema.decodeSync(OrchestrationV2AppThread)({
  id: threadId,
  projectId,
  title: "Service thread",
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "fixture" },
  runtimeMode: "auto",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: "service-provider-thread",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdAt: time,
  updatedAt: time,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});
const providerThread = Schema.decodeSync(OrchestrationV2ProviderThread)({
  id: "service-provider-thread",
  driver: "codex",
  providerInstanceId: "codex",
  providerSessionId: "service-provider-session",
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "active",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: time,
  updatedAt: time,
});
const callerLayer = Layer.effect(
  ProviderSessionManager.ProviderSessionManagerV2,
  Effect.map(ProviderSessionManager.ProviderSessionManagerV2, (base) =>
    ProviderSessionManager.ProviderSessionManagerV2.of({
      ...base,
      acquireMcpCaller: (input) =>
        input.credentialId === "service-mcp-credential" &&
        input.threadId === threadId &&
        input.providerInstanceId === providerThread.providerInstanceId
          ? Effect.succeed({
              providerSessionId: ProviderSessionId.make("service-provider-session"),
              driver: providerThread.driver,
            })
          : Effect.fail(
              new ProviderSessionManager.McpCallerUnavailableError({ threadId: input.threadId }),
            ),
    }),
  ),
).pipe(Layer.provide(Layer.fresh(McpToolkitSupport.makeMcpTestBaseLayer())));
const projection = {
  thread: localThread,
  providerThreads: [providerThread],
  providerSessions: [],
  runs: [],
  attempts: [],
  nodes: [],
  subagents: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: time,
};
const makeRelayLayer = (overrides: Partial<Relay.SharedContextRelayClient["Service"]>) =>
  Layer.effect(
    Relay.SharedContextRelayClient,
    Effect.map(Relay.SharedContextRelayClient, (base) =>
      Relay.SharedContextRelayClient.of({
        ...base,
        ...overrides,
      }),
    ),
  ).pipe(
    Layer.provide(Relay.layer),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-sc-test-" })),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(environmentId),
      }),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const makeProjectionStoreLayer = (
  getThreadProjection: ProjectionStore.ProjectionStoreV2["Service"]["getThreadProjection"],
) =>
  Layer.effect(
    ProjectionStore.ProjectionStoreV2,
    Effect.map(ProjectionStore.ProjectionStoreV2, (base) =>
      ProjectionStore.ProjectionStoreV2.of({
        ...base,
        getThreadProjection,
        findThread: (id) => getThreadProjection(id).pipe(Effect.map(({ thread }) => thread)),
      }),
    ),
  ).pipe(Layer.provide(ProjectionStore.layer));

const serviceLayer = (
  lookup: Effect.Effect<BindingView, Relay.SharedContextRelayCallError>,
  readProjection = Effect.succeed(projection),
  publish?: Relay.SharedContextRelayClient["Service"]["publish"],
) =>
  Service.layer.pipe(
    Layer.provideMerge(callerLayer),
    Layer.provideMerge(
      makeRelayLayer({
        connection: Effect.succeed(stamp),
        binding: () => lookup,
        ...(publish === undefined ? {} : { publish }),
        pull: (request) =>
          Effect.succeed({
            _tag: "changes",
            epoch,
            through: request.cursor?.revision ?? binding.head,
            throughChangeId: request.cursor?.changeId ?? binding.headChangeId,
            head: request.cursor?.revision ?? binding.head,
            headChangeId: request.cursor?.changeId ?? binding.headChangeId,
            entries: [],
          }),
      }),
    ),
    Layer.provideMerge(Store.layer),
    Layer.provide(Scanner.layer),
    Layer.provide(makeProjectionStoreLayer(() => readProjection)),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(environmentId),
      }),
    ),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const initialize = Effect.gen(function* () {
  const store = yield* Store.SharedContextStore;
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
  const entities = [
    entity({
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
    }),
    entity({
      _tag: "link",
      link: {
        environmentId,
        localProjectId: projectId,
        sharedProjectId: "service-shared-project",
        generation: 1,
        state: "active",
        captureEnabled: true,
        captureChangedAt: 1,
      },
    }),
    entity({
      _tag: "record",
      record: {
        recordId: "service-correction",
        revision: 1,
        changedAt: 2,
        author: { _tag: "user", accountId },
        body: {
          _tag: "correction",
          scope: { _tag: "project", sharedProjectId: "service-shared-project" },
          statement: "Use pnpm for this project.",
          supersedes: null,
        },
      },
    }),
  ];
  yield* store.applySyncPage({
    accountId,
    bindingId,
    through: { epoch, revision: revision(2), changeId: ChangeId.make("service-change-2") },
    mode: "current",
    replaceSnapshot: false,
    entities: entities.map((value) => ({
      key:
        value._tag === "record"
          ? entityKey({ _tag: "record", recordId: value.record.recordId })
          : value._tag === "link"
            ? entityKey({ _tag: "link", environmentId, localProjectId: projectId })
            : entityKey({ _tag: "controls" }),
      changedAt: revision(2),
      entity: value,
    })),
  });
  return store;
});
const request: Service.TurnContextRequest = {
  runId: RunId.make("service-run"),
  currentRequestText: "Use pnpm to check the stale record.",
  threadId,
  projectId,
  driver: ProviderDriverKind.make("codex"),
  turnKind: "ordinary",
  audience: { kind: "private-thread", threadId },
  branch: null,
  explicitWorkScope: null,
  envelope: { frame: (body) => `<shared-context>\n${body}\n</shared-context>` },
  maxBytes: 8_000,
};

it.effect(
  "prepares the current brief and records delivery only after provider acceptance [control:sc-brief-service-delivery] [control:sc-refresh-service-receipt]",
  () => {
    let bindingChecks = 0;
    const lookup = Effect.sync(() => {
      bindingChecks += 1;
      return binding;
    });
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const selected = yield* service.prepareTurnContext(request);
      expect(selected.kind).toBe("deliver");
      if (selected.kind !== "deliver") return;
      expect(selected.text).toContain(
        `<cocode-shared-context-receipt delivery-id="${selected.deliveryId}">`,
      );
      expect(new TextEncoder().encode(selected.text).length).toBeLessThanOrEqual(request.maxBytes);
      expect(selected.text).toContain("Use pnpm for this project.");
      expect(selected.delivered).toEqual([
        { kind: "record", ref: { recordId: "service-correction", revision: 1 } },
      ]);
      expect((yield* store.readDelivery({ accountId, threadId }))?.state).toBe("selected");
      yield* service.recordDelivery({ kind: "send-refused", deliveryId: selected.deliveryId });
      expect((yield* store.readDelivery({ accountId, threadId }))?.state).toBe("pending");
      yield* TestClock.adjust("5 seconds");
      const retry = yield* service.prepareTurnContext(request);
      expect(retry.kind).toBe("deliver");
      if (retry.kind !== "deliver") return;
      yield* service.recordDelivery({ kind: "sent", deliveryId: retry.deliveryId });
      expect((yield* store.readDelivery({ accountId, threadId }))?.state).toBe("delivered");
      yield* TestClock.adjust("5 seconds");
      expect(yield* service.prepareTurnContext(request)).toEqual({
        kind: "none",
        reason: "already-delivered",
      });
      yield* TestClock.adjust("5 seconds");
      const switched = yield* service.prepareTurnContext({
        ...request,
        driver: ProviderDriverKind.make("claudeAgent"),
      });
      expect(switched.kind).toBe("deliver");
      expect(bindingChecks).toBe(4);
      for (const driver of ["fx", "muse", "pi", "acpRegistry"]) {
        const providerRequest = { ...request, driver: ProviderDriverKind.make(driver) };
        const delivered = yield* service.prepareTurnContext(providerRequest);
        expect(delivered.kind).toBe("deliver");
        if (delivered.kind !== "deliver") return;
        yield* service.recordDelivery({ kind: "sent", deliveryId: delivered.deliveryId });
        expect(yield* service.prepareTurnContext(providerRequest)).toEqual({
          kind: "none",
          reason: "already-delivered",
        });
      }
    }).pipe(Effect.provide(serviceLayer(lookup)));
  },
);

it.effect(
  "changes the command in independent Claude and Codex briefs without capture or a shared branch [control:project-memory-switch]",
  () => {
    let currentBinding = binding;
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const sharedProjectId = "service-shared-project";
      for (const [index, command] of ["atlas", "comet"].entries()) {
        const head = revision(3 + index);
        currentBinding = { ...binding, head, headChangeId: ChangeId.make(`switch-${head}`) };
        yield* store.applySyncPage({
          accountId,
          bindingId,
          through: { epoch, revision: head, changeId: currentBinding.headChangeId },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({ _tag: "link", environmentId, localProjectId: projectId }),
              changedAt: head,
              entity: entity({
                _tag: "link",
                link: {
                  environmentId,
                  localProjectId: projectId,
                  sharedProjectId,
                  generation: 1,
                  state: "active",
                  captureEnabled: false,
                  captureChangedAt: head,
                },
              }),
            },
            {
              key: entityKey({ _tag: "record", recordId: RecordId.make("service-correction") }),
              changedAt: head,
              entity: entity({
                _tag: "record",
                record: {
                  recordId: "service-correction",
                  revision: head,
                  changedAt: head,
                  author: { _tag: "user", accountId },
                  body: {
                    _tag: "correction",
                    scope: { _tag: "project", sharedProjectId },
                    statement: `For the integration suite run ${command}.`,
                    supersedes: null,
                  },
                },
              }),
            },
          ],
        });
        for (const driver of ["claudeAgent", "codex"]) {
          const destination = ThreadId.make(`${driver}-${head}`);
          const turn: Service.TurnContextRequest = {
            ...request,
            threadId: destination,
            runId: RunId.make(`run-${destination}`),
            driver: ProviderDriverKind.make(driver),
            branch: `other/${destination}`,
            defaultBranch: "main",
            audience: { kind: "private-thread", threadId: destination },
            currentRequestText: "Check the integration suite.",
          };
          const brief = yield* service.prepareTurnContext(turn);
          if (brief.kind !== "deliver") throw new Error("Expected one lesson");
          expect(brief.text.match(/For the integration suite run \w+\./gu)).toEqual([
            `For the integration suite run ${command}.`,
          ]);
          expect(brief.delivered).toEqual([
            { kind: "record", ref: { recordId: "service-correction", revision: head } },
          ]);
          yield* service.recordDelivery({ kind: "sent", deliveryId: brief.deliveryId });
          expect(
            yield* service.prepareTurnContext({
              ...turn,
              runId: RunId.make(`repeat-${destination}`),
            }),
          ).toEqual({ kind: "none", reason: "already-delivered" });
          expect(
            yield* service.prepareTurnContext({
              ...turn,
              audience: { kind: "guest-shared-thread", threadId: destination },
            }),
          ).toEqual({ kind: "none", reason: "exposure-off" });
        }
      }
    }).pipe(Effect.provide(serviceLayer(Effect.sync(() => currentBinding))));
  },
);

it.effect("keeps a delivered plan and lesson across unrelated account changes", () => {
  let currentBinding = binding;
  return Effect.gen(function* () {
    const store = yield* initialize;
    const service = yield* Service.SharedContext;
    const recordId = RecordId.make("accepted-plan");
    const advance = (head: number, planRevision?: number) => {
      const changeId = ChangeId.make(`plan-change-${head}`);
      currentBinding = { ...binding, head: revision(head), headChangeId: changeId };
      return store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(head), changeId },
        mode: "current",
        replaceSnapshot: false,
        entities:
          planRevision === undefined
            ? []
            : [
                {
                  key: entityKey({ _tag: "record", recordId }),
                  changedAt: revision(head),
                  entity: entity({
                    _tag: "record",
                    record: {
                      recordId,
                      revision: planRevision,
                      changedAt: head,
                      author: { _tag: "user", accountId },
                      body: {
                        _tag: "accepted-plan",
                        sharedProjectId: "service-shared-project",
                        items: [{ key: "build", text: `Build revision ${planRevision}` }],
                        fromProposal: null,
                      },
                    },
                  }),
                },
              ],
      });
    };
    yield* advance(3, 1);
    const first = yield* service.prepareTurnContext(request);
    if (first.kind !== "deliver") throw new Error("Expected the plan and lesson");
    expect(first.delivered).toHaveLength(2);
    yield* service.recordDelivery({ kind: "sent", deliveryId: first.deliveryId });
    yield* advance(4);
    expect(yield* service.prepareTurnContext(request)).toEqual({
      kind: "none",
      reason: "already-delivered",
    });
    yield* advance(5, 2);
    const replaced = yield* service.prepareTurnContext(request);
    if (replaced.kind !== "deliver") throw new Error("Expected the changed plan");
    expect(replaced.text).toContain("Build revision 2");
    const unrelated = { ...request, currentRequestText: "Resize sidebar." };
    const plan = yield* service.prepareTurnContext(unrelated);
    if (plan.kind !== "deliver") throw new Error("Expected the plan without a project memory");
    yield* service.recordDelivery({ kind: "sent", deliveryId: plan.deliveryId });
    const repeat = RunId.make("plan-only");
    expect(yield* service.prepareTurnContext({ ...unrelated, runId: repeat })).toEqual({
      kind: "none",
      reason: "already-delivered",
    });
    const status = yield* service.status({ accountId, projectId, threadId, memoryRunId: repeat });
    expect(status.projectMemoryDelivery).toEqual({ kind: "no-match", runId: repeat, threadId });
  }).pipe(Effect.provide(serviceLayer(Effect.sync(() => currentBinding))));
});

it.effect(
  "reports only accepted project memories for the last turn and never substitutes another revision [control:project-memory-receipt] [control:project-memory-reset]",
  () => {
    let currentBinding = binding;
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const runId = RunId.make("remember-1");
      const input = { ...request, runId, currentRequestText: "Install dependencies with pnpm." };
      const status = (memoryRunId = runId) =>
        service
          .status({ accountId, projectId, threadId, memoryRunId })
          .pipe(Effect.map((result) => result.projectMemoryDelivery));
      expect(yield* status()).toBeUndefined();
      const first = yield* service.prepareTurnContext(input);
      if (first.kind !== "deliver") throw new Error("Expected project lesson");
      expect(yield* status()).toEqual({ threadId, runId, kind: "not-sent" });
      yield* service.recordDelivery({ kind: "send-refused", deliveryId: first.deliveryId });
      expect(yield* status()).toEqual({ threadId, runId, kind: "not-sent" });
      const next = yield* service.prepareTurnContext(input);
      if (next.kind !== "deliver") throw new Error("Expected a new selection");
      yield* service.recordDelivery({ kind: "sent", deliveryId: next.deliveryId });
      const ref = { recordId: "service-correction", revision: 1 };
      const sent = {
        kind: "sent",
        runId,
        threadId,
        memories: [{ ref, statement: "Use pnpm for this project." }],
      };
      expect(
        (yield* service.status({ accountId, projectId, threadId })).projectMemoryDelivery,
      ).toBeUndefined();
      expect(yield* status()).toEqual(sent);
      expect(
        (yield* service.status({
          accountId: AccountId.make("different"),
          projectId,
          threadId,
          memoryRunId: runId,
        })).projectMemoryDelivery,
      ).toBeUndefined();
      expect(JSON.stringify(yield* store.readDelivery({ accountId, threadId }))).not.toContain(
        "pnpm",
      );
      const retrieved = yield* service.retrieve(
        {
          environmentId,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
          requestNamespace: "receipt",
          client: undefined,
          thread: {
            threadId,
            providerSessionId: "service-mcp-credential",
            providerInstanceId: providerThread.providerInstanceId,
          },
        },
        { kind: "search", text: "pnpm", limit: 1 },
      );
      expect(retrieved.kind).toBe("results");
      expect(yield* status()).toEqual(sent);
      const skipped = yield* service.prepareTurnContext({
        ...input,
        runId: RunId.make("same-subject"),
      });
      expect(skipped).toEqual({ kind: "none", reason: "already-delivered" });
      const unrelated = RunId.make("another-turn");
      expect(
        yield* service.prepareTurnContext({
          ...input,
          runId: unrelated,
          currentRequestText: "Resize the sidebar.",
        }),
      ).toEqual({ kind: "none", reason: "no-match" });
      expect(yield* status()).toBeUndefined();
      expect(yield* status(unrelated)).toEqual({ threadId, runId: unrelated, kind: "no-match" });
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT json_extract(record_json,'$.turn.runId') AS runId
        FROM shared_context_deliveries WHERE account_id = ${accountId}
          AND thread_id = ${threadId} AND json_extract(record_json,'$.turn.reason') IS NOT NULL`,
      ).toEqual([{ runId: unrelated }]);
      expect((yield* store.readDelivery({ accountId, deliveryId: next.deliveryId }))?.state).toBe(
        "delivered",
      );
      yield* service.recordDelivery({ kind: "provider-reset", threadId });
      const reset = yield* service.prepareTurnContext(input);
      if (reset.kind !== "deliver") throw new Error("Expected a fresh selection");
      yield* service.recordDelivery({ kind: "provider-reset", threadId });
      yield* service.recordDelivery({ kind: "sent", deliveryId: reset.deliveryId });
      expect(yield* status()).toEqual({ threadId, runId, kind: "not-sent" });
      const accepted = yield* service.prepareTurnContext(input);
      if (accepted.kind !== "deliver") throw new Error("Expected a fresh selection");
      yield* service.recordDelivery({ kind: "sent", deliveryId: accepted.deliveryId });
      const correction = (yield* store.cacheSnapshot({ accountId, sharedProjectId: null }))
        ?.records[0];
      if (correction?.body._tag !== "correction") throw new Error("Expected a project correction");
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(3), changeId: ChangeId.make("service-change-3") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "record", recordId: correction.recordId }),
            changedAt: revision(3),
            entity: entity({
              _tag: "record",
              record: {
                ...correction,
                revision: 2,
                changedAt: 3,
                body: { ...correction.body, statement: "Use bun for this project." },
              },
            }),
          },
        ],
      });
      currentBinding = {
        ...binding,
        head: revision(3),
        headChangeId: ChangeId.make("service-change-3"),
      };
      expect(yield* status()).toEqual({ ...sent, memories: [{ ref, statement: null }] });
      expect(yield* service.prepareTurnContext(input)).toEqual({
        kind: "none",
        reason: "no-match",
      });
    }).pipe(Effect.provide(serviceLayer(Effect.sync(() => currentBinding))));
  },
);

it.effect(
  "reselects deferred data and permits stale cache only after transport failure [control:sc-revalidate-deferred] [control:sc-offline-stale-cache] [control:sc-switch-delivery-gates]",
  () => {
    let currentBinding = binding;
    let failure: Relay.RelayCallFailure | null = null;
    const lookup = Effect.suspend(() =>
      failure === null
        ? Effect.succeed(currentBinding)
        : Effect.fail(new Relay.SharedContextRelayCallError({ operation: "binding", failure })),
    );
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const deferred = yield* service.prepareTurnContext({
        ...request,
        turnKind: "native-command",
      });
      expect(deferred.kind).toBe("defer");
      expect((yield* store.readDelivery({ accountId, threadId }))?.delivered).toEqual([]);
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(3), changeId: ChangeId.make("service-change-3") },
        replaceSnapshot: false,
        mode: "current",
        entities: [
          {
            key: entityKey({ _tag: "record", recordId: RecordId.make("service-correction") }),
            changedAt: revision(3),
            entity: entity({
              _tag: "tombstone",
              ref: { _tag: "record", recordId: "service-correction" },
              changedAt: 3,
            }),
          },
        ],
      });
      currentBinding = {
        ...binding,
        head: revision(3),
        headChangeId: ChangeId.make("service-change-3"),
      };
      const refreshed = yield* service.prepareTurnContext(request);
      expect(refreshed).toEqual({ kind: "none", reason: "no-match" });
      expect((yield* store.readDelivery({ accountId, threadId }))?.delivered).toEqual([]);
      yield* TestClock.adjust("5 seconds");
      failure = "relay-unreachable";
      const offline = yield* service.prepareTurnContext(request);
      expect(offline.kind).toBe("deliver");
      if (offline.kind !== "deliver") return;
      expect(offline.text).toContain(
        '"kind":"stale","reason":"relay-unreachable","lastSyncedRevision":3',
      );
      failure = "authority-revoked";
      expect(yield* service.prepareTurnContext(request)).toMatchObject({
        kind: "unavailable",
        reason: "partition-held",
      });
      failure = "relay-unreachable";
      expect(yield* service.prepareTurnContext(request)).toMatchObject({
        kind: "unavailable",
        reason: "partition-held",
      });
      expect(yield* store.readPartitions).toEqual([{ kind: "held", accountId, reason: "revoked" }]);
    }).pipe(Effect.provide(serviceLayer(lookup)));
  },
);

it.effect(
  "reports queue holds and retained history before explicit held-account cleanup [control:sc-controls-queue-retention-state]",
  () =>
    Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const digests = yield* Digest.Digest;
      const body = maskCredentials("Visible local work.", { detectors: [], marks: [] });
      const bytes = new TextEncoder().encode(body.text);
      const digest = Hex.encode(yield* digests.digest(Digest.sha256, bytes));
      const unit = (sourceUnitId: string, sharedProjectId: string) => ({
        accountId,
        body,
        manifest: manifest({
          sourceUnitId,
          sharedProjectId,
          streamKey: `${sourceUnitId}-stream`,
          range: { first: 0, last: 0 },
          origin: {
            _tag: "capture",
            environmentId,
            bindingId,
            localProjectId: `${sourceUnitId}-checkout`,
            threadId: `${sourceUnitId}-thread`,
            linkGeneration: 1,
            policyRevision: 2,
          },
          sourceClass: "owner-input",
          gaps: [],
          masking: body.ranges,
          byteLength: bytes.length,
          contentDigest: digest,
          chunks: [{ index: 0, digest, byteLength: bytes.length }],
        }),
      });
      yield* store.commitCapture({
        throughSequence: null,
        gaps: [],
        units: [
          unit("service-other-project-unit", "service-other-shared-project"),
          {
            accountId,
            body,
            manifest: manifest({
              sourceUnitId: "service-captured-unit",
              sharedProjectId: "service-shared-project",
              streamKey: "service-capture-stream",
              range: { first: 0, last: 0 },
              origin: {
                _tag: "capture",
                environmentId,
                bindingId,
                localProjectId: projectId,
                threadId,
                linkGeneration: 1,
                policyRevision: 2,
              },
              sourceClass: "owner-input",
              gaps: [],
              masking: body.ranges,
              byteLength: bytes.length,
              contentDigest: digest,
              chunks: [{ index: 0, digest, byteLength: bytes.length }],
            }),
          },
        ],
      });
      expect(yield* service.status({ projectId })).toEqual({
        projectId,
        localProjects: [],
        distillOffers: [],
        relayUnreachable: false,
        availability: { kind: "active", accountId, mode: "current", lastSyncedRevision: 2 },
        link: { kind: "linked", sharedProjectId: "service-shared-project", captureEnabled: true },
        uploads: { pending: 2, held: [], rejected: 0, rejectedReasons: [] },
      });
      yield* store.settleUploads({
        accountId,
        results: [
          { itemId: "service-captured-unit", result: { _tag: "held", reason: "capacity" } },
        ],
      });
      expect((yield* service.status({ projectId })).uploads).toEqual({
        pending: 1,
        held: [{ reason: "capacity", count: 1 }],
        rejected: 0,
        rejectedReasons: [],
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "shared-history-retained",
        projects: [{ sharedProjectId: "service-shared-project", sourceUnits: 1 }],
        deletionControl: "account-controls",
        accountId,
      });
      expect(yield* service.localDeletionEffect({ kind: "project", projectId })).toEqual({
        kind: "shared-history-retained",
        projects: [{ sharedProjectId: "service-shared-project", sourceUnits: 1 }],
        deletionControl: "account-controls",
        accountId,
      });
      const activeRemoval = yield* Effect.result(service.removeHeldPartition({ accountId }));
      expect(Result.isFailure(activeRemoval)).toBe(true);
      yield* store.writePartitions([{ kind: "held", accountId, reason: "revoked" }]);
      yield* service.removeHeldPartition({ accountId });
      expect(yield* store.readPartitions).toEqual([]);
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "no-shared-history",
        verified: false,
      });
    }).pipe(Effect.provide(serviceLayer(Effect.succeed(binding)))),
);

it.effect("reports a relay it could not reach in every sync phase", () => {
  const lookup = Effect.fail(
    new Relay.SharedContextRelayCallError({ operation: "binding", failure: "relay-unreachable" }),
  );
  return Effect.gen(function* () {
    const store = yield* Store.SharedContextStore;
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
    const service = yield* Service.SharedContext;
    expect(yield* service.status({ projectId })).toMatchObject({
      availability: { kind: "active", mode: "snapshot-needed" },
      relayUnreachable: true,
    });
  }).pipe(Effect.provide(serviceLayer(lookup)));
});

it.effect("reports a relink the relay asks for, with or without a local partition", () => {
  const lookup = Effect.fail(
    new Relay.SharedContextRelayCallError({ operation: "binding", failure: "relink-required" }),
  );
  return Effect.gen(function* () {
    const service = yield* Service.SharedContext;
    expect((yield* service.status({ projectId })).availability).toEqual({
      kind: "relink-required",
    });
    yield* initialize;
    expect((yield* service.status({ projectId })).availability).toEqual({
      kind: "relink-required",
    });
  }).pipe(Effect.provide(serviceLayer(lookup)));
});

it.effect("reports the held data of the account that asks before another account's", () =>
  Effect.gen(function* () {
    const store = yield* Store.SharedContextStore;
    const viewer = AccountId.make("viewer-account");
    yield* store.writePartitions([
      { kind: "held", accountId: AccountId.make("another-account"), reason: "account-switched" },
      { kind: "held", accountId: viewer, reason: "revoked" },
    ]);
    const service = yield* Service.SharedContext;
    expect((yield* service.status({ projectId, accountId: viewer })).availability).toEqual({
      kind: "held",
      accountId: viewer,
      reason: "revoked",
    });
  }).pipe(
    Effect.provide(
      serviceLayer(
        Effect.fail(
          new Relay.SharedContextRelayCallError({
            operation: "binding",
            failure: "relay-unreachable",
          }),
        ),
      ),
    ),
  ),
);

it.effect(
  "imports only the immutable reviewed view with bounded masked preview pages [control:sc-scanreplay-service-selection]",
  () => {
    let currentBinding = binding;
    const rootId = ProviderRootId.make("service-root");
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-service-preview-" });
      const filename = path.join(directory, "MEMORY.md");
      const picture = `iVBORw0KGgo${"Ab9+/x7Z".repeat(64)}`;
      const original = `VisibleA\npassword=secret\n${"x".repeat(2_000)}é🧠 ![logo](data:image/png;base64,${picture})\n`;
      const reviewed = original
        .replace("password=secret", "password=******")
        .replace(picture, "[encoded-file-removed]");
      const label = "PRIVATE KEY";
      const keyLine = "MIIFixtureOnly9+".repeat(4);
      const keyEnd = `${keyLine}\n-----END ${label}-----`;
      const key = `-----BEGIN ${label}-----\n${keyLine}\n${keyEnd}`;
      yield* fs.writeFileString(filename, `${original}${key}\nUse pnpm.\n`);
      const before = yield* store.cacheSnapshot({ accountId, sharedProjectId: null });
      if (before === null)
        return yield* new Service.SharedContextStoreError({
          operation: "fixture",
          cause: "Expected current controls",
        });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(3), changeId: ChangeId.make("service-change-3") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(3),
            entity: entity({
              _tag: "controls",
              controls: {
                ...before.controls,
                providerRoots: [
                  {
                    rootId,
                    environmentId,
                    kind: "configured",
                    canonicalPath: directory,
                    originLabel: "Reviewed memories",
                    layout: "markdown",
                    markdownKind: "memory",
                    state: "active",
                  },
                ],
              },
            }),
          },
        ],
      });
      currentBinding = {
        ...binding,
        head: revision(3),
        headChangeId: ChangeId.make("service-change-3"),
      };
      const preview = yield* service.previewImport({ rootId, projectId });
      expect(preview).toMatchObject({ kind: "preview" });
      if (preview.kind !== "preview") return;
      const entry = preview.entries[0];
      expect(entry?.reviewedMaskedText.startsWith("VisibleA\npassword=******\n")).toBe(true);
      expect(entry?.textComplete).toBe(false);
      expect(entry?.nextTextOffset).toBe(1_024);
      expect(new TextEncoder().encode(entry?.reviewedMaskedText).length).toBeLessThanOrEqual(1_024);
      if (entry === undefined) return;
      yield* fs.writeFileString(filename, "ReplacementB must never upload\n");
      const page = yield* service.previewText({
        previewId: preview.previewId,
        artifactKey: entry.artifact.artifactKey,
        offset: 18,
        maxBytes: 4,
      });
      expect(page).toEqual({
        kind: "text",
        previewId: preview.previewId,
        artifactKey: entry.artifact.artifactKey,
        fingerprint: entry.fingerprint,
        offsetUnit: "masked-utf8-bytes",
        offset: 18,
        nextOffset: 22,
        maskedText: "****",
        maskedByteLength: new TextEncoder().encode(`${reviewed}${key}\nUse pnpm.\n`).length,
      });
      const grant = entity({
        _tag: "import-grant",
        grant: {
          importGrantId: "service-import-grant",
          environmentId,
          bindingId,
          previewId: preview.previewId,
          rootId,
          sharedProjectId: entry.sharedProjectId,
          selections: [
            {
              artifactKey: entry.artifact.artifactKey,
              revision: entry.artifact.revision,
              fingerprint: entry.fingerprint,
              ranges: [
                { first: 0, last: 2 },
                { first: 5, last: 7 },
              ],
              sourceKind: "memory",
            },
          ],
          generation: entry.generation,
          state: "authorized",
          grantedBy: accountId,
        },
      });
      if (grant._tag !== "import-grant") return;
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(4), changeId: ChangeId.make("service-change-4") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "import-grant", importGrantId: grant.grant.importGrantId }),
            changedAt: revision(4),
            entity: grant,
          },
        ],
      });
      currentBinding = {
        ...binding,
        head: revision(4),
        headChangeId: ChangeId.make("service-change-4"),
      };
      expect(
        yield* service.enqueueImport({
          previewId: preview.previewId,
          importGrantId: grant.grant.importGrantId,
        }),
      ).toEqual({ kind: "queued", units: 2 });
      expect(
        yield* service.enqueueImport({
          previewId: preview.previewId,
          importGrantId: grant.grant.importGrantId,
        }),
      ).toEqual({ kind: "queued", units: 2 });
      const queued = [...(yield* store.pendingUploads({ accountId, limit: 10 }))].sort(
        (left, right) => left.manifest.range.first - right.manifest.range.first,
      );
      expect(
        queued.map((unit) =>
          new TextDecoder().decode(
            Uint8Array.from(unit.chunks.flatMap((chunk) => [...chunk.bytes])),
          ),
        ),
      ).toEqual([reviewed, `${"*".repeat(keyEnd.length)}\nUse pnpm.\n`]);
      expect(queued[0]?.manifest.origin).toMatchObject({
        _tag: "import",
        artifactRevision: entry.fingerprint,
        sourceFingerprint: entry.fingerprint,
        importGeneration: entry.generation,
      });
    }).pipe(Effect.provide(serviceLayer(Effect.sync(() => currentBinding))));
  },
);

const pendingProposalReceipt = decodeReceipt({
  accountRevision: 3,
  replayed: false,
  items: [
    {
      index: 0,
      result: {
        _tag: "proposal",
        ref: { _tag: "control-request", requestId: "pending-control" },
      },
    },
  ],
});

it.effect(
  "stores agent controls only as user-decision proposals and refuses an undurable offline queue [control:sc-useronly-agent-proposes]",
  () => {
    let online = true;
    const envelopes: PublicationEnvelope[] = [];
    const command = decodeCommand({
      _tag: "delete-scope",
      scope: { _tag: "shared-project", sharedProjectId: "service-shared-project" },
      previewDigest: "b".repeat(64),
    });
    const lookup = Effect.suspend(() =>
      online
        ? Effect.succeed(binding)
        : Effect.fail(
            new Relay.SharedContextRelayCallError({
              operation: "binding",
              failure: "relay-unreachable",
            }),
          ),
    );
    const scope: McpInvocationScope = {
      environmentId,
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
      requestNamespace: "proposal-mcp",
      client: undefined,
      thread: {
        threadId,
        providerSessionId: "service-mcp-credential",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    };
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const before = yield* store.cacheSnapshot({ accountId, sharedProjectId: null });
      expect(yield* service.propose(scope, command)).toEqual({
        kind: "pending-user-decision",
        requestId: "pending-control",
      });
      expect(envelopes.map((entry) => entry.batch)).toEqual([
        {
          _tag: "propose-control",
          proposer: { _tag: "thread-agent", threadId, driver: "codex" },
          localProjectId: projectId,
          command,
        },
      ]);
      expect((yield* store.cacheSnapshot({ accountId, sharedProjectId: null }))?.records).toEqual(
        before?.records,
      );
      yield* TestClock.adjust("5 seconds");
      online = false;
      expect(yield* service.propose(scope, command)).toEqual({
        kind: "unavailable",
        reason: "relay-unreachable",
      });
      expect(envelopes).toHaveLength(1);
    }).pipe(
      Effect.provide(
        serviceLayer(lookup, Effect.succeed(projection), (envelope) =>
          Effect.sync(() => {
            envelopes.push(envelope);
            return pendingProposalReceipt;
          }),
        ),
      ),
    );
  },
);

it.effect(
  "checks the owner of a newly issued credential again before releasing data or publishing a proposal [control:project-memory-owner-release]",
  () => {
    let active = true;
    let permitted = false;
    const writes: string[] = [];
    let releaseDuringRead = false;
    const readProjection = Effect.sync(() => {
      expect(permitted).toBe(false);
      if (releaseDuringRead) active = false;
      return projection;
    });
    return Effect.gen(function* () {
      yield* initialize;
      const service = yield* Service.SharedContext;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const { config } = yield* registry.issue({
        threadId,
        providerInstanceId: providerThread.providerInstanceId,
      });
      const scope = yield* registry.resolve(config.authorizationHeader.replace(/^Bearer\s+/u, ""));
      if (scope === undefined) throw new Error("Expected a live credential");
      expect(scope.thread.providerSessionId).not.toBe(providerThread.providerSessionId);
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const owner = Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
        ...manager,
        acquireMcpCaller: (input) =>
          Effect.suspend(() =>
            active && input.credentialId === config.providerSessionId
              ? Effect.acquireRelease(
                  Effect.sync(() => {
                    permitted = true;
                    return {
                      providerSessionId: ProviderSessionId.make("service-provider-session"),
                      driver: providerThread.driver,
                    };
                  }),
                  () =>
                    Effect.sync(() => {
                      permitted = false;
                    }),
                )
              : Effect.fail(new ProviderSessionManager.McpCallerUnavailableError({ threadId })),
          ),
      });
      const search = service.retrieve(scope, { kind: "search", text: "pnpm", limit: 1 }).pipe(
        Effect.provide(owner),
        Effect.provideService(Statement.CurrentTransformer, (sql) => {
          if (sql.compile()[0].includes("INSERT INTO shared_context_deliveries"))
            writes.push(permitted ? "retrieve" : "unowned retrieval");
          return Effect.succeed(sql);
        }),
      );
      expect((yield* search).kind).toBe("results");
      expect(permitted).toBe(false);
      releaseDuringRead = true;
      const unavailable = { kind: "unavailable-for-caller", reason: "no-thread" };
      expect(yield* search).toEqual(unavailable);
      active = true;
      const proposal = service
        .propose(
          scope,
          decodeCommand({
            _tag: "correct-memory",
            scope: { _tag: "project", sharedProjectId: "service-shared-project" },
            statement: "Use the project command.",
            supersedes: null,
          }),
        )
        .pipe(Effect.provide(owner));
      expect(yield* proposal).toEqual(unavailable);
      expect(yield* search).toEqual(unavailable);
      expect(yield* proposal).toEqual(unavailable);
      active = true;
      releaseDuringRead = false;
      expect(yield* proposal).toEqual({
        kind: "pending-user-decision",
        requestId: "pending-control",
      });
      expect(writes).toEqual(["retrieve", "propose"]);
      expect(permitted).toBe(false);
    }).pipe(
      Effect.provide(
        McpSessionRegistry.layer.pipe(
          Layer.provide(NodeHttpServer.layerTest),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getDescriptor: Effect.die("Unexpected environment descriptor request"),
              getEnvironmentId: Effect.succeed(environmentId),
            }),
          ),
          Layer.provideMerge(
            serviceLayer(Effect.succeed(binding), readProjection, () =>
              Effect.sync(() => {
                if (!active) throw new Error("A released caller cannot publish");
                writes.push(permitted ? "propose" : "unowned proposal");
                return pendingProposalReceipt;
              }),
            ),
          ),
        ),
      ),
    );
  },
);

it.effect(
  "serves only the authenticated local thread and blocks unapproved guest exposure [control:project-memory-caller] [control:sc-audience-callers] [control:sc-exposed-retrieval]",
  () => {
    let checks = 0;
    let shared = false;
    let archived = false;
    const lookup = Effect.sync(() => {
      checks += 1;
      return binding;
    });
    const readProjection = Effect.sync(() => ({
      ...projection,
      thread: archived
        ? { ...localThread, archivedAt: time }
        : shared
          ? {
              ...localThread,
              guestShare,
            }
          : localThread,
    }));
    const scope: McpInvocationScope = {
      environmentId,
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
      requestNamespace: "service-mcp",
      client: undefined,
      thread: {
        threadId,
        providerSessionId: "service-mcp-credential",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    };
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const query = { kind: "search", text: "pnpm", limit: 2 } as const;
      const client = {
        sessionId: "external-session",
        label: "External",
        access: "read-only",
      } as const;
      const server = yield* McpServer.McpServer;
      const external = yield* server
        .callTool({ name: "cocode_shared_context_retrieve", arguments: { query } })
        .pipe(
          Effect.provideService(McpInvocationContext, { ...scope, client }),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
        );
      expect(yield* decodeRetrieval(external.structuredContent)).toEqual({
        kind: "unavailable-for-caller",
        reason: "external-client",
      });
      expect(
        yield* service.retrieve({ ...scope, client: { ...client, linked: true } }, query),
      ).toEqual({ kind: "unavailable-for-caller", reason: "peer-link" });
      expect(
        yield* service.retrieve(
          {
            ...scope,
            thread: {
              threadId,
              providerSessionId: "wrong-session",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
          },
          query,
        ),
      ).toEqual({ kind: "unavailable-for-caller", reason: "no-thread" });
      expect(checks).toBe(0);
      const result = yield* service.retrieve(scope, query);
      expect(result.kind).toBe("results");
      if (result.kind !== "results") return;
      expect(result.text).toContain("Use pnpm for this project.");
      expect(result.delivered).toEqual([
        { kind: "record", ref: { recordId: "service-correction", revision: 1 } },
      ]);
      const receipt = yield* store.readDelivery({ accountId, threadId });
      expect(receipt?.delivered).toEqual(result.delivered);
      expect(result.text).toContain(
        `<cocode-shared-context-receipt delivery-id="${receipt?.deliveryId}">`,
      );
      shared = true;
      expect(yield* service.retrieve(scope, query)).toEqual({
        kind: "context-unavailable",
        reason: "exposure-off",
      });
      archived = true;
      expect(yield* service.retrieve(scope, query)).toEqual({
        kind: "unavailable-for-caller",
        reason: "no-thread",
      });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerSharedContextToolkit.pipe(
          Layer.provideMerge(serviceLayer(lookup, readProjection)),
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        ),
      ),
    );
  },
);

it.effect(
  "uses the user's checkout selection for turns and retrieval without merging ambiguous work [control:sc-workscope-service-selection]",
  () => {
    let currentBinding = binding;
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const cache = yield* store.cacheSnapshot({ accountId, sharedProjectId: null });
      if (cache === null) throw new Error("Expected current cache");
      const scopes = ["work-a", "work-b"].map((id) =>
        entity({
          _tag: "record",
          record: {
            recordId: id,
            revision: 1,
            changedAt: 2,
            author: { _tag: "routine", runId: "fixture-run", claimEpoch: 1 },
            body: {
              _tag: "working-snapshot",
              workScope: {
                workScopeId: id,
                sharedProjectId: "service-shared-project",
                environmentId,
                threadId: null,
                branch: "feature/work",
                label: id,
              },
              summary: `Snapshot ${id}`,
              covers: [],
              gaps: [],
              acceptedPlan: null,
            },
          },
        }),
      );
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(2), changeId: currentBinding.headChangeId },
        mode: "current",
        replaceSnapshot: false,
        entities: scopes.map((value) => {
          if (value._tag !== "record") throw new Error("Expected work snapshot fixture");
          return {
            key: entityKey({ _tag: "record", recordId: value.record.recordId }),
            changedAt: revision(2),
            entity: value,
          };
        }),
      });
      const ordinary = { ...request, branch: "feature/work", defaultBranch: "main" };
      const ambiguous = yield* service.prepareTurnContext(ordinary);
      if (ambiguous.kind !== "deliver") throw new Error("Expected project context");
      expect(ambiguous.text).toContain("ambiguous-branch");
      expect(ambiguous.delivered).toEqual([
        { kind: "record", ref: { recordId: "service-correction", revision: 1 } },
      ]);
      const change = Effect.fn("SharedContextSelectionTest.change")(function* (
        next: number,
        workScopeId: string | null,
        generation = 1,
      ) {
        const changeId = ChangeId.make(`service-change-${next}`);
        yield* store.applySyncPage({
          accountId,
          bindingId,
          through: { epoch, revision: revision(next), changeId },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({ _tag: "controls" }),
              changedAt: revision(next),
              entity: entity({
                _tag: "controls",
                controls: {
                  ...cache.controls,
                  workScopeSelections: [
                    {
                      environmentId,
                      localProjectId: projectId,
                      sharedProjectId: "service-shared-project",
                      linkGeneration: generation,
                      workScopeId,
                      changedAt: next,
                    },
                  ],
                },
              }),
            },
          ],
        });
        currentBinding = { ...binding, head: revision(next), headChangeId: changeId };
      });
      yield* change(3, "work-b");
      const chosen = yield* service.prepareTurnContext(ordinary);
      if (chosen.kind !== "deliver") throw new Error("Expected selected work context");
      expect(chosen.text).toContain('"via":"explicit"');
      expect(chosen.text).toContain("Snapshot work-b");
      expect(chosen.text).not.toContain("Snapshot work-a");
      const scope: McpInvocationScope = {
        environmentId,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
        requestNamespace: "work-selection",
        client: undefined,
        thread: {
          threadId,
          providerSessionId: "service-mcp-credential",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      };
      const result = yield* service.retrieve(scope, {
        kind: "record",
        ref: { recordId: RecordId.make("work-b"), revision: recordRevision(1) },
      });
      expect(result.kind).toBe("results");
      if (result.kind === "results") expect(result.text).toContain("Snapshot work-b");
      yield* change(4, null);
      const cleared = yield* service.prepareTurnContext(ordinary);
      if (cleared.kind !== "deliver") throw new Error("Expected project-only context after clear");
      expect(cleared.text).toContain("ambiguous-branch");
      expect(cleared.delivered).toEqual(ambiguous.delivered);
      yield* change(5, "work-b", 2);
      const stale = yield* service.prepareTurnContext(ordinary);
      if (stale.kind !== "deliver") throw new Error("Expected project-only context after relink");
      expect(stale.delivered).toEqual(ambiguous.delivered);
    }).pipe(Effect.provide(serviceLayer(Effect.sync(() => currentBinding))));
  },
);

it.effect(
  "enforces freshView turn/retrieve/propose budgets, withholds behind observedHead across restarts, and isolates cancelled waiters [control:sco-s1-fresh-view-race]",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dbPath = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "cocode-fresh-view-race-" }),
        "statev2.sqlite",
      );
      const scope: McpInvocationScope = {
        environmentId,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
        requestNamespace: "fresh-view-mcp",
        client: undefined,
        thread: {
          threadId,
          providerSessionId: "service-mcp-credential",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      };
      const proposeCmd = decodeCommand({
        _tag: "delete-scope",
        scope: { _tag: "shared-project", sharedProjectId: "service-shared-project" },
        previewDigest: "b".repeat(64),
      });

      let readActiveDone: Deferred.Deferred<void> | null = null;
      let readDeliveryStarted: Deferred.Deferred<void> | null = null;
      let readDeliveryRelease: Deferred.Deferred<void> | null = null;
      const makeFreshLayer = (
        relayOverrides: Partial<Relay.SharedContextRelayClient["Service"]>,
      ) => {
        const observedStoreLayer = Layer.effect(
          Store.SharedContextStore,
          Effect.gen(function* () {
            const inner = yield* Store.SharedContextStore;
            return Store.SharedContextStore.of({
              ...inner,
              readActivePartition: inner.readActivePartition.pipe(
                Effect.tap(() => {
                  const gate = readActiveDone;
                  if (gate === null) return Effect.void;
                  readActiveDone = null;
                  return Deferred.succeed(gate, undefined);
                }),
              ),
              readLatestSentForContext: (input) =>
                inner.readLatestSentForContext(input).pipe(
                  Effect.tap(() =>
                    Effect.gen(function* () {
                      const started = readDeliveryStarted;
                      const release = readDeliveryRelease;
                      if (started === null || release === null) return;
                      readDeliveryStarted = null;
                      readDeliveryRelease = null;
                      yield* Deferred.succeed(started, undefined);
                      yield* Deferred.await(release);
                    }),
                  ),
                ),
            });
          }),
        ).pipe(Layer.provide(Store.layer));
        return Service.layer.pipe(
          Layer.provideMerge(callerLayer),
          Layer.provideMerge(makeRelayLayer(relayOverrides)),
          Layer.provideMerge(observedStoreLayer),
          Layer.provide(Scanner.layer),
          Layer.provide(makeProjectionStoreLayer(() => Effect.succeed(projection))),
          Layer.provideMerge(
            Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(environmentId),
            }),
          ),
          Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
      };

      let currentStamp = stamp;
      let remoteBinding = binding;
      let bindingCalls = 0;
      let publishCalls = 0;
      let pullStarted: Deferred.Deferred<void> | null = null;
      let pullRelease: Deferred.Deferred<void> | null = null;
      let bindingStarted: Deferred.Deferred<void> | null = null;
      let bindingRelease: Deferred.Deferred<void> | null = null;

      const relayOverrides: Partial<Relay.SharedContextRelayClient["Service"]> = {
        connection: Effect.sync(() => currentStamp),
        binding: () =>
          Effect.gen(function* () {
            bindingCalls += 1;
            const snapshot = remoteBinding;
            const started = bindingStarted;
            const release = bindingRelease;
            if (started !== null && release !== null) {
              bindingStarted = null;
              bindingRelease = null;
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            return snapshot;
          }),
        pull: (req) =>
          Effect.gen(function* () {
            const started = pullStarted;
            const release = pullRelease;
            if (started !== null && release !== null) {
              pullStarted = null;
              pullRelease = null;
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            const nextRev = remoteBinding.head;
            const nextChange = remoteBinding.headChangeId;
            return {
              _tag: "changes" as const,
              epoch: remoteBinding.epoch,
              through: nextRev,
              throughChangeId: nextChange,
              head: nextRev,
              headChangeId: nextChange,
              entries:
                nextChange !== null && nextRev > (req.cursor?.revision ?? 0)
                  ? [
                      {
                        revision: nextRev,
                        changeId: nextChange,
                        ref: {
                          _tag: "record" as const,
                          recordId: RecordId.make("service-correction"),
                        },
                      },
                    ]
                  : [],
            };
          }),
        hydrate: () =>
          Effect.succeed({
            epoch: remoteBinding.epoch,
            revision: remoteBinding.head,
            changeId: remoteBinding.headChangeId,
            entities: [
              {
                changedAt: remoteBinding.head,
                entity: entity({
                  _tag: "tombstone",
                  ref: { _tag: "record", recordId: "service-correction" },
                  changedAt: remoteBinding.head,
                }),
              },
            ],
          }),
        snapshot: () =>
          Effect.succeed({
            epoch: remoteBinding.epoch,
            revision: remoteBinding.head,
            changeId: remoteBinding.headChangeId,
            refs: [
              { _tag: "controls" as const },
              { _tag: "link" as const, environmentId, localProjectId: projectId },
            ],
            nextAfter: null,
          }),
        publish: () =>
          Effect.sync(() => {
            publishCalls += 1;
            return decodeReceipt({
              accountRevision: remoteBinding.head,
              replayed: false,
              items: [
                {
                  index: 0,
                  result: {
                    _tag: "proposal",
                    ref: { _tag: "control-request", requestId: "pending-control" },
                  },
                },
              ],
            });
          }),
      };

      const layer1 = makeFreshLayer(relayOverrides);
      yield* Effect.gen(function* () {
        yield* initialize;
        const service = yield* Service.SharedContext;

        // 1. 799 ms turn resolves with the newly committed deletion (rev 3)
        remoteBinding = {
          ...binding,
          head: revision(3),
          headChangeId: ChangeId.make("service-change-3"),
        };
        pullStarted = yield* Deferred.make<void>();
        pullRelease = yield* Deferred.make<void>();
        const release799 = pullRelease;
        const started799 = pullStarted;
        const turn799 = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(started799);
        yield* TestClock.adjust(`${Service.FRESH_VIEW_BUDGET_MS.turn - 1} millis`);
        yield* Deferred.succeed(release799, undefined);
        const decision799 = yield* Fiber.join(turn799);
        expect(decision799).toEqual({ kind: "none", reason: "no-match" });
        expect(
          (yield* (yield* Store.SharedContextStore).readDelivery({ accountId, threadId }))
            ?.atRevision,
        ).toBe(3);

        // Within PROBE_MIN_MS (< 5s), turn skips syncOnce while explicit status still probes
        const callsAfter799 = bindingCalls;
        yield* TestClock.adjust("4000 millis");
        expect(yield* service.prepareTurnContext(request)).toEqual({
          kind: "none",
          reason: "no-match",
        });
        expect(bindingCalls).toBe(callsAfter799);
        yield* service.status({ projectId });
        expect(bindingCalls).toBe(callsAfter799 + 1);

        // Before-observation stall past 800 ms with no known lag serves current cache instead of withholding
        yield* TestClock.adjust("5 seconds");
        bindingStarted = yield* Deferred.make<void>();
        bindingRelease = yield* Deferred.make<void>();
        const startedBeforeObs = bindingStarted;
        const releaseBeforeObs = bindingRelease;
        const turnBeforeObs = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(startedBeforeObs);
        yield* TestClock.adjust("800 millis");
        const decisionBeforeObs = yield* Fiber.join(turnBeforeObs);
        expect(decisionBeforeObs).toEqual({ kind: "none", reason: "no-match" });
        expect(
          (yield* (yield* Store.SharedContextStore).readDelivery({ accountId, threadId }))
            ?.atRevision,
        ).toBe(3);
        yield* Deferred.succeed(releaseBeforeObs, undefined);
        yield* service.status({ projectId });

        // Re-seed rev 4 with a live correction so we can test 800 ms withholding
        const store = yield* Store.SharedContextStore;
        yield* store.applySyncPage({
          accountId,
          bindingId,
          through: { epoch, revision: revision(4), changeId: ChangeId.make("service-change-4") },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({ _tag: "record", recordId: RecordId.make("service-correction-2") }),
              changedAt: revision(4),
              entity: entity({
                _tag: "record",
                record: {
                  recordId: "service-correction-2",
                  revision: 1,
                  changedAt: 4,
                  author: { _tag: "user", accountId },
                  body: {
                    _tag: "correction",
                    scope: { _tag: "project", sharedProjectId: "service-shared-project" },
                    statement: "Do not deliver stale record.",
                    supersedes: null,
                  },
                },
              }),
            },
          ],
        });

        // 2. 800 ms turn boundary: head 5 observed, pull stalls past 800 ms -> withheld header-only notice + at most 1 continuing sync
        yield* TestClock.adjust("5 seconds");
        remoteBinding = {
          ...binding,
          head: revision(5),
          headChangeId: ChangeId.make("service-change-5"),
        };
        pullStarted = yield* Deferred.make<void>();
        pullRelease = yield* Deferred.make<void>();
        const started800 = pullStarted;
        const release800 = pullRelease;
        const bindingBefore800 = bindingCalls;
        const turn800 = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(started800);
        yield* TestClock.adjust("800 millis");
        const decision800 = yield* Fiber.join(turn800);
        expect(decision800.kind).toBe("deliver");
        if (decision800.kind !== "deliver") return;
        expect(decision800.delivered).toEqual([]);
        expect(decision800.text).toContain('"kind":"withheld"');
        expect(decision800.text).not.toContain("Do not deliver stale record.");
        yield* service.recordDelivery({ kind: "sent", deliveryId: decision800.deliveryId });

        // Second turn while first reconciliation continues joins the single continuing fiber (no second binding call)
        readActiveDone = yield* Deferred.make<void>();
        const ready801 = readActiveDone;
        const turn801 = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(ready801);
        yield* TestClock.adjust("801 millis");
        const decision801 = yield* Fiber.join(turn801);
        expect(decision801.kind).toBe("deliver");
        if (decision801.kind === "deliver") {
          expect(decision801.delivered).toEqual([]);
          expect(decision801.text).toContain('"kind":"withheld"');
        }
        expect(bindingCalls - bindingBefore800).toBe(1);

        // 3. 2,000 ms retrieve and propose expiry boundaries while head 5 is still pending
        readActiveDone = yield* Deferred.make<void>();
        const readyRetrieve = readActiveDone;
        const retrieveFiber = yield* Effect.forkChild(
          service.retrieve(scope, { kind: "search", text: "stale", limit: 2 }),
        );
        yield* Deferred.await(readyRetrieve);
        yield* TestClock.adjust(`${Service.FRESH_VIEW_BUDGET_MS.retrieve} millis`);
        expect(yield* Fiber.join(retrieveFiber)).toEqual({
          kind: "context-unavailable",
          reason: "sync-pending",
        });
        readActiveDone = yield* Deferred.make<void>();
        const readyPropose = readActiveDone;
        const proposeFiber = yield* Effect.forkChild(service.propose(scope, proposeCmd));
        yield* Deferred.await(readyPropose);
        yield* TestClock.adjust(`${Service.FRESH_VIEW_BUDGET_MS.propose} millis`);
        expect(yield* Fiber.join(proposeFiber)).toEqual({
          kind: "unavailable",
          reason: "sync-pending",
        });
        expect(publishCalls).toBe(0);

        // Release continuing sync so rev 5 commits, then confirm post-apply turn delivers rev 5 cleanly
        yield* Deferred.succeed(release800, undefined);
        expect((yield* service.status({ projectId })).availability).toMatchObject({
          kind: "active",
          mode: "current",
          lastSyncedRevision: 5,
        });
        const afterApply = yield* service.prepareTurnContext(request);
        expect(afterApply.kind).toBe("deliver");
        if (afterApply.kind === "deliver") {
          expect(afterApply.text).toContain('"kind":"current","revision":5');
          expect(afterApply.text).toContain("Do not deliver stale record.");
        }

        // 1,999 ms resolution for retrieve and propose succeeds within the 2,000 ms budget
        yield* TestClock.adjust("5 seconds");
        remoteBinding = {
          ...binding,
          head: revision(6),
          headChangeId: ChangeId.make("service-change-6"),
        };
        pullStarted = yield* Deferred.make<void>();
        pullRelease = yield* Deferred.make<void>();
        const started1999Retrieve = pullStarted;
        const release1999Retrieve = pullRelease;
        const retrieve1999 = yield* Effect.forkChild(
          service.retrieve(scope, { kind: "search", text: "stale", limit: 2 }),
        );
        yield* Deferred.await(started1999Retrieve);
        yield* TestClock.adjust("1999 millis");
        yield* Deferred.succeed(release1999Retrieve, undefined);
        expect((yield* Fiber.join(retrieve1999)).kind).toBe("results");

        yield* TestClock.adjust("5 seconds");
        remoteBinding = {
          ...binding,
          head: revision(7),
          headChangeId: ChangeId.make("service-change-7"),
        };
        pullStarted = yield* Deferred.make<void>();
        pullRelease = yield* Deferred.make<void>();
        const started1999Propose = pullStarted;
        const release1999Propose = pullRelease;
        const propose1999 = yield* Effect.forkChild(service.propose(scope, proposeCmd));
        yield* Deferred.await(started1999Propose);
        yield* TestClock.adjust("1999 millis");
        yield* Deferred.succeed(release1999Propose, undefined);
        expect(yield* Fiber.join(propose1999)).toEqual({
          kind: "pending-user-decision",
          requestId: "pending-control",
        });

        // 4. Observe head 8 and stop BEFORE apply, then restart on a fresh service instance
        yield* TestClock.adjust("5 seconds");
        remoteBinding = {
          ...binding,
          head: revision(8),
          headChangeId: ChangeId.make("service-change-8"),
        };
        pullStarted = yield* Deferred.make<void>();
        pullRelease = yield* Deferred.make<void>();
        const startedBeforeRestart = pullStarted;
        const turnBeforeRestart = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(startedBeforeRestart);
        yield* Fiber.interrupt(turnBeforeRestart);
      }).pipe(Effect.provide(layer1));

      // Fresh instance over same SQLite file: binding stalls before observation, persisted observedHead (8 > 7) STILL withholds!
      const layer2 = makeFreshLayer(relayOverrides);
      yield* Effect.gen(function* () {
        const service = yield* Service.SharedContext;
        bindingStarted = yield* Deferred.make<void>();
        bindingRelease = yield* Deferred.make<void>();
        const startedRestart = bindingStarted;
        const releaseRestart = bindingRelease;
        const turnAfterRestart = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(startedRestart);
        yield* TestClock.adjust("800 millis");
        const decisionAfterRestart = yield* Fiber.join(turnAfterRestart);
        expect(decisionAfterRestart.kind).toBe("deliver");
        if (decisionAfterRestart.kind === "deliver") {
          expect(decisionAfterRestart.delivered).toEqual([]);
          expect(decisionAfterRestart.text).toContain('"kind":"withheld"');
          expect(decisionAfterRestart.text).not.toContain("Do not deliver stale record.");
        }

        // Same-account epoch change at reused revision (7) clears old epoch 1 observedHead (8)
        const store = yield* Store.SharedContextStore;
        const epoch2 = decodeEpoch(2);
        yield* store.writePartitions([
          {
            kind: "active",
            accountId,
            bindingId,
            epoch: epoch2,
            cursor: revision(7),
            lastChangeId: ChangeId.make("restored-change-7"),
            mode: "current",
          },
        ]);
        remoteBinding = decodeBindingView({
          accountId,
          environmentId,
          bindingId,
          enabled: true,
          epoch: 2,
          head: 7,
          headChangeId: "restored-change-7",
        });
        yield* Deferred.succeed(releaseRestart, undefined);
        const restoredTurn = yield* service.prepareTurnContext(request);
        expect(restoredTurn.kind).toBe("deliver");
        if (restoredTurn.kind === "deliver") {
          expect(restoredTurn.text).toContain('"kind":"current","revision":7');
          expect(restoredTurn.text).not.toContain('"kind":"withheld"');
        }

        // Cancel a waiter mid-pull, switch to another account/binding at reused revision 7, then release late work
        yield* TestClock.adjust("5 seconds");
        remoteBinding = decodeBindingView({
          accountId,
          environmentId,
          bindingId,
          enabled: true,
          epoch: 2,
          head: 9,
          headChangeId: "restored-change-9",
        });
        pullStarted = yield* Deferred.make<void>();
        pullRelease = yield* Deferred.make<void>();
        const startedCancel = pullStarted;
        const releaseCancel = pullRelease;
        const cancelledWaiter = yield* Effect.forkChild(service.prepareTurnContext(request));
        yield* Deferred.await(startedCancel);
        yield* Fiber.interrupt(cancelledWaiter);

        const otherAccount = AccountId.make("other-account");
        const otherBinding = BindingId.make("other-binding");
        currentStamp = decodeConnectionStamp("b".repeat(64));
        yield* store.writePartitions([
          { kind: "held", accountId, reason: "account-switched" },
          {
            kind: "active",
            accountId: otherAccount,
            bindingId: otherBinding,
            epoch: epoch2,
            cursor: revision(7),
            lastChangeId: ChangeId.make("other-change-7"),
            mode: "current",
          },
        ]);
        yield* store.applySyncPage({
          accountId: otherAccount,
          bindingId: otherBinding,
          through: {
            epoch: epoch2,
            revision: revision(7),
            changeId: ChangeId.make("other-change-7"),
          },
          mode: "current",
          replaceSnapshot: true,
          entities: [
            {
              key: entityKey({ _tag: "controls" }),
              changedAt: revision(7),
              entity: entity({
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
              }),
            },
            {
              key: entityKey({ _tag: "link", environmentId, localProjectId: projectId }),
              changedAt: revision(7),
              entity: entity({
                _tag: "link",
                link: {
                  environmentId,
                  localProjectId: projectId,
                  sharedProjectId: "other-shared-project",
                  generation: 1,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 1,
                },
              }),
            },
          ],
        });
        remoteBinding = decodeBindingView({
          accountId: otherAccount,
          environmentId,
          bindingId: otherBinding,
          enabled: true,
          epoch: 2,
          head: 7,
          headChangeId: "other-change-7",
        });

        // Release old pull from account-one after switching to otherAccount -> must NOT corrupt otherAccount
        yield* Deferred.succeed(releaseCancel, undefined);
        const otherTurn = yield* service.prepareTurnContext(request);
        expect(otherTurn).toEqual({ kind: "none", reason: "no-match" });
        const latest = yield* store.readDelivery({ accountId: otherAccount, threadId });
        expect(latest?.turn?.sharedProjectId).toBe("other-shared-project");
        expect(latest?.atRevision).toBe(7);

        // Concurrent deletion head observed AFTER freshView snapshot selection while readDelivery awaits:
        // commitFencedDelivery must refuse to deliver the stale selected text and withhold instead.
        yield* store.applySyncPage({
          accountId: otherAccount,
          bindingId: otherBinding,
          through: {
            epoch: epoch2,
            revision: revision(8),
            changeId: ChangeId.make("other-change-8"),
          },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({ _tag: "record", recordId: RecordId.make("other-mem-1") }),
              changedAt: revision(8),
              entity: entity({
                _tag: "record",
                record: {
                  recordId: "other-mem-1",
                  revision: 1,
                  changedAt: 8,
                  author: { _tag: "user", accountId: otherAccount },
                  body: {
                    _tag: "correction",
                    scope: { _tag: "project", sharedProjectId: "other-shared-project" },
                    statement: "Delete-raced secret memory.",
                    supersedes: null,
                  },
                },
              }),
            },
          ],
        });
        remoteBinding = decodeBindingView({
          accountId: otherAccount,
          environmentId,
          bindingId: otherBinding,
          enabled: true,
          epoch: 2,
          head: 8,
          headChangeId: "other-change-8",
        });
        readDeliveryStarted = yield* Deferred.make<void>();
        readDeliveryRelease = yield* Deferred.make<void>();
        const startedFenced = readDeliveryStarted;
        const releaseFenced = readDeliveryRelease;
        const racedTurn = yield* Effect.forkChild(
          service.prepareTurnContext({
            ...request,
            currentRequestText: "Check the delete-raced secret.",
          }),
        );
        yield* Deferred.await(startedFenced);
        // Concurrent sync observes head 9 (deletion) before commitFencedDelivery commits the selected receipt.
        yield* store.recordObservedHead({
          accountId: otherAccount,
          observed: { bindingId: otherBinding, epoch: epoch2, head: revision(9) },
        });
        yield* Deferred.succeed(releaseFenced, undefined);
        const racedDecision = yield* Fiber.join(racedTurn);
        expect(racedDecision.kind).toBe("deliver");
        if (racedDecision.kind === "deliver") {
          expect(racedDecision.delivered).toEqual([]);
          expect(racedDecision.text).toContain('"kind":"withheld"');
          expect(racedDecision.text).not.toContain("Delete-raced secret memory.");
        }

        // Authority hold (binding disabled) immediately blocks delivery
        yield* TestClock.adjust("5 seconds");
        remoteBinding = decodeBindingView({
          accountId: otherAccount,
          environmentId,
          bindingId: otherBinding,
          enabled: false,
          epoch: 2,
          head: 7,
          headChangeId: "other-change-7",
        });
        expect(yield* service.prepareTurnContext(request)).toMatchObject({
          kind: "unavailable",
          reason: "partition-held",
        });
      }).pipe(Effect.provide(layer2));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "returns exact threadCapture proof in status when synced and omits on wrong account, epoch restore, or unsynced state [control:sco-s2-capture-sync-server]",
  () => {
    let remoteBinding = binding;
    let currentStamp: Relay.RelayConnectionStamp | null = stamp;
    let bindingFailure: Relay.RelayCallFailure | null = null;
    const baseControls = {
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
    };
    const layer = Service.layer.pipe(
      Layer.provideMerge(
        makeRelayLayer({
          connection: Effect.sync(() => currentStamp),
          binding: () =>
            bindingFailure === null
              ? Effect.succeed(remoteBinding)
              : Effect.fail(
                  new Relay.SharedContextRelayCallError({
                    operation: "binding",
                    failure: bindingFailure,
                  }),
                ),
          pull: (request) =>
            Effect.succeed({
              _tag: "changes",
              epoch: remoteBinding.epoch,
              through: request.cursor?.revision ?? remoteBinding.head,
              throughChangeId: request.cursor?.changeId ?? remoteBinding.headChangeId,
              head: request.cursor?.revision ?? remoteBinding.head,
              headChangeId: request.cursor?.changeId ?? remoteBinding.headChangeId,
              entries: [],
            }),
        }),
      ),
      Layer.provideMerge(Store.layer),
      Layer.provide(Scanner.layer),
      Layer.provide(makeProjectionStoreLayer(() => Effect.succeed(projection))),
      Layer.provideMerge(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provideMerge(Sqlite.layerMemory),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    return Effect.gen(function* () {
      const store = yield* Store.SharedContextStore;
      const service = yield* Service.SharedContext;
      const otherThread = ThreadId.make("service-other-thread");

      // Signed-out: omits threadCapture.
      currentStamp = null;
      expect((yield* service.status({ projectId, threadId })).threadCapture).toBeUndefined();

      // Synced with controlsChangedAt === 0: omits threadCapture for unexcluded thread.
      currentStamp = stamp;
      remoteBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 0,
        headChangeId: null,
      });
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
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(0), changeId: null },
        mode: "current",
        replaceSnapshot: true,
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(0),
            entity: entity({ _tag: "controls", controls: baseControls }),
          },
        ],
      });
      expect((yield* service.status({ projectId, threadId })).threadCapture).toBeUndefined();

      // Synced with excluded thread at rev 3 and controlsChangedAt 3: returns exact proof for both threads.
      remoteBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 3,
        headChangeId: "service-change-3",
      });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(3), changeId: ChangeId.make("service-change-3") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(3),
            entity: entity({
              _tag: "controls",
              controls: baseControls,
              threadCapturePolicies: [
                {
                  environmentId,
                  threadId,
                  excluded: true,
                  changedAt: 3,
                  lastExcludedAt: 3,
                },
              ],
            }),
          },
        ],
      });
      expect((yield* service.status({ projectId, threadId, accountId })).threadCapture).toEqual({
        threadId,
        excluded: true,
        appliedAt: 3,
        bindingId,
        epoch,
      });
      expect(
        (yield* service.status({ projectId, threadId: otherThread, accountId })).threadCapture,
      ).toEqual({
        threadId: otherThread,
        excluded: false,
        appliedAt: 3,
        bindingId,
        epoch,
      });

      // Wrong accountId omits threadCapture even though active partition is synced.
      expect(
        (yield* service.status({
          projectId,
          threadId,
          accountId: AccountId.make("different-account"),
        })).threadCapture,
      ).toBeUndefined();

      // Re-enabled thread at rev 5 returns excluded: false, appliedAt: 5.
      remoteBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 5,
        headChangeId: "service-change-5",
      });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(5), changeId: ChangeId.make("service-change-5") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "controls" }),
            changedAt: revision(5),
            entity: entity({
              _tag: "controls",
              controls: baseControls,
              threadCapturePolicies: [
                {
                  environmentId,
                  threadId,
                  excluded: false,
                  changedAt: 5,
                  lastExcludedAt: 3,
                },
              ],
            }),
          },
        ],
      });
      expect((yield* service.status({ projectId, threadId })).threadCapture).toEqual({
        threadId,
        excluded: false,
        appliedAt: 5,
        bindingId,
        epoch,
      });

      // Unsynced (relay-unreachable) omits threadCapture.
      bindingFailure = "relay-unreachable";
      const offlineStatus = yield* service.status({ projectId, threadId });
      expect(offlineStatus.availability).toEqual({
        kind: "active",
        accountId,
        mode: "relay-unreachable",
        lastSyncedRevision: 5,
      });
      expect(offlineStatus.threadCapture).toBeUndefined();

      // Epoch restore (epoch 1 -> epoch 2) enters recovery-hold and omits threadCapture.
      bindingFailure = null;
      remoteBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 2,
        head: 4,
        headChangeId: "epoch2-change-4",
      });
      const restoreStatus = yield* service.status({ projectId, threadId });
      expect(restoreStatus.availability).toEqual({
        kind: "held",
        accountId,
        reason: "recovery-hold",
      });
      expect(restoreStatus.threadCapture).toBeUndefined();
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "verifies localDeletionEffect sync freshness, excludes rejected outbox uploads, and isolates target accountId [control:sco-s2-localdelete-server]",
  () => {
    let currentStamp: Relay.RelayConnectionStamp | null = stamp;
    let currentBinding: BindingView = binding;
    const layer = Service.layer.pipe(
      Layer.provideMerge(
        makeRelayLayer({
          connection: Effect.sync(() => currentStamp),
          binding: () => Effect.sync(() => currentBinding),
          pull: (request) =>
            Effect.succeed({
              _tag: "changes",
              epoch,
              through: request.cursor?.revision ?? currentBinding.head,
              throughChangeId: request.cursor?.changeId ?? currentBinding.headChangeId,
              head: request.cursor?.revision ?? currentBinding.head,
              headChangeId: request.cursor?.changeId ?? currentBinding.headChangeId,
              entries: [],
            }),
        }),
      ),
      Layer.provideMerge(Store.layer),
      Layer.provide(Scanner.layer),
      Layer.provide(makeProjectionStoreLayer(() => Effect.succeed(projection))),
      Layer.provideMerge(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provideMerge(Sqlite.layerMemory),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    return Effect.gen(function* () {
      const store = yield* Store.SharedContextStore;
      const service = yield* Service.SharedContext;
      const digests = yield* Digest.Digest;
      const body = maskCredentials("retained history body", { detectors: [], marks: [] });
      const bytes = new TextEncoder().encode(body.text);
      const digest = Hex.encode(yield* digests.digest(Digest.sha256, bytes));

      // 1. Empty cache with linked relay connection -> unverified.
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "no-shared-history",
        verified: false,
      });

      // 2. Signed-out with zero partitions -> verified: true.
      currentStamp = null;
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "no-shared-history",
        verified: true,
      });
      // Explicit target.accountId with no matching partition stays unverified even when signed out.
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: false,
      });

      // 3. Synced current partition with no retained sources -> verified: true with accountId.
      currentStamp = stamp;
      yield* initialize;
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "no-shared-history",
        verified: true,
        accountId,
      });

      // 4. Settled rejected outbox unit is excluded from retained history.
      yield* store.commitCapture({
        throughSequence: null,
        gaps: [],
        units: [
          {
            accountId,
            body,
            manifest: manifest({
              sourceUnitId: "rejected-capture-unit",
              sharedProjectId: "service-shared-project",
              streamKey: "rejected-stream",
              range: { first: 0, last: 0 },
              origin: {
                _tag: "capture",
                environmentId,
                bindingId,
                localProjectId: projectId,
                threadId,
                linkGeneration: 1,
                policyRevision: 2,
              },
              sourceClass: "owner-input",
              gaps: [],
              masking: body.ranges,
              byteLength: bytes.length,
              contentDigest: digest,
              chunks: [{ index: 0, digest, byteLength: bytes.length }],
            }),
          },
        ],
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "shared-history-retained",
        projects: [{ sharedProjectId: "service-shared-project", sourceUnits: 1 }],
        deletionControl: "account-controls",
        accountId,
      });
      yield* store.settleUploads({
        accountId,
        results: [
          {
            itemId: "rejected-capture-unit",
            result: { _tag: "rejected", reason: "capture-disabled-after-capture" },
          },
        ],
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "no-shared-history",
        verified: true,
        accountId,
      });

      // 5. Behind (knownHeadAhead) -> verified: false.
      yield* store.recordObservedHead({
        accountId,
        observed: { bindingId, epoch, head: revision(5) },
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId })).toEqual({
        kind: "no-shared-history",
        verified: false,
        accountId,
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: false,
        accountId,
      });

      // Catch up cursor to 5 and match live relay head so accountA is verified again.
      currentBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 5,
        headChangeId: "service-change-5",
      });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(5), changeId: ChangeId.make("service-change-5") },
        mode: "current",
        replaceSnapshot: false,
        entities: [],
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: true,
        accountId,
      });

      // Live relay head advancing ahead of local cache without prior observation -> verified: false.
      currentBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 6,
        headChangeId: "service-change-6",
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: false,
        accountId,
      });
      currentBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 5,
        headChangeId: "service-change-5",
      });

      // Colliding projectId/threadId captured on ANOTHER environment in the same account does not match this environment.
      const foreignEnv = EnvironmentId.make("foreign-environment");
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(5), changeId: ChangeId.make("service-change-5") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "source", sourceUnitId: SourceUnitId.make("foreign-env-unit") }),
            changedAt: revision(5),
            entity: entity({
              _tag: "source",
              manifest: {
                sourceUnitId: "foreign-env-unit",
                sharedProjectId: "foreign-shared-project",
                streamKey: "foreign-stream",
                range: { first: 0, last: 0 },
                origin: {
                  _tag: "capture",
                  environmentId: foreignEnv,
                  bindingId: "foreign-binding",
                  localProjectId: projectId,
                  threadId,
                  linkGeneration: 1,
                  policyRevision: 2,
                },
                sourceClass: "owner-input",
                gaps: [],
                masking: body.ranges,
                byteLength: bytes.length,
                contentDigest: digest,
                chunks: [{ index: 0, digest, byteLength: bytes.length }],
              },
              maskedText: body.text,
            }),
          },
        ],
      });
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: true,
        accountId,
      });
      expect(yield* service.localDeletionEffect({ kind: "project", projectId, accountId })).toEqual(
        {
          kind: "no-shared-history",
          verified: true,
          accountId,
        },
      );

      // 6. Another held account partition keeps verified: false on account-scoped zero so retained history in another account is never hidden.
      const otherAccount = AccountId.make("other-account");
      const otherBinding = BindingId.make("other-binding");
      yield* store.writePartitions([
        { kind: "held", accountId: otherAccount, reason: "account-switched" },
      ]);
      yield* store.commitCapture({
        throughSequence: null,
        gaps: [],
        units: [
          {
            accountId: otherAccount,
            body,
            manifest: manifest({
              sourceUnitId: "other-account-unit",
              sharedProjectId: "other-shared-project",
              streamKey: "other-stream",
              range: { first: 0, last: 0 },
              origin: {
                _tag: "capture",
                environmentId,
                bindingId: otherBinding,
                localProjectId: projectId,
                threadId,
                linkGeneration: 1,
                policyRevision: 1,
              },
              sourceClass: "owner-input",
              gaps: [],
              masking: body.ranges,
              byteLength: bytes.length,
              contentDigest: digest,
              chunks: [{ index: 0, digest, byteLength: bytes.length }],
            }),
          },
        ],
      });
      expect(yield* service.localDeletionEffect({ kind: "project", projectId, accountId })).toEqual(
        {
          kind: "no-shared-history",
          verified: false,
          accountId,
        },
      );
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: false,
        accountId,
      });
      expect(
        yield* service.localDeletionEffect({
          kind: "project",
          projectId,
          accountId: otherAccount,
        }),
      ).toEqual({
        kind: "shared-history-retained",
        projects: [{ sharedProjectId: "other-shared-project", sourceUnits: 1 }],
        deletionControl: "account-controls",
        accountId: otherAccount,
      });

      // 7. Held partition for target.accountId with no retained sources -> verified: false.
      yield* store.writePartitions([{ kind: "held", accountId, reason: "recovery-hold" }]);
      expect(yield* service.localDeletionEffect({ kind: "thread", threadId, accountId })).toEqual({
        kind: "no-shared-history",
        verified: false,
        accountId,
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "verifies on-demand sourceBody answers, rejects bad replies without moving cursor, schedules sync on tombstone, serves 262,144-byte recovery, and marks 262,145-byte sources too-large with zero fetches [control:sco-s3-hydrate-answer] [control:sco-s3-hydrate-authority-service]",
  () =>
    Effect.gen(function* () {
      const digests = yield* Digest.Digest;
      const maxText = "x".repeat(SOURCE_CHUNK_BYTES);
      const maxBytes = new TextEncoder().encode(maxText);
      expect(maxBytes.byteLength).toBe(262_144);
      const maxDigest = Hex.encode(yield* digests.digest(Digest.sha256, maxBytes));
      const overText = "y".repeat(SOURCE_CHUNK_BYTES + 1);
      const overBytes = new TextEncoder().encode(overText);
      expect(overBytes.byteLength).toBe(262_145);
      const overDigest = Hex.encode(yield* digests.digest(Digest.sha256, overBytes));
      const smallText = "hydrated on-demand small source body";
      const smallBytes = new TextEncoder().encode(smallText);
      const smallDigest = Hex.encode(yield* digests.digest(Digest.sha256, smallBytes));

      const maxSourceId = SourceUnitId.make("src-exact-256k");
      const overSourceId = SourceUnitId.make("src-over-256k");
      const smallSourceId = SourceUnitId.make("src-small-retrieve");
      const heldSourceId = SourceUnitId.make("src-held-race");

      const buildManifest = (
        sourceUnitId: SourceUnitId,
        streamKey: string,
        byteLength: number,
        digest: string,
      ) =>
        manifest({
          sourceUnitId,
          sharedProjectId: "service-shared-project",
          streamKey,
          range: { first: 0, last: 0 },
          origin: {
            _tag: "capture",
            environmentId,
            bindingId,
            localProjectId: projectId,
            threadId,
            linkGeneration: 1,
            policyRevision: 2,
          },
          sourceClass: "owner-input",
          gaps: [],
          masking: [],
          byteLength,
          contentDigest: digest,
          chunks: [{ index: 0, digest, byteLength }],
        });

      const maxManifest = buildManifest(maxSourceId, "stream-max", maxBytes.byteLength, maxDigest);
      const overManifest = buildManifest(
        overSourceId,
        "stream-over",
        overBytes.byteLength,
        overDigest,
      );
      const smallManifest = buildManifest(
        smallSourceId,
        "stream-small",
        smallBytes.byteLength,
        smallDigest,
      );
      const heldManifest = buildManifest(
        heldSourceId,
        "stream-held",
        smallBytes.byteLength,
        smallDigest,
      );

      let hydrateCalls = 0;
      let bindingCalls = 0;
      let bindingObserved: Deferred.Deferred<void> | null = null;
      let nextHydrateReply: () => Effect.Effect<HydrateResult> = () =>
        Effect.die("Unexpected hydrate call");

      const currentBinding = decodeBindingView({
        accountId,
        environmentId,
        bindingId,
        enabled: true,
        epoch: 1,
        head: 5,
        headChangeId: "service-change-5",
      });
      const layer = Service.layer.pipe(
        Layer.provideMerge(callerLayer),
        Layer.provideMerge(
          makeRelayLayer({
            connection: Effect.succeed(stamp),
            binding: () =>
              Effect.gen(function* () {
                bindingCalls += 1;
                const gate = bindingObserved;
                if (gate !== null) {
                  bindingObserved = null;
                  yield* Deferred.succeed(gate, undefined);
                }
                return currentBinding;
              }),
            hydrate: () => {
              hydrateCalls += 1;
              return nextHydrateReply();
            },
          }),
        ),
        Layer.provideMerge(Store.layer),
        Layer.provideMerge(Workers.layerReconciliation),
        Layer.provideMerge(makeProjectionStoreLayer(() => Effect.succeed(projection))),
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.provideMerge(
          Layer.succeed(
            ServerEnvironment.ServerEnvironmentIdentity,
            ServerEnvironment.ServerEnvironmentIdentity.of({
              getEnvironmentId: Effect.succeed(environmentId),
            }),
          ),
        ),
        Layer.provideMerge(Scanner.layer),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const store = yield* Store.SharedContextStore;
        const service = yield* Service.SharedContext;
        yield* store.writePartitions([
          {
            kind: "active",
            accountId,
            bindingId,
            epoch: null,
            cursor: null,
            lastChangeId: null,
            mode: "snapshot-needed",
          },
        ]);
        yield* store.applySyncPage({
          accountId,
          bindingId,
          through: { epoch, revision: revision(5), changeId: ChangeId.make("service-change-5") },
          mode: "current",
          replaceSnapshot: true,
          entities: [
            {
              key: entityKey({ _tag: "controls" }),
              changedAt: revision(1),
              entity: entity({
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
              }),
            },
            {
              key: entityKey({ _tag: "link", environmentId, localProjectId: projectId }),
              changedAt: revision(2),
              entity: entity({
                _tag: "link",
                link: {
                  environmentId,
                  localProjectId: projectId,
                  sharedProjectId: "service-shared-project",
                  generation: 1,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 2,
                },
              }),
            },
            {
              key: entityKey({ _tag: "source", sourceUnitId: maxSourceId }),
              changedAt: revision(5),
              entity: entity({ _tag: "source", manifest: maxManifest, maskedText: null }),
            },
            {
              key: entityKey({ _tag: "source", sourceUnitId: overSourceId }),
              changedAt: revision(5),
              entity: entity({ _tag: "source", manifest: overManifest, maskedText: null }),
            },
            {
              key: entityKey({ _tag: "source", sourceUnitId: smallSourceId }),
              changedAt: revision(5),
              entity: entity({ _tag: "source", manifest: smallManifest, maskedText: null }),
            },
            {
              key: entityKey({ _tag: "source", sourceUnitId: heldSourceId }),
              changedAt: revision(5),
              entity: entity({ _tag: "source", manifest: heldManifest, maskedText: null }),
            },
          ],
        });

        // Prime scoped cache view so LRU holds missing bodies before hydration.
        const initialFresh = yield* store.readFreshSnapshot({
          environmentId,
          localProjectId: projectId,
        });
        expect(initialFresh.kind).toBe("view");
        if (initialFresh.kind !== "view") return;
        const initialView = authorizeView(initialFresh.cache, {
          accountId,
          bindingId,
          caller: "thread",
          environmentId,
          localProjectId: projectId,
          audience: { kind: "private-thread", threadId },
          branch: null,
          explicitWorkScope: null,
        });
        expect(initialView.kind).toBe("view");
        if (initialView.kind !== "view") return;
        const initialMax = initialView.view.retrievalSources.find(
          (source) => source.manifest.sourceUnitId === maxSourceId,
        );
        const initialOver = initialView.view.retrievalSources.find(
          (source) => source.manifest.sourceUnitId === overSourceId,
        );
        expect(initialMax).toBeDefined();
        expect(initialOver).toBeDefined();
        expect(bodyStateOf(initialMax!)).toEqual({ kind: "missing" });
        expect(bodyStateOf(initialOver!)).toEqual({ kind: "too-large", byteLength: 262_145 });
        // Temporary absence (unavailable-source) stays distinct from permanent size limit (cocode-truncated).
        expect(initialView.view.gaps).toContainEqual({
          streamKey: "stream-max",
          range: { first: 0, last: 0 },
          reason: "unavailable-source",
        });
        expect(initialView.view.gaps).toContainEqual({
          streamKey: "stream-over",
          range: { first: 0, last: 0 },
          reason: "cocode-truncated",
          droppedBytes: 262_145,
        });

        // 262,145-byte source makes zero body hydrate calls on both sourceBody and retrieve.
        expect(yield* service.sourceBody({ projectId, sourceUnitId: overSourceId })).toEqual({
          kind: "too-large",
          byteLength: 262_145,
        });
        expect(hydrateCalls).toBe(0);
        const scope: McpInvocationScope = {
          environmentId,
          issuedAt: 0,
          client: undefined,
          requestNamespace: "hydrate-test",
          capabilities: new Set(["orchestration"]),
          thread: {
            threadId,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: "service-mcp-credential",
          },
        };
        const overRetrieved = yield* service.retrieve(scope, {
          kind: "source",
          sourceUnitId: overSourceId,
          range: null,
        });
        expect(overRetrieved).toEqual({ kind: "unavailable", reason: "body-too-large" });
        expect(hydrateCalls).toBe(0);

        const assertCursorUnchangedAndMissing = Effect.gen(function* () {
          const partitions = yield* store.readPartitions;
          expect(partitions).toEqual([
            {
              kind: "active",
              accountId,
              bindingId,
              epoch: 1,
              cursor: 5,
              lastChangeId: "service-change-5",
              mode: "current",
            },
          ]);
          const snap = yield* store.readFreshSnapshot({ environmentId, localProjectId: projectId });
          expect(snap.kind).toBe("view");
          if (snap.kind === "view") {
            expect(
              snap.cache.sources.find((source) => source.manifest.sourceUnitId === maxSourceId)
                ?.maskedText,
            ).toBeNull();
          }
        });

        // Bad reply 1: wrong text with unchanged manifest metadata (digest mismatch).
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: maxManifest,
                    maskedText: `z${maxText.slice(1)}`,
                  },
                },
              ],
            }),
          );
        expect(yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId })).toEqual({
          kind: "unavailable",
          reason: "stale",
        });
        yield* assertCursorUnchangedAndMissing;

        // Bad reply 2: wrong byte length with unchanged manifest metadata.
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: maxManifest,
                    maskedText: "short",
                  },
                },
              ],
            }),
          );
        expect(yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId })).toEqual({
          kind: "unavailable",
          reason: "stale",
        });
        yield* assertCursorUnchangedAndMissing;

        // Bad reply 3: newer response epoch.
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 5,
              epoch: 2,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: maxManifest,
                    maskedText: maxText,
                  },
                },
              ],
            }),
          );
        expect(yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId })).toEqual({
          kind: "unavailable",
          reason: "stale",
        });
        yield* assertCursorUnchangedAndMissing;

        // Bad reply 4: tombstone schedules background sync and reports deleted without moving cursor directly.
        const syncScheduled = yield* Deferred.make<void>();
        bindingObserved = syncScheduled;
        const bindingBeforeTombstone = bindingCalls;
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 6,
              epoch: 1,
              changeId: "service-change-6",
              entities: [
                {
                  changedAt: 6,
                  entity: {
                    _tag: "tombstone",
                    ref: { _tag: "source", sourceUnitId: maxSourceId },
                    changedAt: 6,
                  },
                },
              ],
            }),
          );
        expect(yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId })).toEqual({
          kind: "unavailable",
          reason: "deleted",
        });
        yield* Deferred.await(syncScheduled);
        expect(bindingCalls).toBeGreaterThan(bindingBeforeTombstone);
        yield* assertCursorUnchangedAndMissing;

        // Bad reply 5: maskedText: null leaves cache unchanged and reports temporary absence.
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: maxManifest,
                    maskedText: null,
                  },
                },
              ],
            }),
          );
        expect(yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId })).toEqual({
          kind: "unavailable",
          reason: "stale",
        });
        yield* assertCursorUnchangedAndMissing;

        // Valid 262,144-byte reply verifies digest/length, stores without moving cursor, and refreshes next scoped view.
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: maxManifest,
                    maskedText: maxText,
                  },
                },
              ],
            }),
          );
        const recovered = yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId });
        expect(recovered).toEqual({
          kind: "available",
          manifest: maxManifest,
          text: maxText,
        });
        const afterHydrateSnap = yield* store.readFreshSnapshot({
          environmentId,
          localProjectId: projectId,
        });
        expect(afterHydrateSnap.kind).toBe("view");
        if (afterHydrateSnap.kind === "view") {
          expect(afterHydrateSnap.partition.cursor).toBe(5);
          expect(
            afterHydrateSnap.cache.sources.find(
              (source) => source.manifest.sourceUnitId === maxSourceId,
            )?.maskedText,
          ).toBe(maxText);
        }
        const hydrateCountAfterRecovery = hydrateCalls;
        expect(yield* service.sourceBody({ projectId, sourceUnitId: maxSourceId })).toEqual({
          kind: "available",
          manifest: maxManifest,
          text: maxText,
        });
        expect(hydrateCalls).toBe(hydrateCountAfterRecovery);

        // Retrieve on-demand hydrates a missing small source and serves it directly.
        nextHydrateReply = () =>
          Effect.succeed(
            decodeHydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: smallManifest,
                    maskedText: smallText,
                  },
                },
              ],
            }),
          );
        const retrievedSmall = yield* service.retrieve(scope, {
          kind: "source",
          sourceUnitId: smallSourceId,
          range: null,
        });
        expect(retrievedSmall.kind).toBe("results");
        if (retrievedSmall.kind === "results") {
          expect(retrievedSmall.text).toContain(smallText);
        }

        // End-to-end held reply race: bump link generation while hydrate is in flight -> stale body discarded.
        const hydrateStarted = yield* Deferred.make<void>();
        const releaseHydrate = yield* Deferred.make<void>();
        nextHydrateReply = () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(hydrateStarted, undefined);
            yield* Deferred.await(releaseHydrate);
            return decodeHydrateResult({
              revision: 5,
              epoch: 1,
              changeId: "service-change-5",
              entities: [
                {
                  changedAt: 5,
                  entity: {
                    _tag: "source",
                    manifest: heldManifest,
                    maskedText: smallText,
                  },
                },
              ],
            });
          });
        const inFlight = yield* Effect.forkChild(
          service.sourceBody({ projectId, sourceUnitId: heldSourceId }),
        );
        yield* Deferred.await(hydrateStarted);
        yield* store.applySyncPage({
          accountId,
          bindingId,
          through: { epoch, revision: revision(6), changeId: ChangeId.make("service-change-6") },
          mode: "current",
          replaceSnapshot: false,
          entities: [
            {
              key: entityKey({ _tag: "link", environmentId, localProjectId: projectId }),
              changedAt: revision(6),
              entity: entity({
                _tag: "link",
                link: {
                  environmentId,
                  localProjectId: projectId,
                  sharedProjectId: "service-shared-project",
                  generation: 2,
                  state: "active",
                  captureEnabled: true,
                  captureChangedAt: 6,
                },
              }),
            },
          ],
        });
        yield* Deferred.succeed(releaseHydrate, undefined);
        expect(yield* Fiber.join(inFlight)).toEqual({ kind: "unavailable", reason: "stale" });
        const finalSnap = yield* store.readFreshSnapshot({
          environmentId,
          localProjectId: projectId,
        });
        expect(finalSnap.kind).toBe("view");
        if (finalSnap.kind === "view") {
          expect(
            finalSnap.cache.sources.find((source) => source.manifest.sourceUnitId === heldSourceId)
              ?.maskedText,
          ).toBeNull();
        }
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "enforces Topic default-branch authority and updates delivery context on relink [control:sco-s3-topic-authority-service]",
  () => {
    let currentBinding = binding;
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const foreignEnv = EnvironmentId.make("foreign-environment");
      const foreignThread = ThreadId.make("foreign-thread");
      const foreignTopic = entity({
        _tag: "record",
        record: {
          recordId: "foreign-topic-snap",
          revision: 1,
          changedAt: 3,
          author: { _tag: "routine", runId: "fixture-run", claimEpoch: 1 },
          body: {
            _tag: "working-snapshot",
            workScope: {
              workScopeId: "topic-foreign",
              sharedProjectId: "service-shared-project",
              environmentId: foreignEnv,
              threadId: foreignThread,
              branch: "feat/topic-auth",
              label: "Foreign topic",
            },
            summary: "Foreign branch snapshot body",
            covers: [],
            gaps: [],
            acceptedPlan: null,
          },
        },
      });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(3), changeId: ChangeId.make("service-change-3") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "record", recordId: RecordId.make("foreign-topic-snap") }),
            changedAt: revision(3),
            entity: foreignTopic,
          },
        ],
      });
      currentBinding = {
        ...binding,
        head: revision(3),
        headChangeId: ChangeId.make("service-change-3"),
      };

      // Missing defaultBranch refuses automatic foreign branch attachment.
      const withoutDefault = yield* service.prepareTurnContext({
        ...request,
        branch: "feat/topic-auth",
        defaultBranch: null,
      });
      expect(withoutDefault.kind).toBe("deliver");
      if (withoutDefault.kind !== "deliver") return;
      expect(withoutDefault.text).toContain('"reason":"shared-branch"');
      expect(withoutDefault.text).not.toContain("Foreign branch snapshot body");
      yield* service.recordDelivery({ kind: "sent", deliveryId: withoutDefault.deliveryId });

      // Providing a proven non-default branch changes the resolved Topic and delivery context.
      const withDefault = yield* service.prepareTurnContext({
        ...request,
        branch: "feat/topic-auth",
        defaultBranch: "main",
      });
      expect(withDefault.kind).toBe("deliver");
      if (withDefault.kind !== "deliver") return;
      expect(withDefault.text).toContain('"via":"exact-branch"');
      expect(withDefault.text).toContain("Foreign branch snapshot body");
      yield* service.recordDelivery({ kind: "sent", deliveryId: withDefault.deliveryId });

      // Relinking to a new shared project before dispatch updates contextKey and prevents old Topic leak.
      const newProjectCorrection = entity({
        _tag: "record",
        record: {
          recordId: "relinked-correction",
          revision: 1,
          changedAt: 4,
          author: { _tag: "user", accountId },
          body: {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "relinked-shared-project" },
            statement: "Relinked project rule.",
            supersedes: null,
          },
        },
      });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(4), changeId: ChangeId.make("service-change-4") },
        mode: "current",
        replaceSnapshot: false,
        entities: [
          {
            key: entityKey({ _tag: "link", environmentId, localProjectId: projectId }),
            changedAt: revision(4),
            entity: entity({
              _tag: "link",
              link: {
                environmentId,
                localProjectId: projectId,
                sharedProjectId: "relinked-shared-project",
                generation: 2,
                state: "active",
                captureEnabled: true,
                captureChangedAt: 4,
              },
            }),
          },
          {
            key: entityKey({ _tag: "record", recordId: RecordId.make("relinked-correction") }),
            changedAt: revision(4),
            entity: newProjectCorrection,
          },
        ],
      });
      currentBinding = {
        ...binding,
        head: revision(4),
        headChangeId: ChangeId.make("service-change-4"),
      };
      const afterRelink = yield* service.prepareTurnContext({
        ...request,
        currentRequestText: "What is the relinked project rule?",
        branch: "feat/topic-auth",
        defaultBranch: "main",
      });
      expect(afterRelink.kind).toBe("deliver");
      if (afterRelink.kind !== "deliver") return;
      expect(afterRelink.text).toContain('"relinked-shared-project"');
      expect(afterRelink.text).toContain("Relinked project rule.");
      expect(afterRelink.text).not.toContain("Foreign branch snapshot body");
      expect(afterRelink.text).not.toContain("Use pnpm for this project.");
    }).pipe(Effect.provide(serviceLayer(Effect.sync(() => currentBinding))));
  },
);

it.effect(
  "isolates retrieval from turn delivery, enforces monotonic stale reset barriers, and emits zero echo captures across all newly enabled providers [control:sco-s3-delivery-reset-race]",
  () => {
    const echoCaptures: Array<SourceCapture.SourceObservation> = [];
    const captureProbe = Layer.succeed(SourceCapture.SourceCapture, {
      record: (observation) =>
        Effect.sync(() => {
          echoCaptures.push(observation);
          return { kind: "captured", units: 1 } as const;
        }),
    });
    const scope: McpInvocationScope = {
      environmentId,
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
      requestNamespace: "delivery-reset-race",
      client: undefined,
      thread: {
        threadId,
        providerSessionId: "service-mcp-credential",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    };
    return Effect.gen(function* () {
      const store = yield* initialize;
      const service = yield* Service.SharedContext;
      const sql = yield* SqlClient.SqlClient;

      for (const driver of ["pi", "muse", "fx", "acpRegistry"]) {
        const turnRequest: Service.TurnContextRequest = {
          ...request,
          driver: ProviderDriverKind.make(driver),
        };
        const first = yield* service.prepareTurnContext(turnRequest);
        expect(first.kind).toBe("deliver");
        if (first.kind !== "deliver") return;

        // Retrieval writes its own channel and produces zero echo captures.
        const retrieved = yield* service.retrieve(scope, {
          kind: "record",
          ref: { recordId: RecordId.make("service-correction"), revision: recordRevision(1) },
        });
        expect(retrieved.kind).toBe("results");
        expect(echoCaptures).toEqual([]);

        // Provider reset occurs BEFORE the delayed 'sent' callback for `first` arrives.
        yield* service.recordDelivery({ kind: "provider-reset", threadId });
        yield* service.recordDelivery({ kind: "sent", deliveryId: first.deliveryId });

        // The stale barrier must stay terminal: `first` cannot flip back to 'delivered'.
        const firstRow = yield* store.readDelivery({ accountId, deliveryId: first.deliveryId });
        expect(firstRow?.state).toBe("stale");

        // Next ordinary turn gets a fresh brief at the first post-reset boundary.
        const postReset = yield* service.prepareTurnContext(turnRequest);
        expect(postReset.kind).toBe("deliver");
        if (postReset.kind !== "deliver") return;
        expect(postReset.deliveryId).not.toBe(first.deliveryId);
        yield* service.recordDelivery({ kind: "sent", deliveryId: postReset.deliveryId });

        // A retrieval after `postReset` must NOT break dedup for the following turn.
        const secondRetrieved = yield* service.retrieve(scope, {
          kind: "search",
          text: "pnpm",
          limit: 5,
        });
        expect(secondRetrieved.kind).toBe("results");
        expect(echoCaptures).toEqual([]);

        // Second post-reset turn deduplicates once cleanly.
        expect(yield* service.prepareTurnContext(turnRequest)).toEqual({
          kind: "none",
          reason: "already-delivered",
        });

        // A subsequent provider reset invalidates `postReset` even though `secondRetrieved` is newer.
        yield* service.recordDelivery({ kind: "provider-reset", threadId });
        const postSecondReset = yield* service.prepareTurnContext(turnRequest);
        expect(postSecondReset.kind).toBe("deliver");
      }

      // Verify SQLite uses the partial sent-context index for turn dedup lookups.
      const plan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT record_json FROM shared_context_deliveries
        WHERE account_id = ${accountId}
          AND thread_id = ${threadId}
          AND json_extract(record_json, '$.contextKey') = 'k'
          AND json_extract(record_json, '$.state') IN ('delivered', 'stale')
        ORDER BY sequence DESC LIMIT 1`;
      expect(
        plan.some((row) => row.detail.includes("shared_context_deliveries_sent_context")),
      ).toBe(true);

      // Displayed source citation stays bound to original source A and never retargets to colliding source B after A is deleted.
      const srcAId = SourceUnitId.make("abcdef0123450001");
      const srcBId = SourceUnitId.make("abcdef0123450002");
      const srcAManifest = manifest({
        sourceUnitId: srcAId,
        sharedProjectId: "service-shared-project",
        streamKey: "stream-src-a",
        range: { first: 0, last: 0 },
        origin: {
          _tag: "capture",
          environmentId,
          bindingId,
          localProjectId: projectId,
          threadId,
          linkGeneration: 1,
          policyRevision: 3,
        },
        sourceClass: "owner-input",
        gaps: [],
        masking: [],
        byteLength: 10,
        contentDigest: "a".repeat(64),
        chunks: [{ index: 0, digest: "a".repeat(64), byteLength: 10 }],
      });
      const srcBManifest = manifest({
        sourceUnitId: srcBId,
        sharedProjectId: "service-shared-project",
        streamKey: "stream-src-b",
        range: { first: 0, last: 0 },
        origin: {
          _tag: "capture",
          environmentId,
          bindingId,
          localProjectId: projectId,
          threadId,
          linkGeneration: 1,
          policyRevision: 4,
        },
        sourceClass: "owner-input",
        gaps: [],
        masking: [],
        byteLength: 10,
        contentDigest: "b".repeat(64),
        chunks: [{ index: 0, digest: "b".repeat(64), byteLength: 10 }],
      });
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(3), changeId: ChangeId.make("change-src-a") },
        entities: [
          {
            key: entityKey({ _tag: "source", sourceUnitId: srcAId }),
            changedAt: revision(3),
            entity: entity({ _tag: "source", manifest: srcAManifest, maskedText: "Original A" }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      const withSrcA = yield* service.prepareTurnContext({
        ...request,
        driver: ProviderDriverKind.make("codex"),
      });
      expect(withSrcA.kind).toBe("deliver");
      if (withSrcA.kind !== "deliver") return;
      expect(withSrcA.text).toContain("[src:abcdef012345]");
      yield* service.recordDelivery({ kind: "sent", deliveryId: withSrcA.deliveryId });

      // Delete source A (tombstone) and add colliding source B sharing the 12-char prefix.
      yield* store.applySyncPage({
        accountId,
        bindingId,
        through: { epoch, revision: revision(4), changeId: ChangeId.make("change-src-b") },
        entities: [
          {
            key: entityKey({ _tag: "source", sourceUnitId: srcAId }),
            changedAt: revision(4),
            entity: entity({
              _tag: "tombstone",
              ref: { _tag: "source", sourceUnitId: srcAId },
              changedAt: 4,
            }),
          },
          {
            key: entityKey({ _tag: "source", sourceUnitId: srcBId }),
            changedAt: revision(4),
            entity: entity({ _tag: "source", manifest: srcBManifest, maskedText: "Colliding B" }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      // Old displayed citation src:abcdef012345 must report deleted and NEVER return Colliding B.
      expect(
        yield* service.retrieve(scope, {
          kind: "source",
          sourceUnitId: SourceUnitId.make("src:abcdef012345"),
          range: null,
        }),
      ).toEqual({ kind: "unavailable", reason: "deleted" });
      // Full exact ID for B still resolves directly to B.
      const exactB = yield* service.retrieve(scope, {
        kind: "source",
        sourceUnitId: srcBId,
        range: null,
      });
      expect(exactB.kind).toBe("results");
      if (exactB.kind === "results") expect(exactB.text).toContain("Colliding B");
    }).pipe(
      Effect.provide(serviceLayer(Effect.succeed(binding)).pipe(Layer.provide(captureProbe))),
    );
  },
);
