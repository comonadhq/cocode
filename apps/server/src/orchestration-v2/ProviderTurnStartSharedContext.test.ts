import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, vi } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import {
  OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
} from "@cocode/contracts/orchestrationV2";
import type { Project } from "@cocode/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import * as IdAllocator from "@cocode/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SharedContext from "../sharedContext/SharedContext.ts";
import * as SharedContextRuntime from "../sharedContext/runtimeLayer.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import {
  layerThreadWorktreeRestore,
  ThreadWorktreeRestore,
} from "../workspace/restoreMissingWorktree.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import { withInlineContext } from "./ContextHandoffDelivery.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const isDomainEvent = Schema.is(OrchestrationV2DomainEvent);

const testProject = (id: ProjectId, workspaceRoot: string): Project => ({
  id,
  title: id,
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-17T12:00:00.000Z",
  updatedAt: "2026-11-17T12:00:00.000Z",
  deletedAt: null,
});

const layerConfig = ServerConfig.layerTest("/tmp/cocode-home", "/tmp/cocode-home").pipe(
  Layer.provide(
    Layer.merge(Path.layer, FileSystem.layerNoop({ makeDirectory: () => Effect.void })),
  ),
);

function makeSharedContextHarness(input: {
  readonly text: string;
  readonly freshContext?: boolean;
  readonly previousNativeSession?: boolean;
  readonly previousMessages?: ReadonlyArray<string>;
  readonly sideChat?: boolean;
  readonly sharedContext: Partial<SharedContext.SharedContext["Service"]>;
}) {
  const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
  const threadId = ThreadId.make("thread-shared-context-turn-start");
  const parentThreadId = ThreadId.make("side-chat-parent");
  const runId = RunId.make("run-shared-context-turn-start");
  const rootNodeId = NodeId.make("root-shared-context-turn-start");
  const attemptId = RunAttemptId.make("attempt-shared-context-turn-start");
  const providerThreadId = ProviderThreadId.make("new-provider-thread");
  const providerSessionId = ProviderSessionId.make("new-provider-session");
  const oldProviderThreadId = ProviderThreadId.make("existing-native-provider-thread");
  const oldInstanceId = ProviderInstanceId.make("antigravity-personal");
  const newInstanceId = ProviderInstanceId.make("codex-personal");
  const checkpointScopeId = CheckpointScopeId.make("scope-shared-context-turn-start");
  const messageId = MessageId.make("message-shared-context-turn-start");
  const run: OrchestrationV2ThreadProjection["runs"][number] = {
    id: runId,
    threadId,
    ordinal: 2,
    providerInstanceId: newInstanceId,
    modelSelection: { instanceId: newInstanceId, model: "gpt-5.4" },
    providerThreadId,
    userMessageId: messageId,
    rootNodeId,
    activeAttemptId: attemptId,
    status: "starting",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.freshContext === true ? { freshContext: true } : {}),
  };
  const providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] = {
    id: providerThreadId,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: newInstanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "not_loaded",
    firstRunOrdinal: 2,
    lastRunOrdinal: 2,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const message: OrchestrationV2ThreadProjection["messages"][number] = {
    id: messageId,
    threadId,
    runId,
    nodeId: rootNodeId,
    role: "user",
    text: input.text,
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
  };
  let projection: OrchestrationV2ThreadProjection = {
    thread: {
      id: threadId,
      activeProviderThreadId: providerThreadId,
      projectId: ProjectId.make("project-shared-context-turn-start"),
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: input.sideChat
        ? {
            parentThreadId,
            relationshipToParent: "fork",
            rootThreadId: parentThreadId,
            sideChat: true,
          }
        : { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    } as OrchestrationV2ThreadProjection["thread"],
    runs: [
      ...(input.previousNativeSession
        ? [
            {
              ...run,
              id: RunId.make("previous-native-run"),
              ordinal: 1,
              status: "completed" as const,
              providerInstanceId: oldInstanceId,
              providerThreadId: oldProviderThreadId,
            },
          ]
        : []),
      run,
    ],
    attempts: [
      {
        id: attemptId,
        runId,
        rootNodeId,
        attemptOrdinal: 1,
        providerInstanceId: newInstanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    ],
    nodes: [
      {
        id: rootNodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId,
        startedAt: null,
        completedAt: null,
      },
    ],
    providerThreads: [
      ...(input.previousNativeSession
        ? [
            {
              ...providerThread,
              id: oldProviderThreadId,
              providerInstanceId: oldInstanceId,
              driver: ProviderDriverKind.make("antigravity"),
              lastRunOrdinal: 1,
              nativeThreadRef: {
                driver: ProviderDriverKind.make("antigravity"),
                nativeId: "existing-session",
                strength: "strong" as const,
              },
            },
          ]
        : []),
      providerThread,
    ],
    messages: [
      ...(input.previousMessages ?? []).map((text, index) => ({
        ...message,
        id: MessageId.make(`previous-message-${index}`),
        text,
      })),
      message,
    ],
    checkpointScopes: [
      {
        id: checkpointScopeId,
        threadId,
        runId,
        nodeId: rootNodeId,
        parentScopeId: null,
        providerThreadId,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/tmp/shared-context-turn-start",
        createdAt: now,
      },
    ],
    providerSessions: [],
    providerTurns: [],
    contextHandoffs: input.sideChat
      ? [
          {
            id: ContextHandoffId.make("side-chat-context"),
            transferId: ContextTransferId.make("side-chat-fork"),
            threadId,
            targetRunId: runId,
            fromProviderThreadIds: [],
            toProviderThreadId: providerThreadId,
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "manual_context",
            status: "ready",
            summaryMessageId: null,
            summaryText: "SIDE_CHAT_CONTEXT",
            createdByProviderInstanceId: null,
            createdAt: now,
            updatedAt: now,
          },
        ]
      : [],
    contextTransfers: [],
    turnItems: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    subagents: [],
    plans: [],
    checkpoints: [],
    updatedAt: now,
  };

  const providerSession = {
    id: providerSessionId,
    driver: providerThread.driver,
    providerInstanceId: newInstanceId,
    status: "ready" as const,
    cwd: "/tmp/shared-context-turn-start",
    model: null,
    capabilities: CodexProviderCapabilities,
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  const sideChatThread = {
    ...providerThread,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: "side-chat-native",
      strength: "strong" as const,
    },
  };
  const startTurn = vi.fn((_turn: ProviderAdapter.ProviderAdapterTurnInput) => Effect.void);
  const sideChatSession = {
    driver: providerThread.driver,
    providerSession,
    ensureThread: () => Effect.succeed(sideChatThread),
    resumeThread: () => Effect.succeed(sideChatThread),
    forkThread: () => Effect.succeed(sideChatThread),
    startTurn,
  };
  let allocatedPositionCount = 0;

  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "cocode-turn-start-sc-",
    name: "turn-start-sc",
    settings: { backgroundCompactionEnabled: false },
  });
  const layerSharedContext = Layer.effect(
    SharedContext.SharedContext,
    Effect.map(SharedContext.SharedContext, (base) =>
      SharedContext.SharedContext.of({ ...base, ...input.sharedContext }),
    ),
  ).pipe(
    Layer.provide(
      SharedContextRuntime.layer.pipe(
        Layer.provide(TextGenerators.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
    Layer.provide(layerBase),
  );
  const layer = Layer.fresh(ProviderTurnStart.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        BackgroundCompactionService.layer,
        DelegateLaunches.layer,
        Layer.effect(
          ProjectStore.ProjectStoreV2,
          Effect.map(ProjectStore.ProjectStoreV2, (base) =>
            ProjectStore.ProjectStoreV2.of({
              ...base,
              get: (id) => {
                const shell = testProject(id, "/tmp/shared-context-turn-start");
                return Effect.succeedSome({
                  projectId: shell.id,
                  title: shell.title,
                  hasCustomTitle: false,
                  workspaceRoot: shell.workspaceRoot,
                  defaultModelSelection: shell.defaultModelSelection,
                  defaultThreadEnvMode: shell.defaultThreadEnvMode ?? null,
                  autoPull: shell.autoPull ?? false,
                  faviconPath: shell.faviconPath ?? null,
                  projectIcon: shell.projectIcon ?? null,
                  scripts: shell.scripts,
                  trackedFolders: [],
                  pinnedAt: shell.pinnedAt ?? null,
                  archivedAt: shell.archivedAt ?? null,
                  createdAt: shell.createdAt,
                  updatedAt: shell.updatedAt,
                  deletedAt: null,
                });
              },
            }),
          ),
        ).pipe(Layer.provide(layerBase)),
        layerSharedContext,
        Layer.effect(
          ContextHandoffService.ContextHandoffServiceV2,
          Effect.map(ContextHandoffService.ContextHandoffServiceV2, (base) =>
            ContextHandoffService.ContextHandoffServiceV2.of({
              ...base,
              prepareProviderHandoff: () => Effect.die("unexpected handoff preparation"),
            }),
          ),
        ).pipe(Layer.provide(ContextHandoffService.layer), Layer.provide(layerBase)),
        Layer.effect(
          EventSink.EventSinkV2,
          Effect.map(EventSink.EventSinkV2, (base) =>
            EventSink.EventSinkV2.of({
              ...base,
              writeIfRunCurrent: ({ events: incoming, activeAttemptId, expectedStatus }) =>
                Effect.sync(() => {
                  const current = projection.runs.find((candidate) => candidate.id === runId);
                  const committed =
                    current !== undefined &&
                    current.activeAttemptId === activeAttemptId &&
                    current.status === expectedStatus;
                  if (committed) {
                    for (const event of incoming) {
                      expect(isDomainEvent(event)).toBe(true);
                      projection = ProjectionStore.applyToProjection(projection, event);
                    }
                  }
                  return { committed, storedEvents: [] };
                }),
              write: ({ events: incoming }) =>
                Effect.sync(() => {
                  for (const event of incoming) {
                    projection = ProjectionStore.applyToProjection(projection, event);
                  }
                  return [];
                }),
            }),
          ),
        ).pipe(Layer.provide(layerBase)),
        IdAllocator.layer,
        Layer.effect(
          TurnItemPositionStore.TurnItemPositionStoreV2,
          Effect.map(TurnItemPositionStore.TurnItemPositionStoreV2, (base) =>
            TurnItemPositionStore.TurnItemPositionStoreV2.of({
              ...base,
              allocate: () => Effect.sync(() => allocatedPositionCount++),
            }),
          ),
        ).pipe(Layer.provide(TurnItemPositionStore.layer), Layer.provide(layerBase)),
        Layer.succeed(
          ProjectSetupScriptRunner.ProjectSetupScriptRunner,
          ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
            runForThread: () => Effect.succeed({ status: "no-script" }),
          }),
        ),
        Layer.effect(
          ThreadWorktreeRestore,
          Effect.map(ThreadWorktreeRestore, (base) =>
            ThreadWorktreeRestore.of({
              ...base,
              pendingSetup: () => Effect.undefined,
            }),
          ),
        ).pipe(Layer.provide(layerThreadWorktreeRestore), Layer.provide(layerBase)),
        layerConfig,
        ServerSettings.layerTest({ backgroundCompactionEnabled: false }),
        layerNoTaskFolders,
        FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
        Layer.effect(
          GitWorkflow.GitWorkflowService,
          Effect.map(GitWorkflow.GitWorkflowService, (base) =>
            GitWorkflow.GitWorkflowService.of({
              ...base,
              repositoryRoot: () => Effect.succeed(null),
            }),
          ),
        ).pipe(Layer.provide(layerBase)),
        Layer.effect(
          ProjectService.ProjectService,
          Effect.map(ProjectService.ProjectService, (base) =>
            ProjectService.ProjectService.of({
              ...base,
              getById: (id) =>
                Effect.succeedSome(testProject(id, "/tmp/shared-context-turn-start")),
            }),
          ),
        ).pipe(Layer.provide(layerBase)),
        Layer.effect(
          ProjectionStore.ProjectionStoreV2,
          Effect.map(ProjectionStore.ProjectionStoreV2, (base) =>
            ProjectionStore.ProjectionStoreV2.of({
              ...base,
              getThreadRecords: () => Effect.succeed(projection),
              getTurnStartContext: () =>
                Effect.succeed({
                  ...projection,
                  omittedCompletedRuns: false,
                  routableSubagents: [],
                  hasConversation: projection.messages.some(
                    (m) =>
                      m.role === "user" &&
                      (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
                  ),
                }),
              getTurnItem: () => Effect.succeed(null),
              getRun: (_threadId, id) =>
                Effect.succeed(projection.runs.find((candidate) => candidate.id === id)),
              getInheritedBackgroundTurnItems: () => Effect.succeed([]),
              getThread: () => Effect.succeed(projection.thread),
              getTurnStartHistory: () => Effect.succeed([]),
            }),
          ),
        ).pipe(Layer.provide(layerBase)),
        Layer.effect(
          ProviderSessionManager.ProviderSessionManagerV2,
          Effect.map(ProviderSessionManager.ProviderSessionManagerV2, (base) =>
            ProviderSessionManager.ProviderSessionManagerV2.of({
              ...base,
              open: () => Effect.succeed(sideChatSession as never),
              get: () => Effect.succeedNone,
            }),
          ),
        ).pipe(Layer.provide(layerBase)),
        Layer.effect(
          ProviderAuthService.ProviderAuthService,
          Effect.map(ProviderAuthService.ProviderAuthService, (base) =>
            ProviderAuthService.ProviderAuthService.of({
              ...base,
              tryHandlePromptCommand: () => Effect.succeed(false),
            }),
          ),
        ).pipe(Layer.provide(ProviderAuthService.layer), Layer.provide(layerBase)),
        Layer.succeed(
          RunExecutionService.RunExecutionServiceV2,
          RunExecutionService.RunExecutionServiceV2.of({
            startRootRun: (runInput) =>
              runInput.session.startTurn(runInput as never).pipe(Effect.orDie),
            forkBaseline: () => Effect.succeed(Effect.void),
          }),
        ),
        Layer.succeed(
          RuntimePolicy.RuntimePolicyV2,
          RuntimePolicy.RuntimePolicyV2.of({
            resolve: ({ thread }) =>
              Effect.succeed({
                cwd: thread.worktreePath ?? "/tmp/shared-context-turn-start",
                runtimeMode: thread.runtimeMode,
                interactionMode: thread.interactionMode,
              }),
          }),
        ),
      ).pipe(
        Layer.provideMerge(
          Layer.mergeAll(Path.layer, NodeCrypto.layer, ProviderInstanceRegistry.layerEmpty),
        ),
      ),
    ),
  );

  return {
    startTurn,
    start: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({ threadId, runId });
    }).pipe(Effect.provide(layer)),
  };
}

effectIt.effect.each([false, true])(
  "adds opt-in shared history after allowed context with freshContext=%s [control:sc-brief-session-and-switch] [control:sc-refresh-receipts] [control:int-fresh-shared-context]",
  (freshContext) => {
    const events: string[] = [];
    const requests: SharedContext.TurnContextRequest[] = [];
    const deliveryId = SharedContext.DeliveryId.make("provider-shared-delivery");
    const brief = "Shared context: historical data.\nCafé fixture memory.";
    const harness = makeSharedContextHarness({
      text: "Continue the task",
      ...(freshContext
        ? {
            freshContext: true,
            previousNativeSession: true,
            previousMessages: ["EARLIER_THREAD_CONTEXT"],
          }
        : { sideChat: true }),
      sharedContext: {
        prepareTurnContext: (request) =>
          Effect.sync(() => {
            requests.push(request);
            return { kind: "deliver", deliveryId, text: brief, delivered: [] };
          }),
        recordDelivery: (event) =>
          Effect.sync(() => {
            events.push(event.kind);
          }),
      },
    });
    harness.startTurn.mockImplementation(() =>
      Effect.sync(() => {
        events.push("provider-accepted");
      }),
    );
    return Effect.gen(function* () {
      yield* harness.start;
      expect(harness.startTurn.mock.calls.map(([turn]) => turn.message.text)).toEqual([
        withInlineContext(
          freshContext ? brief : `SIDE_CHAT_CONTEXT\n\n${brief}`,
          "Continue the task",
        ),
      ]);
      expect(events).toEqual(["provider-accepted", "sent"]);
      expect(
        requests.map((request) => ({
          turnKind: request.turnKind,
          currentRequestText: request.currentRequestText,
          runId: request.runId,
          audience: request.audience.kind,
          reservedBytes: request.reservedBytes,
          driver: request.driver,
        })),
      ).toEqual([
        {
          turnKind: "ordinary",
          currentRequestText: "Continue the task",
          runId: "run-shared-context-turn-start",
          audience: "private-thread",
          reservedBytes: expect.any(Number),
          driver: "codex",
        },
      ]);
      expect(requests[0]?.reservedBytes).toBeGreaterThan(
        new TextEncoder().encode(freshContext ? "" : "SIDE_CHAT_CONTEXT").length,
      );
    });
  },
);

effectIt.effect(
  "withholds a shared envelope that exceeds the combined byte budget [control:sc-budget-total-envelope]",
  () => {
    const events: SharedContext.DeliveryEvent[] = [];
    const deliveryId = SharedContext.DeliveryId.make("provider-oversize-delivery");
    const harness = makeSharedContextHarness({
      text: "Continue the task",
      sideChat: true,
      sharedContext: {
        prepareTurnContext: () =>
          Effect.succeed({ kind: "deliver", deliveryId, text: "é🧠".repeat(8_000), delivered: [] }),
        recordDelivery: (event) =>
          Effect.sync(() => {
            events.push(event);
          }),
      },
    });
    return Effect.gen(function* () {
      yield* harness.start;
      expect(harness.startTurn.mock.calls.map(([turn]) => turn.message.text)).toEqual([
        withInlineContext("SIDE_CHAT_CONTEXT", "Continue the task"),
      ]);
      expect(events).toEqual([{ kind: "budget-refused", deliveryId }]);
    });
  },
);
