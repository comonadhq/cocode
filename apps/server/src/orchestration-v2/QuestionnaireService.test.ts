import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { AskQuestionsInput, QuestionnaireResult } from "@cocode/contracts/questionnaireMcp";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as DateTime from "effect/DateTime";
import * as TestClock from "effect/testing/TestClock";
import * as Deferred from "effect/Deferred";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Toolkit from "effect/ai/Toolkit";

import * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as QuestionnaireService from "./QuestionnaireService.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as OrchestratorHandlers from "../mcp/toolkits/orchestrator/handlers.ts";
import * as ServerSettings from "../serverSettings.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const adapter = ProviderAdapter.ProviderAdapter.of({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: Effect.fn("questionnaireTest.openSession")(function* (input) {
    const now = yield* DateTime.now;
    return {
      instanceId,
      driver,
      providerSessionId: input.providerSessionId,
      providerSession: {
        id: input.providerSessionId,
        driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: process.cwd(),
        model: "test",
        capabilities: CodexProviderCapabilities,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
      events: Stream.never,
      ensureThread: () => Effect.die("unused ensureThread"),
      resumeThread: () => Effect.die("unused resumeThread"),
      startTurn: () => Effect.die("unused startTurn"),
      steerTurn: () => Effect.die("unused steerTurn"),
      interruptTurn: () => Effect.void,
      respondToRuntimeRequest: () => Effect.die("MCP answers must not reach the provider callback"),
      readThreadSnapshot: () => Effect.die("unused readThreadSnapshot"),
      rollbackThread: () => Effect.die("unused rollbackThread"),
      forkThread: () => Effect.die("unused forkThread"),
    } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
  }),
});
const database = SqlitePersistence.layerMemory;
const layer = ProviderReplayHarness.layerWithRegistry(
  { name: "questionnaire-service" },
  ProviderAdapterRegistry.layerSingle(adapter),
  { databaseLayer: database, runEffectWorker: false, configureMcp: true },
);
const decodeQuestionnaireRpc = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Struct({ structuredContent: QuestionnaireResult }) }),
  ),
);
const rpcBody = (text: string) =>
  text
    .split("\n")
    .find((line) => line.startsWith("data:"))
    ?.slice(5)
    .trim() ?? text;
const input = Schema.decodeSync(AskQuestionsInput)({
  questions: [
    { question: "Which scope?", options: [{ label: "All", recommended: true }, { label: "One" }] },
  ],
  defaults: ["Keep the draft."],
});

const makeCaller = Effect.fn("questionnaireTest.makeCaller")(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const service = yield* QuestionnaireService.QuestionnaireService;
  const threadId = ThreadId.make(`questionnaire-service-${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`${threadId}:create`),
    threadId,
    projectId: ProjectId.make("questionnaire-service-project"),
    title: "Questionnaire",
    modelSelection: { instanceId, model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    branch: null,
    worktreePath: process.cwd(),
  });
  yield* manager.open({
    threadId,
    providerSessionId: ProviderSessionId.make(`questionnaire-runtime-${name}`),
    modelSelection: { instanceId, model: "test" },
    runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: process.cwd() },
  });
  return {
    orchestrator,
    manager,
    service,
    caller: { threadId, credentialId: `mcp-test:${threadId}`, providerInstanceId: instanceId },
  };
});

const nextRequest = Effect.fn("questionnaireTest.nextRequest")(function* (
  threadId: ThreadId,
  afterSequence: number,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const stored = yield* orchestrator.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
    Stream.filter(
      (stored) =>
        stored.event.type === "runtime-request.updated" &&
        stored.event.payload.status === "pending",
    ),
    Stream.runHead,
  );
  if (Option.isNone(stored) || stored.value.event.type !== "runtime-request.updated")
    return yield* Effect.die("Request did not open.");
  return { id: stored.value.event.payload.id, sequence: stored.value.sequence };
});

it.layer(layer)("waiting questionnaire service", (it) => {
  it.effect(
    "[control:sync-archive-questionnaire] interrupts the waiting MCP caller on archive without accepting defaults",
    () =>
      Effect.gen(function* () {
        const { orchestrator, service, caller } = yield* makeCaller("archive");
        const { threadId } = caller;
        const before = yield* orchestrator.getThreadEventSequence(threadId);
        const waiting = yield* service
          .ask(caller, input)
          .pipe(Effect.forkChild({ startImmediately: true }));
        const request = yield* nextRequest(threadId, before);
        yield* orchestrator.dispatch({
          type: "thread.archive",
          threadId,
          commandId: CommandId.make("archive-mcp-questionnaire"),
        });
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const closed = projection.runtimeRequests.find((row) => row.id === request.id);
        assert.equal(closed?.status, "cancelled");
        assert.isUndefined(closed?.questionnaireAnswer);
        assert.isUndefined(closed?.answers);
        assert.equal(
          projection.turnItems.find(
            (item) => item.type === "user_input_request" && item.requestId === request.id,
          )?.status,
          "interrupted",
        );
        assert.deepEqual(yield* Fiber.join(waiting), {
          status: "interrupted",
          requestId: request.id,
          reason: "The questionnaire caller stopped before an answer was recorded.",
        });
      }),
  );

  it.effect("refuses to open when HTTP cleanup already released its cancellation ownership", () =>
    Effect.gen(function* () {
      const { service, caller, orchestrator } = yield* makeCaller("released-handoff");
      const result = yield* service
        .ask(caller, input, {
          awaitCancellation: Effect.void,
          retain: Effect.succeed(false),
          finish: Effect.void,
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(caller.threadId)).runtimeRequests,
        [],
      );
    }),
  );

  it.effect(
    "keeps identical simultaneous asks separate and returns reversed answers to their own calls",
    () =>
      Effect.gen(function* () {
        const { orchestrator, service, caller } = yield* makeCaller("concurrent");
        const { threadId } = caller;
        const initialSequence = yield* orchestrator.getThreadEventSequence(threadId);
        const first = yield* service
          .ask(caller, input)
          .pipe(Effect.forkChild({ startImmediately: true }));
        const firstEvent = yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: initialSequence })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "runtime-request.updated" &&
                stored.event.payload.status === "pending",
            ),
            Stream.runHead,
          );
        if (Option.isNone(firstEvent) || firstEvent.value.event.type !== "runtime-request.updated")
          return yield* Effect.die("First request did not open.");
        const firstId = firstEvent.value.event.payload.id;
        const second = yield* service
          .ask(caller, input)
          .pipe(Effect.forkChild({ startImmediately: true }));
        const secondEvent = yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: firstEvent.value.sequence })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "runtime-request.updated" &&
                stored.event.payload.status === "pending",
            ),
            Stream.runHead,
          );
        if (
          Option.isNone(secondEvent) ||
          secondEvent.value.event.type !== "runtime-request.updated"
        )
          return yield* Effect.die("Second request did not open.");
        const secondId = secondEvent.value.event.payload.id;
        assert.notEqual(firstId, secondId);
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`${secondId}:answer`),
          threadId,
          requestId: secondId,
          questionnaireAnswer: {
            answers: { Q1: { kind: "own", text: "a" } },
            defaultsAccepted: true,
          },
        });
        assert.deepEqual(yield* Fiber.join(second), {
          status: "answered",
          requestId: secondId,
          answers: [
            { questionId: "Q1", question: "Which scope?", answer: { kind: "own", text: "a" } },
          ],
          acceptedDefaults: ["Keep the draft."],
        });
        const pending = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          pending.runtimeRequests.find((request) => request.id === firstId)?.status,
          "pending",
        );
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`${firstId}:answer`),
          threadId,
          requestId: firstId,
          questionnaireAnswer: {
            answers: { Q1: { kind: "option", optionId: "a" } },
            defaultsAccepted: true,
          },
        });
        assert.deepEqual(yield* Fiber.join(first), {
          status: "answered",
          requestId: firstId,
          answers: [
            {
              questionId: "Q1",
              question: "Which scope?",
              answer: { kind: "option", optionId: "a", label: "All", recommended: true },
            },
          ],
          acceptedDefaults: ["Keep the draft."],
        });
        assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).runs, []);
      }),
  );

  it.effect(
    "closes explicit cancellation only and expires a disconnected caller without accepting defaults",
    () =>
      Effect.gen(function* () {
        const { orchestrator, service, caller } = yield* makeCaller("cancellation");
        const { threadId } = caller;
        const before = yield* orchestrator.getThreadEventSequence(threadId);
        const detached = yield* service
          .ask(
            caller,
            { ...input, timeoutMs: 1_000 },
            { awaitCancellation: Effect.never, retain: Effect.succeed(true), finish: Effect.void },
          )
          .pipe(Effect.forkChild({ startImmediately: true }));
        const detachedRequest = yield* nextRequest(threadId, before);
        yield* Fiber.interrupt(detached);
        const cancel = yield* Deferred.make<void>();
        const explicit = yield* service
          .ask(caller, input, {
            awaitCancellation: Deferred.await(cancel),
            retain: Effect.succeed(true),
            finish: Effect.void,
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        const explicitRequest = yield* nextRequest(threadId, detachedRequest.sequence);
        yield* Deferred.succeed(cancel, undefined);
        assert.equal((yield* Fiber.join(explicit)).status, "interrupted");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          projection.runtimeRequests.find((request) => request.id === detachedRequest.id)?.status,
          "pending",
        );
        assert.equal(
          projection.runtimeRequests.find((request) => request.id === explicitRequest.id)?.status,
          "cancelled",
        );
        const human = yield* service
          .ask(caller, input)
          .pipe(Effect.forkChild({ startImmediately: true }));
        const humanRequest = yield* nextRequest(threadId, explicitRequest.sequence);
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`${humanRequest.id}:user-cancel`),
          threadId,
          requestId: humanRequest.id,
          decision: "cancel",
        });
        assert.deepEqual(yield* Fiber.join(human), {
          status: "cancelled",
          requestId: humanRequest.id,
          reason: "The user cancelled the questionnaire. No options or defaults were accepted.",
        });
        yield* TestClock.adjust(1_000);
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: detachedRequest.sequence })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "runtime-request.updated" &&
                stored.event.payload.id === detachedRequest.id &&
                stored.event.payload.status === "expired",
            ),
            Stream.runHead,
          );
        const expired = (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests.find(
          (request) => request.id === detachedRequest.id,
        );
        assert.equal(expired?.status, "expired");
        assert.equal(expired?.questionnaireAnswer, undefined);
        assert.equal(expired?.answers, undefined);
      }),
  );
});

it.live(
  "returns committed answers and cancels only the owning MCP call [control:int-questionnaire-cancellation-owner]",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { orchestrator, service, caller } = yield* makeCaller("http");
        const { threadId } = caller;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:start`),
          threadId,
          messageId: MessageId.make(`${threadId}:message`),
          text: "Wait for a decision.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        const threads = yield* ThreadManagement.ThreadManagementService;
        const toolkit = Toolkit.make(OrchestratorToolkit.tools.ask_questions);
        const registration = McpHttpServer.toolkitRegistration(
          toolkit,
          McpToolAccess.toLayer(toolkit, { ask_questions: OrchestratorHandlers.askQuestions }),
        ).pipe(
          Layer.provide(Layer.succeed(QuestionnaireService.QuestionnaireService, service)),
          Layer.provide(Layer.succeed(ThreadManagement.ThreadManagementService, threads)),
        );
        const scope: McpInvocationContext.McpThreadInvocationScope = {
          environmentId: EnvironmentId.make("questionnaire-test-environment"),
          requestNamespace: caller.credentialId,
          thread: {
            threadId,
            providerSessionId: caller.credentialId,
            providerInstanceId: caller.providerInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const transport = McpHttpServer.layerMcpTransport(registration).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            Layer.effect(
              McpSessionRegistry.McpSessionRegistry,
              Effect.map(McpSessionRegistry.McpSessionRegistry, (base) =>
                McpSessionRegistry.McpSessionRegistry.of({
                  ...base,
                  resolve: (token) =>
                    Effect.succeed(token === "questionnaire-test-token" ? scope : undefined),
                }),
              ),
            ).pipe(Layer.provide(McpSessionRegistryTestkit.layer)),
          ),
        );
        yield* HttpRouter.serve(transport, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const http = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(HttpClientRequest.bearerToken("questionnaire-test-token")),
        );
        const initialize = Effect.fn("questionnaireTest.initialize")(function* () {
          const initialized = yield* http.post("/mcp", {
            headers: { accept: "application/json, text/event-stream" },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "questionnaire-test", version: "1" },
                },
              }),
              "application/json",
            ),
          });
          const sessionId = initialized.headers["mcp-session-id"];
          if (sessionId === undefined)
            return yield* Effect.die("MCP initialization returned no session.");
          assert.equal(initialized.status, 200);
          yield* initialized.text;
          return sessionId;
        });
        const sessionId = yield* initialize();
        const post = Effect.fn("questionnaireTest.postMcp")(function* (
          payload: Readonly<Record<string, unknown>>,
          targetSessionId = sessionId,
        ) {
          const response = yield* http.post("/mcp", {
            headers: {
              accept: "application/json, text/event-stream",
              "mcp-session-id": targetSessionId,
            },
            body: HttpBody.text(JSON.stringify(payload), "application/json"),
          });
          return yield* response.text;
        });
        const beforeAsk = yield* orchestrator.getThreadEventSequence(threadId);
        const call = yield* post({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "ask_questions", arguments: input },
        }).pipe(Effect.forkChild({ startImmediately: true }));
        const question = yield* Effect.raceFirst(
          nextRequest(threadId, beforeAsk),
          Fiber.join(call).pipe(
            Effect.flatMap((response) =>
              Effect.die(`MCP call returned before opening its question: ${response}`),
            ),
          ),
        );
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`${question.id}:http-answer`),
          threadId,
          requestId: question.id,
          questionnaireAnswer: {
            answers: { Q1: { kind: "own", text: "a" } },
            defaultsAccepted: true,
          },
        });
        const responseText = yield* Fiber.join(call);
        assert.deepEqual(
          (yield* decodeQuestionnaireRpc(rpcBody(responseText))).result.structuredContent,
          {
            status: "answered",
            requestId: question.id,
            answers: [
              { questionId: "Q1", question: "Which scope?", answer: { kind: "own", text: "a" } },
            ],
            acceptedDefaults: ["Keep the draft."],
          },
        );
        const cancelledCall = yield* post({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "ask_questions", arguments: input },
        }).pipe(Effect.forkChild({ startImmediately: true }));
        const cancelledRequest = yield* Effect.raceFirst(
          nextRequest(threadId, question.sequence),
          Fiber.join(cancelledCall).pipe(
            Effect.flatMap((response) =>
              Effect.die(`A new call adopted a prior answer: ${response}`),
            ),
          ),
        );
        assert.notEqual(cancelledRequest.id, question.id);
        const otherSession = yield* initialize();
        assert.notEqual(otherSession, sessionId);
        const otherCall = yield* post(
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "ask_questions", arguments: input },
          },
          otherSession,
        ).pipe(Effect.forkChild({ startImmediately: true }));
        const otherRequest = yield* Effect.raceFirst(
          nextRequest(threadId, cancelledRequest.sequence),
          Fiber.join(otherCall).pipe(
            Effect.flatMap((response) =>
              Effect.die(`MCP sessions shared a request binding: ${response}`),
            ),
          ),
        );
        assert.notEqual(otherRequest.id, cancelledRequest.id);
        yield* post(
          { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } },
          otherSession,
        );
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: otherRequest.sequence })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "runtime-request.updated" &&
                stored.event.payload.id === otherRequest.id &&
                stored.event.payload.status === "cancelled",
            ),
            Stream.runHead,
          );
        yield* Fiber.interrupt(otherCall);
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests.find(
            (request) => request.id === cancelledRequest.id,
          )?.status,
          "pending",
        );
        yield* post({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: 3, reason: "Stop this question." },
        });
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: cancelledRequest.sequence })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "runtime-request.updated" &&
                stored.event.payload.id === cancelledRequest.id &&
                stored.event.payload.status === "cancelled",
            ),
            Stream.runHead,
          );
        yield* Fiber.interrupt(cancelledCall);
        const history = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          history.runtimeRequests.find((request) => request.id === question.id)?.status,
          "resolved",
        );
        assert.equal(
          history.runtimeRequests.find((request) => request.id === cancelledRequest.id)
            ?.questionnaireAnswer,
          undefined,
        );
        const beforeDrop = yield* orchestrator.getThreadEventSequence(threadId);
        const droppedCall = yield* post({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "ask_questions", arguments: input },
        }).pipe(Effect.forkChild({ startImmediately: true }));
        const droppedRequest = yield* Effect.raceFirst(
          nextRequest(threadId, beforeDrop),
          Fiber.join(droppedCall).pipe(
            Effect.flatMap((response) =>
              Effect.die(`The call returned before its socket was dropped: ${response}`),
            ),
          ),
        );
        yield* Fiber.interrupt(droppedCall);
        const ping: unknown = JSON.parse(
          rpcBody(yield* post({ jsonrpc: "2.0", id: 5, method: "ping" })),
        );
        assert.deepEqual(ping, { jsonrpc: "2.0", id: 5, result: {} });
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests.find(
            (request) => request.id === droppedRequest.id,
          )?.status,
          "pending",
        );
        yield* post({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: 4 },
        });
        yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: droppedRequest.sequence })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "runtime-request.updated" &&
                stored.event.payload.id === droppedRequest.id &&
                stored.event.payload.status === "cancelled",
            ),
            Stream.runHead,
          );
      }),
    ).pipe(Effect.provide(Layer.merge(layer, NodeHttpServer.layerTest))),
);
