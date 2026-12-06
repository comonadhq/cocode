import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  type CommandId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import { OrchestratorDispatchError } from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeCapturingCodexAdapter, type CapturedTurn } from "./testkit/CapturingCodexAdapter.ts";
import * as ThreadImportService from "./ThreadImportService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const source = {
  environmentId: EnvironmentId.make("environment:laptop"),
  threadId: ThreadId.make("thread:on-the-laptop"),
  handoffId: "handoff-1",
};
const history = [
  {
    role: "user" as const,
    text: "Find why the login test flakes.",
    createdAt: "2026-10-06T10:00:00.000Z",
  },
  {
    role: "assistant" as const,
    text: "The session cookie races the redirect.",
    createdAt: "2026-10-06T10:01:00.000Z",
  },
];
const request = {
  source,
  projectId: ProjectId.make("project:box"),
  title: "Flaky login test",
  modelSelection,
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  linkOrigin: { sessionId: "session-laptop", label: "CoCode · Laptop" },
  messages: history,
  continuationPrompt: "Carry on from where you stopped on the laptop.",
};

const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const layerFor = (
  dispatched: Ref.Ref<ReadonlyArray<CommandId>>,
  managedPolicy?: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
) =>
  ThreadImportService.layer.pipe(
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          return Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (threadId) => projections.getThreadShell(threadId).pipe(Effect.orDie),
            isProviderInstanceEnabledForProject: () => Effect.succeed(true),
            dispatch: (command) =>
              Ref.update(dispatched, (seen) => [...seen, command.commandId]).pipe(
                Effect.andThen(
                  Effect.fail(
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause: "The model is unavailable.",
                    }),
                  ),
                ),
              ),
          });
        }),
      ),
    ),
    Layer.provide(
      Layer.unwrap(
        Ref.make<ReadonlyArray<CapturedTurn>>([]).pipe(
          Effect.map((captured) =>
            ProviderAdapterRegistry.layerSingle(
              makeCapturingCodexAdapter(captured, { response: "", modelSelection }),
            ),
          ),
        ),
      ),
    ),
    Layer.provide(EventSink.layer),
    Layer.provide(ServerSettings.layerTest({}, managedPolicy)),
    Layer.provideMerge(stores),
    Layer.provide(NodeCrypto.layer),
  );

it.effect("an import writes the conversation as imported history, once", () =>
  Effect.gen(function* () {
    const dispatched = yield* Ref.make<ReadonlyArray<CommandId>>([]);
    yield* Effect.gen(function* () {
      const imports = yield* ThreadImportService.ThreadImportService;
      const projections = yield* ProjectionStore.ProjectionStoreV2;

      const input = { ...request, continuationPrompt: undefined };
      const first = yield* imports.importThread(input);
      assert.isTrue(first.created);
      assert.isNull(first.runId);
      const projection = yield* projections.getThreadProjection(first.threadId);
      assert.equal(projection.thread.historyOrigin, "v1_import");
      assert.deepEqual(projection.thread.linkOrigin, request.linkOrigin);
      assert.deepEqual(
        projection.messages.map((message) => [message.role, message.text, message.runId]),
        history.map((message) => [message.role, message.text, null]),
      );

      const retried = yield* imports.importThread(input);
      assert.deepEqual(retried, { ...first, created: false });
      const after = yield* projections.getThreadProjection(first.threadId);
      assert.equal(after.messages.length, history.length);

      // Landing in another project is refused, not silently moved.
      const moved = yield* imports
        .importThread({ ...request, projectId: ProjectId.make("project:other") })
        .pipe(Effect.flip);
      assert.equal(moved._tag, "ThreadImportProjectMismatchError");

      // Another link cannot continue a thread it did not move here.
      const foreign = yield* imports
        .importThread({
          ...request,
          linkOrigin: { sessionId: "session-other", label: "CoCode · Other" },
        })
        .pipe(Effect.flip);
      assert.equal(foreign._tag, "ThreadImportOtherLinkError");

      const again = yield* imports.importThread({
        ...request,
        source: { ...source, handoffId: "handoff-2" },
        continuationPrompt: undefined,
      });
      assert.notEqual(again.threadId, first.threadId);
      assert.isNull(again.runId);
      assert.deepEqual(yield* Ref.get(dispatched), []);
    }).pipe(Effect.provide(layerFor(dispatched)));
  }),
);

it.effect("a continuation failure still confirms the imported thread", () =>
  Effect.gen(function* () {
    const dispatched = yield* Ref.make<ReadonlyArray<CommandId>>([]);
    yield* Effect.gen(function* () {
      const imports = yield* ThreadImportService.ThreadImportService;
      const first = yield* imports.importThread(request);
      assert.isTrue(first.created);
      assert.isNull(first.runId);
      const retried = yield* imports.importThread(request);
      assert.deepEqual(retried, { ...first, created: false });
      const [initial, retry] = yield* Ref.get(dispatched);
      assert.isDefined(initial);
      assert.equal(retry, initial);
    }).pipe(Effect.provide(layerFor(dispatched)));
  }),
);

it.effect("refuses an imported runtime mode above policy before preparing its checkout", () =>
  Effect.gen(function* () {
    const dispatched = yield* Ref.make<ReadonlyArray<CommandId>>([]);
    yield* Effect.gen(function* () {
      const { importThread } = yield* ThreadImportService.ThreadImportService;
      const failure = yield* importThread({
        ...request,
        workspace: Effect.die("The denied move tried to prepare a checkout."),
      }).pipe(Effect.flip);
      assert.equal(failure._tag, "ThreadImportPolicyError");
      assert.deepEqual(yield* Ref.get(dispatched), []);
    }).pipe(
      Effect.provide(
        layerFor(dispatched, {
          organization: "Fixture policy",
          lockedSettings: [],
          limits: { maxRuntimeMode: "approval-required" },
        }),
      ),
    );
  }),
);
