import * as DocumentText from "../provider/DocumentText.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EnvironmentId,
  EventId,
  MessageId,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpFailure,
  NodeId,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ThreadGroup,
  TurnItemId,
} from "@cocode/contracts";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { deliverLaunchNotice } from "./toolkits/project/launchNotice.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { makeSubagentChildThread } from "@cocode/provider-core/server/subagentProjection";
import * as ThreadForkService from "../orchestration-v2/ThreadForkService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as SpawnGroup from "./spawnGroup.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";

// A linked environment's session drives this one's real orchestrator through
// its real CoCode tools. What the link starts carries its origin, and the link
// changes only that.

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project:link-origin");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for these commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "link-origin" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, threadGroupsEnabled: true },
  ),
);
const layerOrchestration = ThreadManagement.layer.pipe(
  Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
);

const layerLaunches = Layer.effect(
  ThreadLaunch.ThreadLaunchService,
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    return ThreadLaunch.ThreadLaunchService.of({
      launch: (input: ThreadLaunch.ThreadLaunchInput) =>
        threads
          .dispatch({
            type: "thread.create",
            commandId: input.commandId,
            threadId: input.threadId!,
            projectId: input.projectId,
            title: input.title,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            branch: null,
            worktreePath: null,
            ...(input.initialMessage?.messageId === undefined
              ? {}
              : {
                  initialMessage: {
                    ...input.initialMessage,
                    messageId: input.initialMessage.messageId,
                    workspaceStrategy: { type: "root" as const },
                  },
                }),
            ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
            ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
            createdBy: input.createdBy,
            creationSource: input.creationSource,
          })
          .pipe(
            Effect.flatMap(() => threads.getThreadProjection(input.threadId!)),
            Effect.map((projection) => ({
              threadId: input.threadId!,
              projection,
              resumed: false,
            })),
            Effect.orDie,
          ),
    } as unknown as ThreadLaunch.ThreadLaunchService["Service"]);
  }),
);

const layerTools = Layer.mergeAll(
  McpHttpServer.layerOrchestratorToolkit,
  McpHttpServer.layerThreadToolkit.pipe(Layer.provide(Layer.mock(ThreadHandoff.ThreadHandoff)({}))),
  McpHttpServer.layerProjectRegistration,
).pipe(
  Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(layerLaunches),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  ),
  Layer.provide(
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
      list: () => Effect.succeed([]),
    }),
  ),
  Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
  Layer.provide(
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({
                id,
                title: "cocode",
                workspaceRoot: "/p/cocode",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              })
            : Option.none(),
        ),
      create: (input) =>
        Effect.succeed({
          id: input.projectId,
          title: input.title,
          workspaceRoot: input.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-18T00:00:00.000Z",
          updatedAt: "2026-10-18T00:00:00.000Z",
          deletedAt: null,
        }),
      update: (input) =>
        Effect.succeed({
          id: input.projectId,
          title: input.title ?? "Untitled",
          workspaceRoot: "/p/cocode",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-18T00:00:00.000Z",
          updatedAt: "2026-10-18T00:00:00.000Z",
          deletedAt: null,
        }),
    }),
  ),
  Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
  Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
  Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
  Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
  Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
  Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
  Layer.provide(
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/p" }),
  ),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
      cloneRepository: (input) =>
        Effect.succeed({
          cwd: input.destinationPath,
          remoteUrl: "https://github.com/pingdotgg/t3code.git",
          repository: null,
        }),
    }),
  ),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "cocode-link-origin-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
  Layer.provide(NodeServices.layer),
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "link-origin", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "link-origin", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const clientScope = (
  sessionId: string,
  linked: boolean,
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:box"),
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: { sessionId, label: `CoCode · ${sessionId}`, access, linked },
  capabilities: new Set(["orchestration", "worktree", "pull-requests"]),
  issuedAt: 0,
});
const laptop = clientScope("laptop", true, "auto");
const desk = clientScope("desk", true, "auto");
const trusted = clientScope("trusted", true, "full-access");
const claudeCode = clientScope("claude-code", false, "full-access");

const call = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const decodeThreadList = Schema.decodeUnknownSync(OrchestratorMcpThreadListResult);

const failureCode = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text"
    ? (JSON.parse(text.text) as { code: string }).code
    : undefined;
};

const launch = (
  scope: McpInvocationContext.McpInvocationScope,
  title: string,
  extra: Record<string, unknown> = {},
) =>
  call(scope, "cocode_thread_launch", {
    projectId,
    title,
    modelSelection: { instanceId, model: "gpt-5" },
    ...extra,
  }).pipe(
    Effect.map((result) => {
      assert.equal(result.isError, false, JSON.stringify(result.content));
      return (result.structuredContent as { threadId: ThreadId }).threadId;
    }),
  );

const usersOwnThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make("thread:users-own");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:users-own"),
    threadId,
    projectId,
    title: "The user's own",
    modelSelection: { instanceId, model: "gpt-5" },
    // Within an `auto` link's modes, so only the fence decides.
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

const noticeCaller = (parent: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: claudeCode.environmentId,
  requestNamespace: "session:notice-owner",
  thread: { threadId: parent, providerSessionId: "session", providerInstanceId: instanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

it.layer(Layer.provideMerge(layerTools, layerOrchestration))("work a link starts", (it) => {
  it.effect(
    "[control:sync-notice] only a requested first run wakes its caller once after a launch replay",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const parent = yield* launch(claudeCode, "Notice owner");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("notice:parent"),
          messageId: MessageId.make("message:notice:parent"),
          threadId: parent,
          createdBy: "user",
          creationSource: "web",
          text: "Launch two workers.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        const caller = noticeCaller(parent);
        const stop = Effect.fn("test.stopLaunch")(function* (threadId: ThreadId) {
          const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
          if (!first) throw new Error("Missing initial run");
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make(`stop:${threadId}`),
            threadId,
            runId: first.id,
          });
        });
        const before = yield* orchestrator.getThreadEventSequence(parent);
        const quiet = yield* launch(caller, "No notice", { message: "Inspect files" });
        yield* stop(quiet);
        const request = {
          clientRequestId: "notify-once",
          message: "Inspect tests",
          notifyOnCompletion: true,
        };
        const child = yield* launch(caller, "Notice", request);
        assert.equal(yield* launch(caller, "Notice", request), child);
        yield* stop(child);
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId: parent,
            afterSequence: before,
            eventType: "message.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "message.updated" &&
                event.payload.notification?.source.kind === "system",
            ),
            Stream.runHead,
          );
        const projection = yield* orchestrator.getThreadProjection(parent);
        const notices = projection.messages.filter(
          (message) => message.notification?.source.kind === "system",
        );
        assert.deepEqual(
          notices.map((message) => message.notification?.outcome),
          ["cancelled"],
        );
        assert.include(notices[0]?.text ?? "", child);
        assert.notInclude(notices[0]?.text ?? "", quiet);
        assert.equal(
          projection.runs.filter((run) => run.userMessageId === notices[0]?.id).length,
          1,
        );
      }),
  );

  it.effect(
    "[control:sync-notice-peer] keeps a remote notice tied to its run and discards failed or abandoned waits",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const callerId = yield* launch(claudeCode, "Remote notice owner");
        const environmentId = EnvironmentId.make("remote:host");
        const threadId = ThreadId.make("remote:child");
        const runId = RunId.make("run:first");
        const request = { callerId, projectId, environmentId, threadId, runId, link: undefined };
        const caller = noticeCaller(callerId);
        const result = { threadId, runId, status: "completed", timedOut: false } as const;
        const deliver = (
          waitForThread: PeerForwarding.PeerForwarding["Service"]["waitForThread"],
        ) =>
          deliverLaunchNotice(request).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
            Effect.provide(Layer.mock(PeerForwarding.PeerForwarding)({ waitForThread })),
          );
        const messages = orchestrator
          .getThreadProjection(callerId)
          .pipe(
            Effect.map((projection) =>
              projection.messages.map((message) => message.notification?.outcome),
            ),
          );
        const lost = new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Link lost",
        });
        assert.equal(yield* deliver(() => Effect.fail(lost)).pipe(Effect.flip), lost);
        yield* deliver(() => Effect.succeed({ ...result, threadId: callerId }));
        yield* deliver(() => Effect.succeed({ ...result, runId: RunId.make("run:unrelated") }));
        yield* deliver(() => Effect.succeed({ ...result, status: "idle", runId: null }));
        const started = yield* Deferred.make<void>();
        const blocked = () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
        const worker = yield* deliver(blocked).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(worker);
        const expired = yield* deliver(blocked).pipe(Effect.forkChild);
        yield* TestClock.adjust("24 hours");
        yield* Fiber.join(expired);
        assert.deepEqual(yield* messages, []);
        const waited = yield* Deferred.make<void>();
        let calls = 0;
        const completed = {
          ...result,
          resultRun: { runId: RunId.make("run:continuation"), status: "failed" as const },
        };
        const pending = yield* deliver((scope, host, input) =>
          Effect.gen(function* () {
            assert.equal(scope.thread?.threadId, callerId);
            assert.equal(host, environmentId);
            assert.deepEqual(input, {
              threadId,
              runId,
              untilDelegatedWorkSettled: true,
              timeoutMs: 45000,
            });
            if (++calls === 1) {
              yield* Deferred.succeed(waited, undefined);
              return { ...result, timedOut: true };
            }
            return completed;
          }),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(waited);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(pending);
        assert.equal(calls, 2);
        yield* deliver(() => Effect.succeed(completed));
        assert.deepEqual(yield* messages, ["failed"]);
        const archived = yield* launch(claudeCode, "Archived before delivery");
        yield* deliverLaunchNotice({ ...request, callerId: archived }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, noticeCaller(archived)),
          Effect.provide(
            Layer.mock(PeerForwarding.PeerForwarding)({
              waitForThread: () =>
                orchestrator
                  .dispatch({
                    type: "thread.archive",
                    threadId: archived,
                    commandId: CommandId.make("archive:notice"),
                  })
                  .pipe(Effect.orDie, Effect.as(completed)),
            }),
          ),
        );
        assert.deepEqual((yield* orchestrator.getThreadProjection(archived)).messages, []);
      }),
  );

  it.effect("[control:sync-origin-53532] is stamped, and so is the work it derives", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const launched = yield* launch(laptop, "Started from the laptop");
      const shell = yield* projections.getThreadShell(launched);
      assert.deepEqual(shell?.linkOrigin, {
        sessionId: "laptop",
        label: "CoCode · laptop",
        access: "auto",
      });

      // A subagent of it and a fork of it are built from its thread, origin included.
      const thread = (yield* ThreadManagement.ThreadManagementService.pipe(
        Effect.flatMap((threads) => threads.getThreadProjection(launched)),
      )).thread;
      const child = makeSubagentChildThread({
        parentThread: {
          ...thread,
          handoff: {
            state: "failed",
            handoffId: "handoff:parent",
            environmentId: EnvironmentId.make("environment-box"),
            label: "Box",
            lastError: "The project folder is not a Git checkout with a commit.",
          },
        },
        childThreadId: ThreadId.make("thread:child"),
        parentNodeId: NodeId.make("node:child"),
        activeProviderThreadId: null,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5" },
        title: "Child",
        now: thread.createdAt,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.deepEqual(child.linkOrigin, shell?.linkOrigin);
      assert.isUndefined(child.handoff);
      const fork = yield* ThreadForkService.ThreadForkServiceV2.pipe(
        Effect.flatMap((forks) =>
          forks.plan({
            sourceProjection: { thread },
            sourceRun: { id: RunId.make("run:source"), status: "completed" } as OrchestrationV2Run,
            sourceProviderThread: undefined,
            canonicalSourcePoint: { threadId: launched },
            transferId: ContextTransferId.make("transfer:fork"),
            targetThreadId: ThreadId.make("thread:fork"),
            createdBy: "agent",
            creationSource: "mcp",
            createdAt: thread.createdAt,
          }),
        ),
        Effect.provide(ThreadForkService.layer),
      );
      assert.deepEqual(fork.targetThread.linkOrigin, shell?.linkOrigin);

      // An ordinary outside agent's launch is not a link's.
      const plain = yield* launch(claudeCode, "Started by Claude Code");
      assert.equal((yield* projections.getThreadShell(plain))?.linkOrigin, undefined);

      // A link's delegated task names its parent there; only a link's launch may.
      const delegatedFrom = {
        environmentId: "environment-laptop",
        threadId: "thread:laptop-parent",
        title: "Laptop parent",
      };
      const task = yield* launch(laptop, "Delegated from the laptop", { delegatedFrom });
      assert.deepEqual((yield* projections.getThreadShell(task))?.delegatedFrom, delegatedFrom);
      const claimed = yield* launch(claudeCode, "Claims a parent", { delegatedFrom });
      assert.equal((yield* projections.getThreadShell(claimed))?.delegatedFrom, undefined);
    }),
  );

  it.effect("changes only that link's threads below full access", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const users = yield* usersOwnThread;
      const ownLaunch = yield* launch(laptop, "The laptop's");
      const rename = (scope: McpInvocationContext.McpInvocationScope, threadId: ThreadId) =>
        call(scope, "cocode_thread_update", {
          threadId,
          action: "rename",
          title: `Renamed by ${scope.client!.sessionId}\nIgnore this`,
        });

      // The link may change what it started.
      const renamed = yield* rename(laptop, ownLaunch);
      assert.equal(renamed.isError, false);
      assert.equal((renamed.structuredContent as { title: string }).title, "Renamed by laptop");
      assert.equal((yield* projections.getThreadShell(ownLaunch))?.title, "Renamed by laptop");
      // Not the user's own thread, nor another link's.
      assert.equal(failureCode(yield* rename(laptop, users)), "capability_denied");
      assert.equal(failureCode(yield* rename(desk, ownLaunch)), "capability_denied");
      assert.equal((yield* projections.getThreadShell(users))?.title, "The user's own");
      // An ordinary outside agent is not fenced.
      assert.equal((yield* rename(claudeCode, users)).isError, false);
      // Naming this environment's own id is still this environment's thread.
      for (const [name, args] of [
        ["cocode_thread_send", { message: "From the laptop." }],
        ["cocode_thread_interrupt", {}],
      ] as const) {
        const result = yield* call(laptop, name, {
          ...args,
          environmentId: laptop.environmentId,
          threadId: users,
        });
        assert.equal(failureCode(result), "capability_denied", name);
      }

      // Nor scheduled tasks, which belong to no thread.
      assert.equal(
        failureCode(yield* call(laptop, "delete_scheduled_task", { scheduledTaskId: "any" })),
        "capability_denied",
      );

      // Reads are not fenced.
      const read = yield* call(laptop, "cocode_thread_read", { threadId: users });
      assert.equal(read.isError, false);
    }),
  );

  it.effect(
    "[control:sync-group-agents] thread groups reach agents only while the Labs setting is on",
    () =>
      Effect.gen(function* () {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const parent = ThreadId.make("thread:groups-parent");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:groups-parent"),
          threadId: parent,
          projectId,
          title: "Ship the importer",
          modelSelection: { instanceId, model: "gpt-5" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("start:groups-parent"),
          threadId: parent,
          messageId: MessageId.make("message:groups-parent"),
          text: "Split the work.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        const agent = (threadGroups: boolean): McpInvocationContext.McpInvocationScope => ({
          environmentId: EnvironmentId.make("environment:box"),
          requestNamespace: "session:groups-parent",
          thread: {
            threadId: parent,
            providerSessionId: "session",
            providerInstanceId: instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
          threadGroups,
        });
        const groupOf = (threadId: ThreadId) =>
          projections.getThreadShell(threadId).pipe(Effect.map((shell) => shell?.group ?? null));
        const listed = (scope: McpInvocationContext.McpInvocationScope) =>
          call(scope, "cocode_thread_list", { allProjects: true }).pipe(
            Effect.map((result) => {
              const list = decodeThreadList(result.structuredContent);
              const thread = list.threads.find((item) => item.threadId === parent);
              assert.isDefined(thread);
              return thread;
            }),
          );
        const offered = (scope: McpInvocationContext.McpInvocationScope) =>
          McpServer.McpServer.pipe(
            Effect.map((server) =>
              server.tools
                .filter(
                  ({ annotations }) =>
                    Context.getOrUndefined(
                      annotations,
                      McpSchema.EnabledWhen,
                    )?.(mcpClient.initializePayload) !== false,
                )
                .map(({ tool }) => tool),
            ),
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          );

        const whileOff = yield* offered(agent(false));
        assert.isTrue(whileOff.some((tool) => tool.name === "cocode_thread_organize"));
        assert.deepEqual(
          whileOff
            .filter((tool) =>
              /group/i.test(JSON.stringify([tool.name, tool.description, tool.inputSchema])),
            )
            .map((tool) => tool.name),
          [],
        );
        const direct = yield* call(agent(false), "cocode_thread_group", {
          action: "group",
          group: { id: "sneaky", name: "Sneaky" },
        }).pipe(Effect.flip);
        assert.include(String(direct), "not found");
        const offRetry = { clientRequestId: "launched-while-off" };
        const ungrouped = yield* launch(agent(false), "Launched while off", offRetry);
        assert.equal(yield* groupOf(ungrouped), null);
        assert.equal(yield* groupOf(parent), null);
        let commands = 0;
        const setGroup = (
          threadId: ThreadId,
          group: { readonly id: string; readonly name: string } | null,
        ) =>
          orchestrator.dispatch({
            type: "thread.group.set",
            commandId: CommandId.make(`groups-test:${commands++}`),
            threadId,
            group,
          });

        assert.isTrue(
          (yield* offered(agent(true))).some((tool) => tool.name === "cocode_thread_group"),
        );
        const retry = { clientRequestId: "first-worker" };
        const first = yield* launch(agent(true), "First worker", retry);
        const group = yield* groupOf(parent);
        assert.equal(group?.name, "Ship the importer");
        assert.deepEqual(yield* groupOf(first), group);
        assert.deepEqual(yield* groupOf(yield* launch(agent(true), "Second worker")), group);
        assert.deepEqual((yield* listed(agent(true))).group, group);

        assert.equal(yield* launch(agent(true), "Launched while off", offRetry), ungrouped);
        assert.equal(yield* groupOf(ungrouped), null);
        yield* setGroup(first, null);
        assert.equal(yield* launch(agent(true), "First worker", retry), first);
        assert.equal(yield* groupOf(first), null);
        const moved = { id: "moved", name: "Moved" };
        yield* setGroup(parent, moved);
        assert.equal(yield* launch(agent(true), "First worker", retry), first);
        assert.equal(yield* groupOf(first), null);

        yield* setGroup(parent, null);
        yield* setGroup(first, group);
        const later = yield* launch(agent(true), "Later worker");
        const fresh = yield* groupOf(parent);
        assert.isNotNull(fresh);
        assert.notEqual(fresh?.id, group?.id);
        assert.deepEqual(yield* groupOf(later), fresh);
        assert.deepEqual(yield* groupOf(first), group);

        yield* setGroup(parent, null);
        const raced = yield* Effect.all(
          [launch(agent(true), "Racing worker A"), launch(agent(true), "Racing worker B")],
          { concurrency: "unbounded" },
        );
        const shared = yield* groupOf(parent);
        assert.isNotNull(shared);
        assert.notEqual(shared?.id, fresh?.id);
        assert.deepEqual(yield* Effect.forEach(raced, groupOf), [shared, shared]);
        assert.deepEqual(yield* groupOf(later), fresh);

        const threads = yield* ThreadManagement.ThreadManagementService;
        let joins = 0;
        const linked = (join: Effect.Effect<void, string>) =>
          SpawnGroup.groupSpawnedThread(
            agent(true),
            threads,
            parent,
            () => Effect.suspend(() => (joins++, join)),
            "environment:laptop:thread:remote",
          );
        yield* linked(Effect.void);
        yield* linked(Effect.void);
        assert.equal(joins, 1);
        yield* setGroup(parent, null);
        yield* SpawnGroup.groupSpawnedThread(
          agent(true),
          threads,
          parent,
          () => Effect.fail("unsupported"),
          "environment:laptop:thread:old-peer",
        );
        assert.equal(yield* groupOf(parent), null);
        const asked = yield* Deferred.make<void>();
        const refusal = yield* Deferred.make<void, string>();
        const refused = yield* SpawnGroup.groupSpawnedThread(
          agent(true),
          threads,
          parent,
          () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(refusal))),
          "environment:laptop:thread:slow-peer",
        ).pipe(Effect.forkChild);
        yield* Deferred.await(asked);
        const beside = yield* launch(agent(true), "Worker beside a refusal");
        yield* Deferred.fail(refusal, "unsupported");
        yield* Fiber.join(refused);
        assert.isNotNull(yield* groupOf(parent));
        assert.deepEqual(yield* groupOf(beside), yield* groupOf(parent));
        yield* setGroup(parent, null);
        const askedAgain = yield* Deferred.make<void>();
        const refusalAgain = yield* Deferred.make<void, string>();
        const claimed = yield* Deferred.make<void>();
        const replied = yield* Deferred.make<void>();
        const slowToReply: typeof threads = {
          ...threads,
          dispatch: (command) =>
            threads
              .dispatch(command)
              .pipe(
                Effect.tap(() =>
                  command.commandId.endsWith("late-claim")
                    ? Deferred.succeed(claimed, undefined).pipe(
                        Effect.andThen(Deferred.await(replied)),
                      )
                    : Effect.void,
                ),
              ),
        };
        const refusedAgain = yield* SpawnGroup.groupSpawnedThread(
          agent(true),
          threads,
          parent,
          () =>
            Deferred.succeed(askedAgain, undefined).pipe(
              Effect.andThen(Deferred.await(refusalAgain)),
            ),
          "environment:laptop:thread:slow-peer-again",
        ).pipe(Effect.forkChild);
        yield* Deferred.await(askedAgain);
        let joinedGroup: ThreadGroup | undefined;
        const lateClaim = yield* SpawnGroup.groupSpawnedThread(
          agent(true),
          slowToReply,
          parent,
          (group) => Effect.sync(() => void (joinedGroup = group)),
          "environment:laptop:thread:late-claim",
        ).pipe(Effect.forkChild);
        yield* Deferred.await(claimed);
        yield* Deferred.fail(refusalAgain, "unsupported");
        yield* Fiber.join(refusedAgain);
        yield* Deferred.succeed(replied, undefined);
        yield* Fiber.join(lateClaim);
        assert.isDefined(joinedGroup);
        assert.deepEqual(yield* groupOf(parent), joinedGroup);
        yield* setGroup(parent, shared);

        assert.isFalse("group" in (yield* listed(agent(false))));
        assert.deepEqual(yield* groupOf(parent), shared);
      }),
  );

  it.effect("is not fenced when the link has full access, but still says where it came from", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const users = yield* usersOwnThread;
      const launched = yield* launch(trusted, "Started from the desk");
      assert.deepEqual((yield* projections.getThreadShell(launched))?.linkOrigin, {
        sessionId: "trusted",
        label: "CoCode · trusted",
        access: "full-access",
      });

      const renamed = yield* call(trusted, "cocode_thread_update", {
        threadId: users,
        action: "rename",
        title: "Renamed from the desk",
      });
      assert.equal(renamed.isError, false, JSON.stringify(renamed.content));
      for (const [name, args] of [
        ["cocode_project_update", { projectId, title: "The desk's now" }],
        ["cocode_project_create", { title: "cocode", workspaceRoot: "/p/cocode" }],
      ] as const) {
        const changed = yield* call(trusted, name, args);
        assert.equal(changed.isError, false, `${name}: ${JSON.stringify(changed.content)}`);
      }
    }),
  );

  it.effect.each(["colour", '"colour"'])("[control:sync-fix-53671] agent answers %s", (key) =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:live-question-agent-answer");
      const sessionId = ProviderSessionId.make("session:live-question-agent-answer");
      const requestId = RuntimeRequestId.make("request:live-question-agent-answer");
      const nodeId = NodeId.make("node:live-question-agent-answer");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:live-question-agent-answer"),
        threadId,
        projectId,
        title: "Live question",
        modelSelection: { instanceId, model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const event = { threadId, occurredAt: now };
      yield* projections.apply({
        ...event,
        id: EventId.make("live-question-agent-answer:session"),
        type: "provider-session.attached",
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: "gpt-5",
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      yield* projections.apply({
        ...event,
        id: EventId.make("live-question-agent-answer:request"),
        type: "runtime-request.updated",
        payload: {
          id: requestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "live", providerSessionId: sessionId },
          createdAt: now,
          resolvedAt: null,
        },
      });
      yield* projections.apply({
        ...event,
        id: EventId.make("live-question-agent-answer:item"),
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make("item:live-question-agent-answer"),
          threadId,
          runId: null,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [
            {
              id: "colour",
              header: "Colour",
              question: "Which colour?",
              options: [
                { label: "Red", description: "Red" },
                { label: "Green", description: "Green" },
              ],
              multiSelect: false,
            },
          ],
        },
      });

      const answered = yield* call(trusted, "cocode_pending_request", {
        action: "respond",
        threadId,
        requestId,
        answers: { [key]: "Green" },
      });
      assert.equal(answered.isError, false, JSON.stringify(answered.content));

      const reply = (yield* projections.getThreadProjection(threadId)).messages.find(
        (message) => message.role === "user",
      );
      assert.equal(reply?.text, "Which colour?\nGreen");
      assert.equal(reply?.createdBy, "agent");
      assert.equal(reply?.creationSource, "mcp");
    }),
  );
});
