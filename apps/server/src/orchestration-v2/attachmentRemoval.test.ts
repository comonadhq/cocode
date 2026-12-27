import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  ContextHandoffId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  StoredThreadAttachmentKey,
} from "@cocode/contracts/chatAttachment";
import {
  ComposerContextId,
  type OrchestrationMessageContext,
} from "@cocode/contracts/composerContext";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
} from "@cocode/contracts/orchestrationV2";
import { ThreadAttachmentsRemoveCommand } from "@cocode/contracts/threadAttachments";
import type * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import { formatComposerContextReference } from "@cocode/shared/composerContextReferences";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { attachmentCountOf, canHoldStoredFile } from "./attachmentCount.ts";
import { attachmentsOf, storedFilesOf, shownImagesOf } from "@cocode/shared/threadAttachments";
import { savedScreenshotName } from "@cocode/shared/toolOutput";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeDynamicToolItem,
  makeMessage,
  makeNode,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { DeletableAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ResourceCleanupService from "./ResourceCleanupService.ts";

const adapter = {
  instanceId: TEST_PROVIDER_INSTANCE_ID,
  driver: TEST_PROVIDER_DRIVER,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("A removal starts no provider"),
} satisfies ProviderAdapter.ProviderAdapter["Service"];

const layerFileCleanup = Layer.effect(
  ResourceCleanupService.ResourceCleanupService,
  Effect.gen(function* () {
    return {
      ...(yield* ResourceCleanupService.ResourceCleanupService),
      cleanupAttachments: yield* ResourceCleanupService.makeAttachmentCleanup,
    };
  }),
);
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "attachment-removal" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ).pipe(Layer.provide(layerFileCleanup)),
).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "cocode-attachment-removal-" }),
  ),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const start = DateTime.makeUnsafe(0);
const decodeCommand = Schema.decodeUnknownOption(ThreadAttachmentsRemoveCommand);

const picture = (threadId: ThreadId, digit: number): ChatImageAttachment => ({
  type: "image",
  id: `${threadId}-00000000-0000-4000-8000-00000000000${digit}`,
  name: `picture-${digit}.png`,
  mimeType: "image/png",
  sizeBytes: 5,
});
const keyOf = (file: { readonly id: string }) => `attachment:${file.id}` as const;

const contextIdOf = (name: string) => ComposerContextId.make(`context-${name.replace(".", "-")}`);
const contextOf = (...files: ReadonlyArray<ChatImageAttachment>): OrchestrationMessageContext => ({
  version: 1,
  records: files.map((file) => ({
    version: 1,
    kind: "image",
    contextId: contextIdOf(file.name),
    label: file.name,
    attachmentId: file.id,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
  })),
});
const chipsOf = (...digits: ReadonlyArray<number>) =>
  digits
    .map((digit) => `picture-${digit}.png`)
    .map((label) =>
      formatComposerContextReference({ kind: "image", contextId: contextIdOf(label), label }),
    )
    .join(" ");

const userTurn = (input: {
  readonly run: OrchestrationV2Run;
  readonly files: ReadonlyArray<ChatImageAttachment | ChatFileAttachment>;
  readonly text?: string;
}): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const { run, files, text = "See the files." } = input;
  const message = makeMessage(run.threadId, run.userMessageId, start, {
    role: "user",
    runId: run.id,
    text,
    attachments: [...files],
  });
  return [
    runEvent(`event:${run.id}:${run.status}`, "run.created", run),
    messageUpdatedEvent(`event:${message.id}`, message),
    turnItemUpdatedEvent(
      `event:${message.id}:item`,
      makeTurnItem(run.threadId, TurnItemId.make(`item:${message.id}`), start, {
        type: "user_message",
        runId: run.id,
        createdBy: "user",
        creationSource: "web",
        messageId: message.id,
        inputIntent: "turn_start",
        text,
        attachments: message.attachments,
      }),
    ),
  ];
};

const attemptEvent = (
  run: OrchestrationV2Run,
  overrides: Partial<OrchestrationV2RunAttempt> = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${run.id}:attempt`),
  type: "run-attempt.created",
  threadId: run.threadId,
  runId: run.id,
  occurredAt: start,
  payload: {
    id: RunAttemptId.make(`${run.id}:attempt`),
    runId: run.id,
    attemptOrdinal: 1,
    rootNodeId: NodeId.make(`${run.id}:root`),
    providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
    providerThreadId: ProviderThreadId.make(`${run.id}:provider-thread`),
    providerTurnId: null,
    reason: "initial",
    status: "running",
    startedAt: start,
    completedAt: null,
    ...overrides,
  },
});

const providerTurnEvent = (
  run: OrchestrationV2Run,
  overrides: Partial<OrchestrationV2ProviderTurn>,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${overrides.id ?? run.id}:provider-turn`),
  type: "provider-turn.updated",
  threadId: run.threadId,
  runId: run.id,
  occurredAt: start,
  payload: {
    id: ProviderTurnId.make(`${run.id}:provider-turn`),
    providerThreadId: ProviderThreadId.make(`${run.id}:provider-thread`),
    nodeId: NodeId.make(`${run.id}:root`),
    runAttemptId: RunAttemptId.make(`${run.id}:attempt`),
    nativeTurnRef: null,
    ordinal: 1,
    status: "interrupted",
    startedAt: start,
    completedAt: start,
    ...overrides,
  },
});

const mcpApp = (attachmentId: string) => ({
  attachmentId,
  server: "maps",
  tool: "show",
  resourceUri: "ui://maps/show",
});

const size = { width: 1, height: 1 };
const replyEvents = (
  threadId: ThreadId,
  messageId: MessageId,
  reply: Pick<OrchestrationV2ConversationMessage, "text" | "mediaSizes"> & {
    readonly runId?: RunId;
  },
): ReadonlyArray<OrchestrationV2DomainEvent> => [
  messageUpdatedEvent(`event:${messageId}`, makeMessage(threadId, messageId, start, reply)),
  turnItemUpdatedEvent(
    `event:${messageId}:item`,
    makeTurnItem(threadId, TurnItemId.make(`${messageId}:item`), start, {
      ...reply,
      type: "assistant_message",
      messageId,
      streaming: false,
    }),
  ),
];

const storeScreenshot = Effect.fn("test.storeScreenshot")(function* (name: string) {
  const { browserArtifactsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const saved = path.join(browserArtifactsDir, `browser-screenshot-${name}-1-abcdef12.png`);
  yield* fileSystem.makeDirectory(browserArtifactsDir, { recursive: true });
  yield* fileSystem.writeFileString(saved, "bytes");
  return saved;
});

const openThread = Effect.fn("test.openThread")(function* (
  threadId: ThreadId,
  ...events: ReadonlyArray<OrchestrationV2DomainEvent>
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const write = (...next: ReadonlyArray<OrchestrationV2DomainEvent>) =>
    eventSink.write({ events: next });
  yield* write(threadCreatedEvent(`event:${threadId}`, makeThread(threadId, start)), ...events);
  const pathOf = (file: ChatImageAttachment) => path.join(attachmentsDir, `${file.id}.png`);
  return {
    write,
    pathOf,
    store: (file: ChatImageAttachment) => fileSystem.writeFileString(pathOf(file), "bytes"),
    isStored: (file: ChatImageAttachment) => fileSystem.exists(pathOf(file)),
    projection: orchestrator.getThreadProjection(threadId),
    cleanUp: worker.drain(),
    remove: (
      commandId: string,
      ...keys: readonly [StoredThreadAttachmentKey, ...StoredThreadAttachmentKey[]]
    ) =>
      orchestrator.dispatch({
        type: "thread.attachments.remove",
        commandId: CommandId.make(`${threadId}:${commandId}`),
        threadId,
        keys,
      }),
  };
});

const questionId = (threadId: ThreadId) => RuntimeRequestId.make(`${threadId}:request`);
const questionEvent = (
  threadId: ThreadId,
  status: "pending" | "resolved",
): OrchestrationV2DomainEvent => {
  const nodeId = NodeId.make(`${threadId}:question`);
  return {
    id: EventId.make(`event:${threadId}:question:${status}`),
    type: "runtime-request.updated",
    threadId,
    nodeId,
    occurredAt: start,
    payload: {
      id: questionId(threadId),
      origin: "mcp_tool_call",
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status,
      responseCapability: { type: "message" },
      createdAt: start,
      resolvedAt: status === "resolved" ? start : null,
    },
  };
};

const outcomeOf = <A, E extends { readonly _tag: string }, R>(removal: Effect.Effect<A, E, R>) =>
  removal.pipe(Effect.match({ onSuccess: () => "removed", onFailure: ({ _tag }) => _tag }));

const IN_USE_TEXT = "An agent is using this now. Try again when it finishes.";
const NOT_SENT_TEXT =
  "This message did not reach the agent yet. Continue it or send it again first.";

const promptStatus = {
  queued: "queued",
  "an unread steer": "completed",
  "cancelled in the queue": "cancelled",
  "never prepared": "failed",
  "refused by the provider": "failed",
  "dropped by a stop": "interrupted",
  "read before a stop": "interrupted",
} as const;
const laterStatus = {
  running: "running",
  completed: "completed",
  "stopped Continue": "interrupted",
} as const;

const neverPrepared = (threadId: ThreadId) => ({
  rootNodeId: NodeId.make(`${threadId}:run:root`),
  providerThreadId: ProviderThreadId.make(`${threadId}:run:provider-thread`),
  activeAttemptId: RunAttemptId.make(`${threadId}:run:attempt`),
  startedAt: null,
  workspacePreparation: { type: "worktree" as const, baseRef: "main" },
});
const failedPreparation = (run: OrchestrationV2Run): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const item = { runId: run.id, nodeId: run.rootNodeId };
  return [
    nodeUpdatedEvent(
      `event:${run.id}:root`,
      makeNode(run.threadId, NodeId.make(`${run.id}:root`), start, { runId: run.id }),
    ),
    providerThreadUpdatedEvent(
      `event:${run.id}:provider-thread`,
      makeProviderThread(run.threadId, ProviderThreadId.make(`${run.id}:provider-thread`), start),
    ),
    turnItemUpdatedEvent(
      `event:${run.id}:preparation`,
      makeTurnItem(run.threadId, TurnItemId.make(`${run.id}:preparation`), start, {
        ...item,
        type: "command_execution",
        input: "Preparing workspace",
        status: "failed",
      }),
    ),
    turnItemUpdatedEvent(
      `event:${run.id}:failure`,
      makeTurnItem(run.threadId, TurnItemId.make(`${run.id}:failure`), start, {
        ...item,
        type: "error",
        status: "failed",
        failure: {
          class: "unknown",
          code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
          message: "No worktree",
          retryable: null,
        },
      }),
    ),
  ];
};

it.layer(layerTest)("thread.attachments.remove", (it) => {
  it.effect(
    "[control:attachments-published-count-law] a publish row owns only its remaining files",
    () =>
      Effect.gen(function* () {
        const id = ThreadId.make("published");
        const a = picture(id, 1),
          b = picture(id, 2);
        const item = makeDynamicToolItem(id, TurnItemId.make("published-item"), start, {
          toolName: "cocode_thread_attach",
          output: { publishedAttachments: [a, b] },
        });
        assert.isTrue(canHoldStoredFile(item.type, "cocode_thread_attach"));
        const thread = yield* openThread(id, turnItemUpdatedEvent("published-event", item));
        for (const expected of [[a, b], [b], []]) {
          const row = requirePresent(
            (yield* thread.projection).turnItems.find((t) => t.id === item.id),
          );
          assert.equal(attachmentCountOf(row), expected.length);
          assert.deepEqual(
            storedFilesOf(row),
            expected.map((f) => f.id),
          );
          assert.deepEqual(
            attachmentsOf(row).map((a) => a.key),
            expected.map(keyOf),
          );
          const first = expected[0];
          if (first) yield* thread.remove(first.id, keyOf(first));
        }
      }),
  );
  it.effect(
    "a file leaves the message and the answer first, and the disk after the commit [control:attachments-file-after-record]",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const threadId = ThreadId.make("shared-file");
        const [gone, kept] = [picture(threadId, 1), picture(threadId, 2)];
        const run = makeRun(threadId, RunId.make("shared-file:run"), start);
        const [prompt, ...rest] = userTurn({ run, files: [gone, kept] });
        const next = makeRun(threadId, RunId.make("shared-file:next"), start, {
          ordinal: 2,
          status: "starting",
        });
        const answerId = TurnItemId.make("shared-file:answer");
        const requestId = RuntimeRequestId.make("shared-file:request");
        const thread = yield* openThread(
          threadId,
          requirePresent(prompt),
          ...rest.map((event) =>
            event.type === "message.updated"
              ? { ...event, payload: { ...event.payload, context: contextOf(gone, kept) } }
              : event,
          ),
          turnItemUpdatedEvent(
            `event:${answerId}`,
            makeTurnItem(threadId, answerId, start, {
              type: "user_input_request",
              runId: run.id,
              requestId,
              questions: [],
              questionAnswer: {
                requestId,
                answers: {},
                attachmentsByQuestionId: { first: [gone], second: [kept] },
              },
            }),
          ),
          runEvent("event:shared-file:next", "run.created", next),
        );
        yield* Effect.forEach([gone, kept], thread.store);
        yield* sql`
          INSERT INTO thread_attachment_previews (
            record_id, entry_key, source_revision, mime_type, width, height, created_at, bytes
          ) VALUES (
            ${run.userMessageId}, ${keyOf(gone)}, 'first', 'image/jpeg', 2, 1,
            ${DateTime.formatIso(start)}, ${new Uint8Array([1])}
          )
        `;
        const before = yield* thread.projection;
        yield* TestClock.adjust("1 minute");

        const refusal = yield* thread.remove("while a run starts", keyOf(gone)).pipe(Effect.flip);
        assert.deepEqual(
          { tag: refusal._tag, message: refusal.message, keys: "keys" in refusal && refusal.keys },
          { tag: "OrchestratorAttachmentInUseError", message: IN_USE_TEXT, keys: [keyOf(gone)] },
        );
        yield* thread.cleanUp;
        assert.deepEqual(yield* thread.projection, before);
        assert.isTrue(yield* thread.isStored(gone));

        yield* thread.write(
          runEvent("event:shared-file:ended", "run.updated", {
            ...next,
            status: "completed",
            startedAt: start,
            completedAt: start,
          }),
        );
        const settled = yield* thread.projection;
        const { storedEvents } = yield* thread.remove("after it", keyOf(gone));
        const now = yield* DateTime.now;
        const removedAttachments = [{ key: keyOf(gone), kind: "image" }];
        const after = yield* thread.projection;
        assert.isTrue(yield* thread.isStored(gone));
        assert.deepEqual(
          storedEvents.map(({ event }) => [
            event.type,
            event.cleanup,
            event.removesAttachments,
            event.runId,
          ]),
          [
            ["message.updated", true, true, run.id],
            ["turn-item.updated", true, true, run.id],
            ["turn-item.updated", true, true, run.id],
          ],
        );
        assert.deepEqual(after.thread, settled.thread);
        assert.deepEqual(
          after.messages,
          settled.messages.map((message) => ({
            ...message,
            attachments: [kept],
            removedAttachments,
            ...(message.context === undefined
              ? {}
              : {
                  context: {
                    ...message.context,
                    records: message.context.records.filter((record) => record.label === kept.name),
                  },
                }),
          })),
        );
        assert.deepEqual(
          after.turnItems,
          settled.turnItems.map((item): OrchestrationV2TurnItem =>
            item.type === "user_message"
              ? { ...item, attachments: [kept], removedAttachments, updatedAt: now }
              : item.type === "user_input_request"
                ? {
                    ...item,
                    questionAnswer: {
                      requestId,
                      answers: {},
                      attachmentsByQuestionId: { first: [], second: [kept] },
                    },
                    removedAttachments,
                    updatedAt: now,
                  }
                : item,
          ),
        );
        assert.deepEqual(yield* sql`SELECT record_id FROM thread_attachment_previews`, []);

        yield* thread.cleanUp;
        assert.deepEqual(yield* Effect.forEach([gone, kept], thread.isStored), [false, true]);
      }),
  );

  it.effect.each([
    { owner: "preparing", other: "absent", result: "refused" },
    { owner: "starting", other: "absent", result: "refused" },
    { owner: "running", other: "absent", result: "refused" },
    { owner: "waiting", other: "absent", result: "refused" },
    { owner: "queued", other: "absent", result: "done" },
    { owner: "queued", other: "running", result: "done" },
    { owner: "failed", other: "preparing", result: "refused" },
    { owner: "failed", other: "starting", result: "refused" },
    { owner: "failed", other: "running", result: "done" },
    { owner: "rolled_back", other: "waiting", result: "done" },
    { owner: "interrupted", other: "running", continues: ["manual"], result: "refused" },
    { owner: "interrupted", other: "waiting", continues: ["restart"], result: "refused" },
    { owner: "failed", other: "running", continues: ["usageLimit"], result: "refused" },
    { owner: "cancelled", other: "running", continues: ["restart", "manual"], result: "refused" },
    { owner: "interrupted", other: "completed", continues: ["manual"], result: "done" },
  ] as const satisfies ReadonlyArray<{
    readonly owner: OrchestrationV2Run["status"];
    readonly other: OrchestrationV2Run["status"] | "absent";
    readonly continues?: ReadonlyArray<"manual" | "restart" | "usageLimit">;
    readonly result: "refused" | "done";
  }>)(
    "with the file's run $owner and the other run $other $continues, a removal is $result",
    ({ owner, other, result, ...row }) =>
      Effect.gen(function* () {
        const continues = "continues" in row ? row.continues : [];
        const threadId = ThreadId.make(
          `in-use-${owner}-${other}-${continues.join("-")}`.replace("_", "-"),
        );
        const file = picture(threadId, 1);
        const ownerId = RunId.make(`${threadId}:owner`);
        const between = continues.slice(1).map((kind) =>
          makeRun(threadId, RunId.make(`${threadId}:between`), start, {
            ordinal: 3,
            status: "interrupted",
            [`${kind}ContinuationOfRunId`]: ownerId,
          }),
        );
        const run = makeRun(threadId, ownerId, start, { status: owner });
        const thread = yield* openThread(
          threadId,
          ...userTurn({ run, files: [file] }),
          ...(other === "absent"
            ? []
            : [
                runEvent(
                  `event:${threadId}:other`,
                  "run.created",
                  makeRun(threadId, RunId.make(`${threadId}:other`), start, {
                    ordinal: 2,
                    status: other,
                    ...(continues[0] === undefined
                      ? {}
                      : {
                          [`${continues[0]}ContinuationOfRunId`]: between[0]?.id ?? ownerId,
                        }),
                  }),
                ),
              ]),
          ...between.map((next) => runEvent(`event:${next.id}`, "run.created", next)),
        );
        assert.equal(
          yield* outcomeOf(thread.remove("first", keyOf(file))),
          result === "refused" ? "OrchestratorAttachmentInUseError" : "removed",
        );
        assert.deepEqual(
          (yield* thread.projection).messages.map((message) => message.attachments),
          [result === "refused" ? [file] : []],
        );
      }),
  );

  it.effect("one file in use keeps the whole batch, and the error names only that file", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("mixed-batch");
      const [free, busy] = [picture(threadId, 1), picture(threadId, 2)];
      const ended = makeRun(threadId, RunId.make("mixed-batch:ended"), start);
      const running = makeRun(threadId, RunId.make("mixed-batch:running"), start, {
        ordinal: 2,
        status: "running",
      });
      const messageId = MessageId.make("mixed-batch:reply");
      const reply = { runId: ended.id, text: "Done", attachments: [free] };
      const thread = yield* openThread(
        threadId,
        ...userTurn({ run: ended, files: [] }),
        messageUpdatedEvent(
          "event:mixed-batch:reply",
          makeMessage(threadId, messageId, start, reply),
        ),
        turnItemUpdatedEvent(
          "event:mixed-batch:reply:item",
          makeTurnItem(threadId, TurnItemId.make("mixed-batch:reply:item"), start, {
            ...reply,
            type: "assistant_message",
            messageId,
            streaming: false,
          }),
        ),
        ...userTurn({ run: running, files: [busy] }),
      );
      const held = Effect.map(thread.projection, ({ messages, turnItems }) =>
        [...messages, ...turnItems].flatMap(attachmentsOf).map(({ key }) => key),
      );

      const refusal = yield* thread.remove("both", keyOf(free), keyOf(busy)).pipe(Effect.flip);
      assert.deepEqual("keys" in refusal && refusal.keys, [keyOf(busy)]);
      assert.sameMembers(yield* held, [keyOf(free), keyOf(free), keyOf(busy), keyOf(busy)]);
      yield* thread.remove("free", keyOf(free));
      assert.deepEqual(yield* held, [keyOf(busy), keyOf(busy)]);
    }),
  );

  it.effect(
    "a running turn uses the files that it got from a failed turn, and the pictures until its provider has them",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("handed-files");
        const [image, unsent] = [picture(threadId, 1), picture(threadId, 2)];
        const recording: ChatFileAttachment = {
          type: "file",
          id: picture(threadId, 3).id,
          name: "recording.wav",
          mimeType: "audio/wav",
          sizeBytes: 5,
        };
        const failed = makeRun(threadId, RunId.make("handed-files:failed"), start, {
          status: "failed",
        });
        const running = makeRun(threadId, RunId.make("handed-files:running"), start, {
          ordinal: 2,
          status: "running",
        });
        const thread = yield* openThread(
          threadId,
          ...userTurn({ run: failed, files: [image, unsent, recording] }),
          runEvent("event:handed-files:running", "run.created", running),
          attemptEvent(running, { replayedAttachmentIds: [image.id, recording.id] }),
        );
        const keysInUse = thread.remove("all", keyOf(image), keyOf(unsent), keyOf(recording)).pipe(
          Effect.flip,
          Effect.map((refusal) => "keys" in refusal && refusal.keys),
        );
        assert.deepEqual(yield* keysInUse, [keyOf(image), keyOf(recording)]);
        yield* thread.write(providerTurnEvent(running, { promptDropped: true }));
        assert.deepEqual(yield* keysInUse, [keyOf(image), keyOf(recording)]);
        yield* thread.write(
          providerTurnEvent(running, {
            id: ProviderTurnId.make("handed-files:delivered"),
            ordinal: 2,
            status: "running",
          }),
        );
        assert.deepEqual(yield* keysInUse, [keyOf(recording)]);
        yield* thread.remove("pictures", keyOf(image), keyOf(unsent));
        yield* thread.write(
          runEvent("event:handed-files:stopped", "run.updated", {
            ...running,
            status: "interrupted",
            completedAt: start,
          }),
          runEvent(
            "event:handed-files:resumed",
            "run.created",
            makeRun(threadId, RunId.make("handed-files:resumed"), start, {
              ordinal: 3,
              status: "running",
              manualContinuationOfRunId: running.id,
            }),
          ),
        );
        assert.deepEqual(yield* keysInUse, [keyOf(recording)]);
        assert.deepEqual(
          (yield* thread.projection).messages.map((message) => message.attachments),
          [[recording]],
        );
      }),
  );

  it.effect.each([
    { handoff: "prepared for", given: true, result: "OrchestratorAttachmentInUseError" },
    { handoff: "delivered to", given: true, result: "OrchestratorAttachmentInUseError" },
    { handoff: "delivered before", given: false, result: "removed" },
  ] as const)(
    "with its path in a handoff $handoff the running turn of a fork, a removal gives $result",
    ({ handoff, given, result }) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`path-${handoff}`.replaceAll(" ", "-"));
        const forkId = ThreadId.make(`${threadId}-fork`);
        const file = picture(threadId, 1);
        const run = makeRun(threadId, RunId.make(`${threadId}:run`), start);
        const earlier = makeRun(forkId, RunId.make(`${threadId}:earlier`), start);
        const running = makeRun(forkId, RunId.make(`${threadId}:running`), start, {
          ordinal: 2,
          status: "running",
        });
        const toProviderThreadId = ProviderThreadId.make(`${threadId}:provider-thread`);
        const thread = yield* openThread(threadId, ...userTurn({ run, files: [file] }));
        yield* openThread(
          forkId,
          runEvent(`event:${earlier.id}`, "run.created", earlier),
          runEvent(`event:${running.id}`, "run.created", running),
          {
            id: EventId.make(`event:${threadId}:handoff`),
            type: "context-handoff.updated",
            threadId: forkId,
            occurredAt: start,
            payload: {
              id: ContextHandoffId.make(`${threadId}:handoff`),
              threadId: forkId,
              targetRunId: handoff === "prepared for" ? running.id : earlier.id,
              fromProviderThreadIds: [],
              toProviderThreadId,
              coveredRunOrdinals: { from: 1, to: 1 },
              strategy: "fork_delta_summary",
              status: "ready",
              summaryMessageId: null,
              summaryText: `[Pasted text: {"path":"/files/${file.id}.txt"}]`,
              ...(handoff === "prepared for"
                ? {}
                : {
                    delivery: {
                      nativeThreadId: "native",
                      status: "inline",
                      runId: given ? running.id : earlier.id,
                      itemIds: [],
                    },
                  }),
              createdByProviderInstanceId: null,
              createdAt: start,
              updatedAt: start,
            },
          },
        );
        assert.equal(yield* outcomeOf(thread.remove("path", keyOf(file))), result);
      }),
  );

  it.effect("the same command passes after the turn that has no run ends", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("native-subagent");
      const item = makeDynamicToolItem(threadId, TurnItemId.make("native-subagent:shot"), start, {
        toolName: "mcp__device_screenshot",
        output: { content: [{ type: "image", mimeType: "image/png", data: "AAAA" }] },
      });
      const turn = makeNode(threadId, NodeId.make("native-subagent:turn"), start, {
        kind: "root_turn",
      });
      const thread = yield* openThread(
        threadId,
        turnItemUpdatedEvent("event:native-subagent:shot", item),
        nodeUpdatedEvent("event:native-subagent:turn", turn),
      );
      const remove = thread.remove("shot", `tool-image:0:${item.id}`);
      assert.equal(yield* outcomeOf(remove), "OrchestratorAttachmentInUseError");
      yield* thread.write(
        nodeUpdatedEvent("event:native-subagent:ended", {
          ...turn,
          status: "completed",
          completedAt: start,
        }),
      );
      assert.equal(yield* outcomeOf(remove), "removed");
      const [stored] = (yield* thread.projection).turnItems;
      assert.deepEqual(stored?.type === "dynamic_tool" ? stored.output : undefined, {
        content: [{ type: "image", mimeType: "image/png" }],
      });
    }),
  );

  it.effect("a file leaves the answer to a questionnaire of an MCP tool", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("questionnaire");
      const file = picture(threadId, 1);
      const requestId = questionId(threadId);
      const thread = yield* openThread(
        threadId,
        questionEvent(threadId, "pending"),
        turnItemUpdatedEvent(
          "event:questionnaire:answer",
          makeTurnItem(threadId, TurnItemId.make("questionnaire:answer"), start, {
            type: "user_input_request",
            requestId,
            questions: [],
            questionAnswer: {
              requestId,
              answers: {},
              attachmentsByQuestionId: { first: [file] },
            },
          }),
        ),
      );
      yield* thread.write(questionEvent(threadId, "resolved"));
      yield* thread.store(file);

      yield* thread.remove("answer", keyOf(file));
      yield* thread.cleanUp;
      assert.deepEqual(
        (yield* thread.projection).turnItems.map((item) =>
          item.type === "user_input_request"
            ? item.questionAnswer?.attachmentsByQuestionId
            : undefined,
        ),
        [{ first: [] }],
      );
      assert.isFalse(yield* thread.isStored(file));
    }),
  );

  it.effect.each([
    {
      result: "page",
      toolName: "mcp__cocode__html_render",
      outputOf: (attachmentId: string) => ({
        htmlRender: { attachmentId, title: "Report", height: 400 },
      }),
    },
    {
      result: "recording",
      toolName: "mcp__cocode__preview_recording_stop",
      outputOf: (id: string) => ({ id, path: "/files/recording.mp4" }),
    },
    {
      result: "code-mode",
      toolName: "execute",
      outputOf: (attachmentId: string) =>
        JSON.stringify({ htmlRender: { attachmentId, title: "Report", height: 400 } }),
    },
  ])("the file of a $result result leaves the tool row and the disk", (stored) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(`stored-${stored.result}`);
      const file = picture(threadId, 1);
      const thread = yield* openThread(
        threadId,
        turnItemUpdatedEvent(
          `event:${threadId}:item`,
          makeDynamicToolItem(threadId, TurnItemId.make(`${threadId}:item`), start, {
            toolName: stored.toolName,
            output: stored.outputOf(file.id),
          }),
        ),
      );
      yield* thread.store(file);

      const { storedEvents } = yield* thread.remove("file", keyOf(file));
      yield* thread.cleanUp;
      assert.equal(storedEvents.length, 1);
      assert.deepEqual((yield* thread.projection).turnItems.flatMap(attachmentsOf), []);
      assert.isFalse(yield* thread.isStored(file));
    }),
  );

  it.effect.each([
    { prompt: "queued", text: "/logout", result: "refused" },
    { prompt: "queued", text: " ", result: "refused" },
    { prompt: "queued", text: "Read /logout", result: "done" },
    { prompt: "queued", text: chipsOf(1, 2), result: "refused" },
    { prompt: "queued", text: `Read ${chipsOf(1, 2)}`, result: "done" },
    { prompt: "an unread steer", text: "/logout", result: "refused" },
    { prompt: "cancelled in the queue", text: "/logout", result: "done" },
    { prompt: "never prepared", text: "/logout", result: "refused", accepts: "retry" },
    {
      prompt: "never prepared",
      later: "running",
      text: "/logout",
      result: "refused",
      accepts: "retry",
    },
    {
      prompt: "never prepared",
      blockedBy: "an archive",
      text: "/logout",
      result: "refused",
      accepts: "retry",
    },
    { prompt: "never prepared", later: "completed", text: "", result: "refused", accepts: "retry" },
    { prompt: "refused by the provider", text: "/logout", result: "done" },
    { prompt: "dropped by a stop", text: "/logout", result: "refused", accepts: "Continue" },
    { prompt: "never prepared", blockedBy: "a move", text: "/logout", result: "done" },
    { prompt: "never prepared", blockedBy: "a delete", text: "/logout", result: "done" },
    { prompt: "an unread steer", blockedBy: "a delete", text: "", result: "done" },
    { prompt: "dropped by a stop", blockedBy: "a move", text: "", result: "done" },
    {
      prompt: "dropped by a stop",
      blockedBy: "an archive",
      text: "/logout",
      result: "refused",
      accepts: "Continue",
    },
    {
      prompt: "dropped by a stop",
      blockedBy: "a pending request",
      text: "",
      result: "refused",
      accepts: "Continue",
    },
    { prompt: "dropped by a stop", text: "Read /logout", result: "done", accepts: "Continue" },
    { prompt: "dropped by a stop", later: "completed", text: "/logout", result: "done" },
    {
      prompt: "dropped by a stop",
      later: "stopped Continue",
      text: "/logout",
      result: "refused",
      accepts: "Continue",
    },
    { prompt: "read before a stop", text: "/logout", result: "done", accepts: "Continue" },
  ] as const satisfies ReadonlyArray<{
    readonly prompt: keyof typeof promptStatus;
    readonly later?: keyof typeof laterStatus;
    readonly blockedBy?: "an archive" | "a pending request" | "a move" | "a delete";
    readonly text: string;
    readonly result: "refused" | "done";
    readonly accepts?: "Continue" | "retry";
  }>)("the last file of '$text', $prompt, then $later, behind $blockedBy: $result", (row) =>
    Effect.gen(function* () {
      const { prompt, text, result } = row;
      const later = "later" in row ? row.later : undefined;
      const blockedBy = "blockedBy" in row ? row.blockedBy : undefined;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(
        `${prompt}-${later ?? blockedBy ?? "last"}-${text.length}`.replaceAll(" ", "-"),
      );
      const [first, last] = [picture(threadId, 1), picture(threadId, 2)];
      const run = makeRun(threadId, RunId.make(`${threadId}:run`), start, {
        status: promptStatus[prompt],
        completedAt: prompt === "queued" ? null : start,
        ...(prompt === "never prepared" ? neverPrepared(threadId) : {}),
      });
      const next = makeRun(threadId, RunId.make(`${threadId}:next`), start, {
        ordinal: 2,
        status: laterStatus[later ?? "completed"],
        completedAt: later === "running" ? null : start,
        ...(later === "stopped Continue" ? { manualContinuationOfRunId: run.id } : {}),
      });
      const started = prompt.endsWith("stop") || prompt === "an unread steer";
      const thread = yield* openThread(
        threadId,
        ...userTurn({ run, files: [first, last], text }).map((event) => {
          if (event.type === "message.updated") {
            return { ...event, payload: { ...event.payload, context: contextOf(first, last) } };
          }
          return prompt === "an unread steer" &&
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message"
            ? {
                ...event,
                payload: {
                  ...event.payload,
                  status: "pending" as const,
                  inputIntent: "steer" as const,
                },
              }
            : event;
        }),
        attemptEvent(run, { startedAt: started ? start : null }),
        ...(started
          ? [providerTurnEvent(run, prompt === "dropped by a stop" ? { promptDropped: true } : {})]
          : []),
        ...(prompt === "never prepared" ? failedPreparation(run) : []),
        ...(later === undefined
          ? []
          : [
              ...userTurn({ run: next, files: [], text: "Go on." }),
              attemptEvent(next, { startedAt: null }),
            ]),
      );
      const becomes = (
        type:
          | "thread.archived"
          | "thread.unarchived"
          | "thread.deleted"
          | "thread.metadata-updated",
        fields: Partial<OrchestrationV2AppThread> = {},
      ): OrchestrationV2DomainEvent => ({
        ...threadCreatedEvent(`event:${threadId}:${type}`, makeThread(threadId, start, fields)),
        type,
      });
      if (blockedBy === "an archive") {
        yield* thread.write(becomes("thread.archived", { archivedAt: start }));
      }
      if (blockedBy === "a delete") {
        yield* thread.write(becomes("thread.deleted", { deletedAt: start }));
      }
      if (blockedBy === "a move") {
        yield* thread.write(
          becomes("thread.metadata-updated", {
            handoff: {
              state: "departed",
              handoffId: "handoff",
              environmentId: EnvironmentId.make("studio"),
              label: "Studio",
              threadId,
            },
          }),
        );
      }
      if (blockedBy === "a pending request") {
        yield* thread.write(questionEvent(threadId, "pending"));
      }
      yield* thread.remove("first", keyOf(first));
      const removal = yield* thread.remove("last", keyOf(last)).pipe(
        Effect.match({
          onSuccess: () => "removed",
          onFailure: (error) => ("reason" in error ? [error.reason, error.message] : error._tag),
        }),
      );
      assert.deepEqual(
        removal,
        result === "refused" ? ["message-not-sent", NOT_SENT_TEXT] : "removed",
      );
      assert.deepEqual(
        (yield* thread.projection).messages.map((message) => message.attachments),
        [result === "refused" ? [last] : [], ...(later === undefined ? [] : [[]])],
      );
      if (run.status !== "failed" && run.status !== "interrupted") return;
      if (blockedBy === "a move" || blockedBy === "a delete") return;

      if (blockedBy === "an archive") yield* thread.write(becomes("thread.unarchived"));
      if (blockedBy === "a pending request") {
        yield* thread.write(questionEvent(threadId, "resolved"));
      }
      if (later === "running") {
        yield* thread.write(
          runEvent(`event:${next.id}:ended`, "run.updated", {
            ...next,
            status: "completed",
            completedAt: start,
          }),
        );
      }
      const retried = yield* outcomeOf(
        orchestrator.dispatch({
          type: "prepared-run.retry",
          commandId: CommandId.make(`${threadId}:retry`),
          threadId,
          runId: run.id,
        }),
      );
      const continued = yield* outcomeOf(
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:continue`),
          threadId,
          messageId: MessageId.make(`${threadId}:continue`),
          text: "",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          manualContinuationOfRunId: later === "stopped Continue" ? next.id : run.id,
          createdBy: "user",
          creationSource: "web",
        }),
      );
      assert.deepEqual(
        { retried, continued },
        {
          retried:
            "accepts" in row && row.accepts === "retry" ? "removed" : "OrchestratorDispatchError",
          continued:
            "accepts" in row && row.accepts === "Continue"
              ? "removed"
              : "OrchestratorDispatchError",
        },
      );
    }),
  );

  it.effect(
    "a retry and an unknown key change nothing more [control:attachments-remove-retry]",
    () =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const threadId = ThreadId.make("retried");
        const file = picture(threadId, 1);
        const run = makeRun(threadId, RunId.make("retried:run"), start);
        const thread = yield* openThread(threadId, ...userTurn({ run, files: [file] }));
        const first = yield* thread.remove("one", keyOf(file));
        const after = yield* thread.projection;
        yield* TestClock.adjust("1 minute");

        assert.deepEqual(yield* thread.remove("one", keyOf(file)), { ...first, replayed: true });
        const again = yield* thread.remove(
          "two",
          keyOf(file),
          keyOf(picture(threadId, 2)),
          "tool-image:0:unknown",
          "saved-screenshot:unknown",
        );
        assert.deepEqual(again.storedEvents, []);
        assert.deepEqual(yield* thread.projection, after);
        const queued = yield* Effect.forEach(["one", "two"], (commandId) =>
          outbox.listByCommandId(CommandId.make(`${threadId}:${commandId}`)),
        );
        assert.deepEqual(
          queued.map((effects) => effects.map(({ request }) => request)),
          [
            [
              {
                type: "attachment.cleanup",
                attachmentIds: [DeletableAttachmentId.make(file.id)],
                skipReferenced: true,
              },
            ],
            [],
          ],
        );
      }),
  );

  it.effect(
    "a removal deletes only the files that CoCode stored for the thread [control:attachments-disk-untouched]",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const threadId = ThreadId.make("own-files");
        const otherThreadId = ThreadId.make("files-of-another-thread");
        const [own, foreign] = [picture(threadId, 1), picture(otherThreadId, 1)];
        yield* openThread(
          otherThreadId,
          ...userTurn({
            run: makeRun(otherThreadId, RunId.make("files-of-another-thread:run"), start),
            files: [foreign],
          }),
        );
        const run = makeRun(threadId, RunId.make("own-files:run"), start);
        const userDisk = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cocode-user-disk-" });
        const screenshot = "browser-screenshot-orders-1-abcdef12.png";
        const opened = path.join(userDisk, "opened.png");
        const shown = path.join(userDisk, "shown.png");
        const outside = path.join(userDisk, "userdata", "browser-artifacts", screenshot);
        const saved = path.join(config.browserArtifactsDir, screenshot);
        const neighbor = path.join(config.browserArtifactsDir, "browser-screenshot-other-2.png");
        for (const directory of [path.dirname(outside), config.browserArtifactsDir]) {
          yield* fileSystem.makeDirectory(directory, { recursive: true });
        }
        const image = { type: "image", mimeType: "image/png", data: "AAAA" };
        const tool = (name: string, fields: Parameters<typeof makeDynamicToolItem>[3]) =>
          makeDynamicToolItem(threadId, TurnItemId.make(`own-files:${name}`), start, {
            runId: run.id,
            ...fields,
          });
        const openedItem = tool("opened", {
          toolName: "Read",
          viewedImagePath: opened,
          output: { content: [image] },
        });
        const savedItem = tool("saved", {
          toolName: "mcp__cocode__preview_snapshot",
          output: { screenshotPath: outside, title: "Orders" },
        });
        const thread = yield* openThread(
          threadId,
          ...userTurn({ run, files: [own, foreign] }),
          messageUpdatedEvent(
            "event:own-files:reply",
            makeMessage(threadId, MessageId.make("own-files:reply"), start, {
              runId: run.id,
              text: `![shown](${shown})`,
              mediaSizes: { [shown]: { width: 1, height: 1 } },
            }),
          ),
          turnItemUpdatedEvent("event:own-files:opened", openedItem),
          turnItemUpdatedEvent("event:own-files:saved", savedItem),
        );
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("own-files:archive"),
          threadId,
        });
        yield* Effect.forEach([own, foreign], thread.store);
        const files = [
          thread.pathOf(own),
          saved,
          thread.pathOf(foreign),
          opened,
          shown,
          outside,
          neighbor,
        ];
        yield* Effect.forEach(files.slice(1), (file) => fileSystem.writeFileString(file, "bytes"));

        yield* thread.remove(
          "all",
          keyOf(own),
          keyOf(foreign),
          `tool-image:0:${openedItem.id}`,
          `saved-screenshot:${savedItem.id}`,
        );
        yield* thread.cleanUp;

        assert.deepEqual(yield* Effect.forEach(files, fileSystem.exists), [
          false,
          false,
          true,
          true,
          true,
          true,
          true,
        ]);
        const { messages, turnItems } = yield* thread.projection;
        assert.deepEqual(
          messages.map(({ attachments, mediaSizes }) => ({ attachments, mediaSizes })),
          [
            { attachments: [], mediaSizes: undefined },
            { attachments: [], mediaSizes: { [shown]: { width: 1, height: 1 } } },
          ],
        );
        assert.deepEqual(
          turnItems.flatMap((item) =>
            item.type === "dynamic_tool" ? [[item.output, item.viewedImagePath]] : [],
          ),
          [
            [{ content: [{ type: "image", mimeType: "image/png" }] }, undefined],
            [{ title: "Orders" }, undefined],
          ],
        );
        assert.isTrue(
          Option.isNone(
            decodeCommand({
              type: "thread.attachments.remove",
              commandId: "shown",
              threadId,
              keys: [`shown-image:0123456789abcdef:own-files:reply`],
            }),
          ),
        );
      }),
  );

  it.effect.each([
    { file: "of its own thread", made: "own", named: (id: string) => id, onDisk: false },
    { file: "of its fork source", made: "source", named: (id: string) => id, onDisk: false },
    { file: "of another live thread", made: "other", named: (id: string) => id, onDisk: true },
    { file: "in upper case", made: "own", named: (id: string) => id.toUpperCase(), onDisk: true },
    { file: "with ./", made: "own", named: (id: string) => `./${id}`, onDisk: true },
    { file: "of a pending upload", made: "pending", named: (id: string) => id, onDisk: true },
    {
      file: "of an MCP App that its fork source shows",
      made: "source",
      named: (id: string) => id,
      app: true,
      onDisk: true,
    },
  ] as const)(
    "after a removal of a file $file that only a tool row names, on disk is $onDisk",
    ({ file: name, made, named, onDisk, ...row }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sourceId = ThreadId.make(`source-${name.replaceAll(/[^a-z]+/gi, "-")}`);
        const threadId = ThreadId.make(`fork-${sourceId}`);
        const makers = { own: threadId, source: sourceId, other: "other", pending: "pending" };
        const file = picture(ThreadId.make(makers[made]), 1);
        const run = makeRun(sourceId, RunId.make(`${sourceId}:run`), start);
        const source = yield* openThread(
          sourceId,
          ...userTurn({ run, files: [] }),
          ...("app" in row
            ? [
                turnItemUpdatedEvent(
                  `event:${sourceId}:app`,
                  makeDynamicToolItem(sourceId, TurnItemId.make(`${sourceId}:app`), start, {
                    runId: run.id,
                    toolName: "mcp__maps__show",
                    output: { cocodeMcpApp: mcpApp(file.id) },
                  }),
                ),
              ]
            : []),
        );
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`${threadId}:fork`),
          sourceThreadId: sourceId,
          targetThreadId: threadId,
          sourcePoint: { type: "run", runId: run.id },
          createdBy: "user",
          creationSource: "web",
        });
        const item = makeDynamicToolItem(threadId, TurnItemId.make(`${threadId}:item`), start, {
          toolName: "mcp__cocode__html_render",
          output: { htmlRender: { attachmentId: named(file.id), title: "Report", height: 400 } },
        });
        yield* source.write(turnItemUpdatedEvent(`event:${item.id}`, item));
        yield* source.store(file);

        yield* orchestrator.dispatch({
          type: "thread.attachments.remove",
          commandId: CommandId.make(`${threadId}:remove`),
          threadId,
          keys: [`attachment:${named(file.id)}`],
        });
        yield* source.cleanUp;
        const { turnItems } = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(turnItems.filter(({ id }) => id === item.id).map(attachmentsOf), [[]]);
        assert.equal(yield* source.isStored(file), onDisk);
      }),
  );

  it.effect.each([
    {
      toolName: "mcp__cocode__html_render",
      outputOf: (attachmentId: string) => ({
        htmlRender: { attachmentId, title: "Report", height: 400 },
      }),
      agents: ["page-checker"],
    },
    {
      toolName: "mcp__cocode__preview_recording_stop",
      outputOf: (id: string) => ({ id }),
      agents: ["recorder", "helper-of-the-recorder"],
    },
  ])("a provider subagent's file of $toolName leaves the disk ($agents)", (row) =>
    Effect.gen(function* () {
      const parentId = ThreadId.make(`drives-${row.agents.join("-")}`);
      const file = picture(parentId, 1);
      const parent = yield* openThread(parentId);
      yield* parent.store(file);
      const agentIds = row.agents.map((name) => ThreadId.make(name));
      yield* Effect.forEach(agentIds, (agentId, index) =>
        parent.write(
          threadCreatedEvent(
            `event:${agentId}`,
            makeThread(agentId, start, {
              createdBy: "agent",
              creationSource: "provider",
              lineage: {
                parentThreadId: agentIds[index - 1] ?? parentId,
                relationshipToParent: "subagent",
                rootThreadId: parentId,
              },
            }),
          ),
        ),
      );
      const agentId = requirePresent(agentIds.at(-1));
      const item = makeDynamicToolItem(agentId, TurnItemId.make(`${agentId}:item`), start, {
        toolName: row.toolName,
        output: row.outputOf(file.id),
      });
      yield* parent.write(turnItemUpdatedEvent(`event:${item.id}`, item));

      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.attachments.remove",
        commandId: CommandId.make(`${agentId}:remove`),
        threadId: agentId,
        keys: [keyOf(file)],
      });
      yield* parent.cleanUp;
      assert.isFalse(yield* parent.isStored(file));
    }),
  );

  it.effect.each([
    { held: "path", key: "saved-screenshot", reader: "own" },
    { held: "path and picture", key: "tool-image:0", reader: "own" },
    { held: "path", key: "saved-screenshot", reader: "another" },
    { held: "path", key: "saved-screenshot", reader: "deleted but forked" },
    { held: "path", key: "saved-screenshot", reader: "deleted" },
  ] as const)(
    "a screenshot whose row holds the $held also leaves the reply of the $reader thread",
    ({ held, key, reader }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const fileSystem = yield* FileSystem.FileSystem;
        const name = `${held}-${reader}`.replaceAll(" ", "-");
        const saved = yield* storeScreenshot(name);
        const threadId = ThreadId.make(`shot-${name}`);
        const readerId = reader === "own" ? threadId : ThreadId.make(`reader-${name}`);
        const itemId = TurnItemId.make(`${threadId}:shot`);
        const run = makeRun(readerId, RunId.make(`${readerId}:run`), start);
        const replyId = MessageId.make(`${readerId}:reply`);
        const text = `![Orders](${saved}) ![Flow](docs/flow.png)`;
        const mediaSizes = { [saved]: size, "docs/flow.png": size };
        const events = [
          ...userTurn({ run, files: [] }),
          ...replyEvents(readerId, replyId, { runId: run.id, text, mediaSizes }),
        ];
        const thread = yield* openThread(
          threadId,
          turnItemUpdatedEvent(
            `event:${itemId}`,
            makeDynamicToolItem(threadId, itemId, start, {
              toolName: "mcp__cocode__preview_snapshot",
              output: {
                content:
                  held === "path" ? [] : [{ type: "image", mimeType: "image/png", data: "AAAA" }],
                structuredContent: { screenshotPath: saved },
              },
            }),
          ),
          ...(reader === "own" ? events : []),
        );
        if (reader !== "own") yield* openThread(readerId, ...events);
        if (reader === "deleted but forked") {
          yield* orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make(`${readerId}:fork`),
            sourceThreadId: readerId,
            targetThreadId: ThreadId.make(`${readerId}-fork`),
            sourcePoint: { type: "run", runId: run.id },
            createdBy: "user",
            creationSource: "web",
          });
        }
        if (reader.startsWith("deleted")) {
          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`${readerId}:delete`),
            threadId: readerId,
          });
        }
        const shown = `saved-screenshot:${requirePresent(savedScreenshotName(saved))}`;
        const [kept] = shownImagesOf({ id: replyId, threadId: readerId, mediaSizes });
        for (const entryKey of [shown, requirePresent(kept).key]) {
          yield* sql`
            INSERT INTO thread_attachment_previews (
              record_id, entry_key, source_revision, mime_type, width, height, created_at, bytes
            ) VALUES (
              ${replyId}, ${entryKey}, 'first', 'image/jpeg', 2, 1,
              ${DateTime.formatIso(start)}, ${new Uint8Array([1])}
            )
          `;
        }

        const { storedEvents } = yield* thread.remove("shot", `${key}:${itemId}`);
        const isRewritten = reader !== "deleted";
        assert.deepEqual(
          storedEvents.map(({ event }) => `${event.type} ${event.threadId}`),
          [
            `turn-item.updated ${threadId}`,
            ...(isRewritten
              ? [`message.updated ${readerId}`, `turn-item.updated ${readerId}`]
              : []),
          ],
        );
        assert.equal(
          (yield* sql`SELECT 1 FROM thread_attachment_previews WHERE record_id = ${replyId}`)
            .length,
          isRewritten ? 0 : 2,
        );
        yield* thread.cleanUp;
        assert.isFalse(yield* fileSystem.exists(saved));
        if (!isRewritten) return;
        const { messages, turnItems } = yield* orchestrator.getThreadProjection(readerId);
        const reply = {
          text,
          mediaSizes: { "docs/flow.png": size },
          removedAttachments: [{ key: shown, kind: "image" }],
        };
        assert.deepEqual(
          [
            ...messages.filter((message) => message.id === replyId),
            ...turnItems.filter((item) => item.type === "assistant_message"),
          ].map(({ text, mediaSizes, removedAttachments }) => ({
            text,
            mediaSizes,
            removedAttachments,
          })),
          [reply, reply],
        );
      }),
  );

  it.effect.each([
    { row: "is gone", hasRow: false },
    { row: "is in another thread", hasRow: true },
  ])("a reply loses its screenshot, whose row $row", ({ row, hasRow }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const name = `row-${row.replaceAll(" ", "-")}`;
      const saved = yield* storeScreenshot(name);
      const file = requirePresent(savedScreenshotName(saved));
      const threadId = ThreadId.make(name);
      const run = makeRun(threadId, RunId.make(`${name}:run`), start);
      const thread = yield* openThread(
        threadId,
        ...userTurn({ run, files: [] }),
        ...replyEvents(threadId, MessageId.make(`${name}:reply`), {
          runId: run.id,
          text: `![Orders](${saved})`,
          mediaSizes: {
            [saved]: size,
            [`../home/userdata/browser-artifacts/${file}`]: size,
            "docs/flow.png": size,
          },
        }),
      );
      if (hasRow) {
        const otherId = ThreadId.make(`${name}:owner`);
        yield* openThread(
          otherId,
          turnItemUpdatedEvent(
            `event:${name}:shot`,
            makeDynamicToolItem(otherId, TurnItemId.make(`${name}:shot`), start, {
              toolName: "mcp__cocode__preview_snapshot",
              output: { screenshotPath: saved },
            }),
          ),
        );
      }
      yield* thread.remove("shot", `saved-screenshot:${file}`);
      yield* thread.cleanUp;

      const { messages } = yield* thread.projection;
      assert.deepEqual(messages.at(-1)?.mediaSizes, { "docs/flow.png": size });
      assert.deepEqual(messages.at(-1)?.removedAttachments, [
        { key: `saved-screenshot:${file}`, kind: "image" },
      ]);
      assert.equal(yield* fileSystem.exists(saved), hasRow);
    }),
  );

  it.effect("a screenshot that another thread also saved stays in the replies of that thread", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const saved = yield* storeScreenshot("saved-twice");
      const threads = yield* Effect.forEach(["first", "second"], (name) => {
        const threadId = ThreadId.make(`saved-twice-${name}`);
        const itemId = TurnItemId.make(`${threadId}:shot`);
        return Effect.map(
          openThread(
            threadId,
            turnItemUpdatedEvent(
              `event:${itemId}`,
              makeDynamicToolItem(threadId, itemId, start, {
                toolName: "mcp__cocode__preview_snapshot",
                output: { screenshotPath: saved },
              }),
            ),
            ...replyEvents(threadId, MessageId.make(`${threadId}:reply`), {
              text: "Saved",
              mediaSizes: { [saved]: size },
            }),
          ),
          (thread) => ({ threadId, remove: thread.remove("shot", `saved-screenshot:${itemId}`) }),
        );
      });
      const shown = Effect.forEach(threads, ({ threadId }) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ messages }) =>
          messages.map(({ mediaSizes }) => Object.keys(mediaSizes ?? {})),
        ),
      );
      const [first, second] = threads.map(({ remove }) => remove);
      yield* requirePresent(first);
      assert.deepEqual(yield* shown, [[[]], [[saved]]]);
      yield* requirePresent(second);
      assert.deepEqual(yield* shown, [[[]], [[]]]);
    }),
  );

  it.effect.each(["own", "another"] as const)(
    "a row of the %s thread that opened a deleted screenshot keeps only its own bytes",
    (reader) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const saved = yield* storeScreenshot(`opened-by-${reader}`);
        const threadId = ThreadId.make(`opened-by-${reader}`);
        const readerId = reader === "own" ? threadId : ThreadId.make("opens-a-screenshot");
        const itemId = TurnItemId.make(`${threadId}:shot`);
        const opened = (
          name: string,
          output: unknown,
          status: "completed" | "running" = "completed",
        ) => {
          const item = makeDynamicToolItem(readerId, TurnItemId.make(`${reader}:${name}`), start, {
            toolName: "Read",
            status,
            viewedImagePath: saved,
            viewedImageDimensions: { width: 2, height: 1 },
            output,
          });
          return turnItemUpdatedEvent(`event:${item.id}`, item);
        };
        const image = { type: "image", mimeType: "image/png" };
        const events = [
          opened("with-bytes", { content: [{ ...image, data: "AAAA" }] }),
          opened("without-bytes", { content: [image] }),
          opened("without-image", {}),
          opened("without-result", {}, "running"),
        ];
        const thread = yield* openThread(
          threadId,
          turnItemUpdatedEvent(
            `event:${itemId}`,
            makeDynamicToolItem(threadId, itemId, start, {
              toolName: "mcp__cocode__preview_snapshot",
              output: { screenshotPath: saved },
            }),
          ),
          ...(reader === "own" ? events : []),
        );
        if (reader !== "own") yield* openThread(readerId, ...events);

        const { storedEvents } = yield* thread.remove("shot", `saved-screenshot:${itemId}`);
        assert.equal(storedEvents.length, 3);
        const { turnItems } = yield* orchestrator.getThreadProjection(readerId);
        assert.deepEqual(
          turnItems.flatMap((item) =>
            item.type === "dynamic_tool" && item.toolName === "Read"
              ? [[item.id, item.output, item.viewedImagePath, item.removedAttachments]]
              : [],
          ),
          [
            [`${reader}:with-bytes`, { content: [{ ...image, data: "AAAA" }] }, saved, undefined],
            [
              `${reader}:without-bytes`,
              { content: [image] },
              undefined,
              [{ key: `tool-image:0:${reader}:without-bytes`, kind: "image" }],
            ],
            [
              `${reader}:without-image`,
              {},
              undefined,
              [{ key: `tool-image:0:${reader}:without-image`, kind: "image" }],
            ],
            [`${reader}:without-result`, {}, saved, undefined],
          ],
        );
      }),
  );

  it.effect("two removals at once both leave the reply that shows their screenshots", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parentId = ThreadId.make("shows-two");
      const replyId = MessageId.make("shows-two:reply");
      const children = yield* Effect.forEach(["left", "right"], (name) =>
        Effect.gen(function* () {
          const saved = yield* storeScreenshot(`shows-two-${name}`);
          const threadId = ThreadId.make(`shows-two-${name}`);
          const itemId = TurnItemId.make(`${threadId}:shot`);
          const thread = yield* openThread(
            threadId,
            turnItemUpdatedEvent(
              `event:${itemId}`,
              makeDynamicToolItem(threadId, itemId, start, {
                toolName: "mcp__cocode__preview_snapshot",
                output: { screenshotPath: saved },
              }),
            ),
          );
          return { saved, remove: thread.remove("shot", `saved-screenshot:${itemId}`) };
        }),
      );
      yield* openThread(
        parentId,
        ...replyEvents(parentId, replyId, {
          text: "Both",
          mediaSizes: Object.fromEntries(children.map(({ saved }) => [saved, size])),
        }),
      );
      yield* Effect.forEach(children, ({ remove }) => remove, { concurrency: "unbounded" }).pipe(
        Effect.provideService(Scheduler.MaxOpsBeforeYield, 1),
      );
      const { messages } = yield* orchestrator.getThreadProjection(parentId);
      assert.deepEqual(
        messages.map(({ mediaSizes, removedAttachments }) => [
          mediaSizes,
          removedAttachments?.length,
        ]),
        [[{}, 2]],
      );
    }),
  );

  it.effect.each(["message", "page", "saved-screenshot"] as const)(
    "a file that a %s of two threads names goes with the one of its maker",
    (kind) =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const [reader, maker] = ["reader", "maker"].map((name) =>
          ThreadId.make(`two-threads-${kind}-${name}`),
        );
        const file = picture(requirePresent(maker), 1);
        const name = `browser-screenshot-${kind}-1-abcdef12.png`;
        const saved = path.join(config.browserArtifactsDir, name);
        const open = (threadId: ThreadId) => {
          const itemId = TurnItemId.make(`${threadId}:item`);
          const tool = (toolName: string, output: unknown) =>
            openThread(
              threadId,
              turnItemUpdatedEvent(
                `event:${itemId}`,
                makeDynamicToolItem(threadId, itemId, start, { toolName, output }),
              ),
            );
          switch (kind) {
            case "message":
              return openThread(
                threadId,
                ...userTurn({
                  run: makeRun(threadId, RunId.make(`${threadId}:run`), start),
                  files: [file],
                }),
              );
            case "page":
              return tool("mcp__cocode__html_render", {
                htmlRender: { attachmentId: file.id, title: "Report", height: 400 },
              });
            case "saved-screenshot":
              return tool("mcp__cocode__preview_snapshot", { screenshotPath: saved });
          }
        };
        const threads = yield* Effect.forEach([reader, maker].map(requirePresent), (threadId) =>
          Effect.map(open(threadId), (thread) => ({ threadId, thread })),
        );
        const stored =
          kind === "saved-screenshot" ? saved : path.join(config.attachmentsDir, `${file.id}.png`);
        yield* fileSystem.makeDirectory(path.dirname(stored), { recursive: true });
        yield* fileSystem.writeFileString(stored, "bytes");

        const onDisk = yield* Effect.forEach(threads, ({ threadId, thread }) =>
          thread
            .remove("one", kind === "saved-screenshot" ? `${kind}:${threadId}:item` : keyOf(file))
            .pipe(Effect.andThen(thread.cleanUp), Effect.andThen(fileSystem.exists(stored))),
        );
        assert.deepEqual(onDisk, [true, false]);
      }),
  );

  it.effect.each(["live", "deleted"] as const)(
    "a file also leaves the fork that shows it from a %s thread",
    (source) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(`forked-${source}`);
        const forkId = ThreadId.make(`fork-of-${source}`);
        const file = picture(threadId, 1);
        const run = makeRun(threadId, RunId.make(`${threadId}:run`), start);
        const thread = yield* openThread(threadId, ...userTurn({ run, files: [file] }));
        yield* thread.store(file);
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`${threadId}:fork`),
          sourceThreadId: threadId,
          targetThreadId: forkId,
          sourcePoint: { type: "run", runId: run.id },
          createdBy: "user",
          creationSource: "web",
        });
        if (source === "deleted") {
          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`${threadId}:delete`),
            threadId,
          });
        }
        yield* thread.cleanUp;
        const shownByFork = Effect.map(orchestrator.getThreadProjection(forkId), (fork) =>
          fork.visibleTurnItems.flatMap(({ item }) =>
            item.type === "user_message" ? [item.attachments] : [],
          ),
        );
        assert.deepEqual(yield* shownByFork, [[file]]);
        assert.isTrue(yield* thread.isStored(file));

        yield* thread.remove("shown by the fork", keyOf(file));
        yield* thread.cleanUp;
        assert.deepEqual(yield* shownByFork, [[]]);
        assert.isFalse(yield* thread.isStored(file));
        assert.equal((yield* thread.projection).thread.deletedAt !== null, source === "deleted");
      }),
  );

  it.effect(
    "a cleanup that failed five times runs again after a server start [control:attachments-cleanup-retry]",
    () =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const fileSystem = yield* FileSystem.FileSystem;
        const threadId = ThreadId.make("stuck");
        const file = picture(threadId, 1);
        const run = makeRun(threadId, RunId.make("stuck:run"), start);
        const thread = yield* openThread(threadId, ...userTurn({ run, files: [file] }));
        const blocker = `${thread.pathOf(file)}/blocker`;
        yield* fileSystem.makeDirectory(blocker, { recursive: true });
        yield* thread.remove("stuck", keyOf(file));
        const effectId = `effect:${threadId}:stuck:attachment.cleanup`;
        const state = Effect.map(outbox.get(effectId), (effect) =>
          Option.map(effect, ({ status, attemptCount }) => [status, attemptCount]),
        );
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          yield* thread.cleanUp;
          yield* TestClock.adjust("30 seconds");
        }
        assert.deepEqual(yield* state, Option.some(["failed", 5]));

        yield* fileSystem.remove(thread.pathOf(file), { recursive: true });
        yield* thread.store(file);
        yield* outbox.reconcileAfterProcessLoss;
        yield* thread.cleanUp;
        assert.isFalse(yield* thread.isStored(file));
        assert.deepEqual(yield* state, Option.some(["succeeded", 6]));
      }),
  );
});
