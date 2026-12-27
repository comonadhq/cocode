import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@cocode/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../../../testkit/PersistenceFixtures.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as AttachmentPreview from "../../../assets/AttachmentPreview.ts";
import { extractedTextPath } from "../../../attachmentPaths.ts";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as ServerConfig from "../../../config.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as QuestionnaireService from "../../../orchestration-v2/QuestionnaireService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { AttachmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment-here");
const main = ThreadId.make("main");
const child = ThreadId.make("child");
const elsewhere = ThreadId.make("elsewhere");
const deleted = ThreadId.make("deleted");
const start = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const at = (minute: number) => DateTime.add(start, { minutes: minute });
const png = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };

const fileId = (name: string, extension: string) =>
  `main-${name.padEnd(8, "0")}-0000-4000-8000-000000000000-${extension}`;
const orders = fileId("a", "csv");
const missing = fileId("b", "pdf");
const page = fileId("c", "html");

const agent: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "agent-session",
  thread: {
    threadId: main,
    providerSessionId: "agent-session",
    providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = (linked?: true): McpInvocationContext.McpInvocationScope => ({
  ...agent,
  requestNamespace: "client:session",
  thread: undefined,
  client: {
    sessionId: "session",
    label: "Outside agent",
    access: "read-only",
    ...(linked ? { linked } : {}),
  },
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "attachment-toolkit", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "attachment-toolkit", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const thread = (id: ThreadId, overrides: Partial<OrchestrationV2AppThread> = {}) =>
  threadCreatedEvent(`event:${id}`, makeThread(id, start, { title: `${id} title`, ...overrides }));
const underMain: Pick<OrchestrationV2AppThread, "lineage"> = {
  lineage: { parentThreadId: main, relationshipToParent: "subagent", rootThreadId: main },
};
const tool = (
  owner: ThreadId,
  id: string,
  minute: number,
  fields: NonNullable<Parameters<typeof makeDynamicToolItem>[3]> = {},
) =>
  turnItemUpdatedEvent(
    `event:${id}`,
    makeDynamicToolItem(owner, TurnItemId.make(id), at(minute), {
      output: { content: [png] },
      ...fields,
    }),
  );

const attachmentsOfEachSource: ReadonlyArray<OrchestrationV2DomainEvent> = [
  thread(main),
  thread(child, underMain),
  runEvent(
    "event:undone",
    "run.created",
    makeRun(main, RunId.make("undone"), at(1), { status: "rolled_back" }),
  ),
  messageUpdatedEvent(
    "event:sent",
    makeMessage(main, MessageId.make("sent"), at(1), {
      role: "user",
      runId: RunId.make("undone"),
      attachments: [
        { type: "file", id: orders, name: "orders.csv", mimeType: "text/csv", sizeBytes: 3 },
        {
          type: "file",
          id: missing,
          name: "missing.pdf",
          mimeType: "application/pdf",
          sizeBytes: 9,
        },
      ],
    }),
  ),
  tool(main, "opened", 2, { viewedImagePath: "/tmp/agent/before.png" }),
  tool(main, "saved", 3, {
    toolName: "mcp__cocode__preview_snapshot",
    output: { screenshotPath: "/data/userdata/browser-artifacts/browser-screenshot-cart.png" },
    title: "Cart",
  }),
  messageUpdatedEvent(
    "event:reply",
    makeMessage(main, MessageId.make("reply"), at(4), {
      mediaSizes: { "/home/user/app/chart.png": { width: 10, height: 10 } },
    }),
  ),
  tool(main, "rendered", 5, {
    toolName: "mcp__cocode__html_render",
    output: { htmlRender: { attachmentId: page, title: "Report", height: 400 } },
  }),
  tool(child, "shot", 6, {
    toolName: "mcp__cocode__preview_snapshot",
    output: { content: [png], structuredContent: { title: "/orders" } },
  }),
];

const makeLayerServer = (turns?: McpToolkitSupport.ScriptedStartedTurn[]) =>
  Layer.mergeAll(
    McpHttpServer.layerAttachmentToolkit,
    McpHttpServer.layerOrchestratorToolkit.pipe(Layer.provide(QuestionnaireService.layer)),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.mergeAll(
        AttachmentPreview.layer,
        AssetSigner.layer,
        DocumentText.layer,
        FetchHttpClient.layer,
      ),
    ),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "cocode-attachment-toolkit-",
        ...(turns
          ? {
              adapterRegistry: ProviderAdapterRegistry.layerSingle(
                McpToolkitSupport.makeScriptedProviderAdapter({
                  instanceId: TEST_PROVIDER_INSTANCE_ID,
                  driver: TEST_PROVIDER_DRIVER,
                  model: "gpt-5",
                  cwd: process.cwd(),
                  capabilities: CodexProviderCapabilities,
                  turns,
                }),
              ),
            }
          : {}),
        environmentDescriptor: {
          environmentId,
          label: "Here",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        },
      }),
    ),
  );

const layerServer = makeLayerServer();
const seed = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) => sink.write({ events }));

const call = Effect.fn("callAttachmentTool")(function* (
  name: string,
  args: Record<string, unknown>,
  caller = agent,
) {
  const server = yield* McpServer.McpServer;
  return yield* server
    .callTool({ name, arguments: args })
    .pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );
});

const remoteTask = (threadId: ThreadId, label: string): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:remote:${threadId}`),
  type: "subagent.updated",
  threadId: main,
  occurredAt: at(7),
  payload: {
    id: NodeId.make(`remote:${threadId}`),
    threadId: main,
    runId: null,
    parentNodeId: NodeId.make("node"),
    origin: "app_owned",
    createdBy: "agent",
    driver: TEST_PROVIDER_DRIVER,
    providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
    providerThreadId: null,
    childThreadId: null,
    remoteChild: { environmentId: EnvironmentId.make("environment-box"), threadId, label },
    nativeTaskRef: null,
    prompt: "Check the orders page",
    title: null,
    model: null,
    status: "running",
    result: null,
    startedAt: at(7),
    completedAt: null,
    updatedAt: at(7),
  },
});

const decodeFailure = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String, message: Schema.String })),
);
const failureOf = ({ content: [reply] }: McpSchema.CallToolResult) =>
  decodeFailure(reply?.type === "text" ? reply.text : "");

const decodePage = Schema.decodeUnknownEffect(
  AttachmentToolkit.tools.cocode_thread_attachments.successSchema,
);
const list = (args: Record<string, unknown>) =>
  Effect.flatMap(call("cocode_thread_attachments", args), (reply) =>
    decodePage(reply.structuredContent),
  );

it.effect("lists the files of a thread and its subagents, with a path only for a saved file", () =>
  Effect.gen(function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const pathOf = (id: string, extension: string) => path.join(attachmentsDir, id + extension);
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    yield* fs.writeFileString(pathOf(orders, ".csv"), "a,b");
    yield* fs.writeFileString(pathOf(page, ".html"), "<p>Report</p>");
    yield* seed(attachmentsOfEachSource);

    const reply = yield* call("cocode_thread_attachments", {});
    expect(reply.structuredContent).toEqual({
      attachments: [
        {
          name: "/orders",
          key: "tool-image:0:shot",
          source: "tool-image",
          record: { kind: "turn-item", itemId: "shot" },
          mimeType: "image/png",
          kind: "image",
          maker: "agent",
          createdAt: "2026-12-01T10:06:00.000Z",
          sizeBytes: 8,
          threadId: child,
        },
        {
          name: "Report",
          key: `attachment:${page}`,
          source: "stored",
          record: { kind: "turn-item", itemId: "rendered" },
          mimeType: "text/html",
          kind: "page",
          maker: "agent",
          createdAt: "2026-12-01T10:05:00.000Z",
          threadId: main,
          path: pathOf(page, ".html"),
        },
        {
          name: "chart.png",
          key: expect.stringMatching(/^shown-image:.*:reply$/),
          source: "disk",
          record: { kind: "message", messageId: "reply" },
          kind: "image",
          maker: "agent",
          createdAt: "2026-12-01T10:04:00.000Z",
          threadId: main,
        },
        {
          name: "Cart",
          key: "saved-screenshot:saved",
          source: "saved-screenshot",
          record: { kind: "turn-item", itemId: "saved" },
          mimeType: "image/png",
          kind: "image",
          maker: "agent",
          createdAt: "2026-12-01T10:03:00.000Z",
          threadId: main,
        },
        {
          name: "before.png",
          key: "tool-image:0:opened",
          source: "tool-image",
          record: { kind: "turn-item", itemId: "opened" },
          mimeType: "image/png",
          kind: "image",
          maker: "agent",
          createdAt: "2026-12-01T10:02:00.000Z",
          sizeBytes: 8,
          threadId: main,
        },
        {
          name: "orders.csv",
          key: `attachment:${orders}`,
          source: "stored",
          record: { kind: "message", messageId: "sent" },
          mimeType: "text/csv",
          kind: "file",
          maker: "user",
          createdAt: "2026-12-01T10:01:00.000Z",
          sizeBytes: 3,
          threadId: main,
          reverted: true,
          path: pathOf(orders, ".csv"),
        },
        {
          name: "missing.pdf",
          key: `attachment:${missing}`,
          source: "stored",
          record: { kind: "message", messageId: "sent" },
          mimeType: "application/pdf",
          kind: "file",
          maker: "user",
          createdAt: "2026-12-01T10:01:00.000Z",
          sizeBytes: 9,
          threadId: main,
          reverted: true,
        },
      ],
      threads: [
        {
          threadId: main,
          title: "main title",
          link: "<cocode-thread://v2/environment-here/main>",
        },
        {
          threadId: child,
          title: "child title",
          link: "<cocode-thread://v2/environment-here/child>",
        },
      ],
      total: 7,
      nextCursor: null,
    });
  }).pipe(Effect.provide(layerServer)),
);

it.effect("filters by kind and thread and reads page by page", () =>
  Effect.gen(function* () {
    yield* seed(attachmentsOfEachSource);
    const names = (args: Record<string, unknown>) =>
      Effect.map(list(args), ({ attachments, total }) => [
        total,
        ...attachments.map(({ name }) => name),
      ]);
    expect(yield* names({ query: "chart" })).toEqual([1, "chart.png"]);
    expect(yield* names({ maker: "user" })).toEqual([2, "orders.csv", "missing.pdf"]);
    expect(yield* names({ makerThreadId: child })).toEqual([1, "/orders"]);
    expect(yield* names({ scope: "thread", kind: "image" })).toEqual([
      3,
      "chart.png",
      "Cart",
      "before.png",
    ]);
    expect(yield* names({ threadId: child, kind: null, cursor: null })).toEqual([1, "/orders"]);

    const first = yield* list({ limit: 5 });
    const second = yield* list({ limit: 5, cursor: first.nextCursor });
    expect([first, second].map(({ attachments }) => attachments.map(({ name }) => name))).toEqual([
      ["/orders", "Report", "chart.png", "Cart", "before.png"],
      ["orders.csv", "missing.pdf"],
    ]);
    expect(first.threads.map(({ threadId }) => threadId)).toEqual([main, child]);
    expect(second.threads.map(({ threadId }) => threadId)).toEqual([main]);
    expect(second.nextCursor).toBeNull();

    for (const args of [{ cursor: "page-2" }, { threadId: child, cursor: first.nextCursor }]) {
      const refused = yield* call("cocode_thread_attachments", args);
      expect(yield* failureOf(refused)).toEqual({
        code: "orchestration_error",
        message:
          "Failed to read the thread's attachments. Pass `nextCursor` unchanged with the same thread and filters, or omit `cursor` to start again.",
      });
    }
  }).pipe(Effect.provide(layerServer)),
);

it.effect("paginates long attachment IDs within the serialized byte budget", () =>
  Effect.gen(function* () {
    const ids = Array.from({ length: 20 }, (_, i) => String(i).padStart(1500, "a"));
    yield* seed([thread(main), ...ids.map((id, i) => tool(main, id, i))]);
    const keys: string[] = [];
    let page = yield* list({});
    for (;;) {
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(30_000);
      expect(page.attachments.length).toBeGreaterThan(0);
      keys.push(...page.attachments.map(({ key }) => key));
      expect(keys.length).toBeLessThanOrEqual(ids.length);
      if (!page.nextCursor) break;
      page = yield* list({ cursor: page.nextCursor });
    }
    expect(keys).toEqual(ids.reverse().map((id) => "tool-image:0:" + id));
  }).pipe(Effect.provide(layerServer)),
);

it.effect("the longest page stays under the size that Claude Code shows to its agent", () =>
  Effect.gen(function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    const longName = "名".repeat(255);
    const agents = Array.from({ length: 40 }, (_, index) => {
      const suffix = String(index).padStart(12, "0");
      return {
        id: ThreadId.make(
          `thread:delegated-task:command%3Amcp%3A${"a".repeat(36)}%3Adelegate%3A${"b".repeat(24)}${suffix}`,
        ),
        fileId: `${"a".repeat(80)}-00000000-0000-4000-8000-${suffix}-pdf`,
        minute: index,
      };
    });
    yield* Effect.forEach(agents, (sent) =>
      fs.writeFileString(path.join(attachmentsDir, `${sent.fileId}.pdf`), "pdf"),
    );
    yield* seed([
      thread(main),
      ...agents.map(({ id }) => remoteTask(id, longName)),
      ...agents.flatMap((sent) => [
        thread(sent.id, { ...underMain, title: longName }),
        messageUpdatedEvent(
          `event:${sent.fileId}`,
          makeMessage(sent.id, MessageId.make(sent.fileId), at(sent.minute), {
            role: "user",
            attachments: [
              {
                type: "file",
                id: sent.fileId,
                name: longName,
                mimeType: "application/pdf",
                sizeBytes: 1_234_567,
              },
            ],
          }),
        ),
      ]),
    ]);
    const reply = yield* call("cocode_thread_attachments", { limit: 1000 });
    const { attachments, threads, remote, total } = yield* decodePage(reply.structuredContent);
    expect([attachments.length, threads.length, total]).toEqual([20, 20, 40]);
    expect([remote?.threads.length, remote?.total]).toEqual([10, 40]);
    expect(attachments[0]).toMatchObject({
      name: `${"名".repeat(24)}…`,
      path: path.join(attachmentsDir, `${agents.at(-1)?.fileId}.pdf`),
    });
    expect(Buffer.byteLength(JSON.stringify(reply.structuredContent))).toBeLessThan(30_000);
  }).pipe(Effect.provide(layerServer)),
);

it.effect("gives no link to a deleted thread whose files a fork still shows", () =>
  Effect.gen(function* () {
    const runId = RunId.make("run");
    yield* seed([
      thread(main),
      runEvent("event:run", "run.created", makeRun(main, runId, at(1))),
      messageUpdatedEvent(
        "event:sent",
        makeMessage(main, MessageId.make("sent"), at(1), {
          role: "user",
          runId,
          attachments: [
            { type: "file", id: "kept", name: "notes.txt", mimeType: "text/plain", sizeBytes: 3 },
          ],
        }),
      ),
      thread(elsewhere, {
        lineage: { parentThreadId: main, relationshipToParent: "fork", rootThreadId: main },
        forkedFrom: { type: "run", threadId: main, runId },
      }),
      { ...thread(main, { deletedAt: at(2) }), id: EventId.make("event:main-deleted") },
    ]);
    const reply = yield* call("cocode_thread_attachments", { threadId: elsewhere }, client());
    const { attachments, threads } = yield* decodePage(reply.structuredContent);
    expect(attachments.map(({ name, threadId }) => [name, threadId])).toEqual([
      ["notes.txt", main],
    ]);
    expect(threads).toEqual([{ threadId: main, title: "main title" }]);
  }).pipe(Effect.provide(layerServer)),
);

it.effect("says which agents on linked environments it does not list", () =>
  Effect.gen(function* () {
    const box = EnvironmentId.make("environment-box");
    const remoteThread = ThreadId.make("on-box");
    yield* seed([...attachmentsOfEachSource, remoteTask(remoteThread, "Box")]);
    const first = yield* list({ limit: 5 });
    expect(first.remote).toEqual({
      total: 1,
      threads: [{ environmentId: box, environmentLabel: "Box", threadId: remoteThread }],
    });
    expect((yield* list({ limit: 5, cursor: first.nextCursor })).remote).toBeUndefined();
  }).pipe(Effect.provide(layerServer)),
);

it.effect("answers each caller as cocode_thread_read does", () =>
  Effect.gen(function* () {
    yield* seed([thread(main), thread(elsewhere), thread(deleted, { deletedAt: at(1) })]);
    const noThreadControl = { ...agent, capabilities: new Set(["preview"] as const) };
    for (const [caller, args, code] of [
      [agent, { threadId: main }, undefined],
      [agent, { threadId: elsewhere }, undefined],
      [client(), { threadId: elsewhere }, undefined],
      [client(true), { threadId: elsewhere }, undefined],
      [noThreadControl, { threadId: main }, "capability_denied"],
      [agent, { threadId: deleted }, "thread_not_found"],
      [client(true), { threadId: "unknown" }, "thread_not_found"],
      [agent, { threadId: main, environmentId: "environment-unlinked" }, "invalid_request"],
      [
        { ...agent, linkedEnvironments: false },
        { threadId: main, environmentId: "environment-unlinked" },
        "capability_denied",
      ],
    ] as const) {
      for (const name of ["cocode_thread_read", "cocode_thread_attachments"]) {
        const reply = yield* call(name, args, caller);
        const refusal = reply.isError ? (yield* failureOf(reply)).code : undefined;
        expect(refusal, `${name} ${JSON.stringify(args)}`).toBe(code);
      }
    }
    const unnamed = yield* call("cocode_thread_attachments", {}, client());
    expect(yield* failureOf(unnamed)).toMatchObject({ code: "target_required" });
  }).pipe(Effect.provide(layerServer)),
);

const read = (key: string, args: Record<string, unknown> = {}) =>
  call("cocode_thread_attachment_read", { key, ...args });
it.effect("reads a child tool image as a separate MCP block", () =>
  Effect.gen(function* () {
    yield* seed(attachmentsOfEachSource);
    const key = "tool-image:0:shot";
    const reply = yield* read(key);
    expect(reply.structuredContent).toMatchObject({ key, threadId: child, mimeType: "image/png" });
    expect(reply.structuredContent).not.toHaveProperty("image");
    expect(reply.content).toEqual([
      { type: "text", text: JSON.stringify(reply.structuredContent) },
      { ...png, data: new Uint8Array(Buffer.from(png.data, "base64")) },
    ]);
    expect(yield* failureOf(yield* read(key, { scope: "thread" }))).toEqual({
      code: "invalid_request",
      message: "Attachment not found in this thread.",
    });
  }).pipe(Effect.provide(layerServer)),
);

it.effect(
  "pages UTF-8 files and HTML without splitting surrogate pairs, and reads extracted DOCX text",
  () =>
    Effect.gen(function* () {
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(attachmentsDir, { recursive: true });
      const doc = fileId("d", "docx");
      const docPath = path.join(attachmentsDir, doc + ".docx");
      yield* fs.writeFileString(docPath, "zip");
      yield* fs.writeFileString(extractedTextPath(docPath), "extracted contents");
      yield* fs.writeFileString(path.join(attachmentsDir, orders + ".csv"), "a😀b");
      yield* fs.writeFileString(path.join(attachmentsDir, page + ".html"), "<p>Report</p>");
      yield* seed([
        ...attachmentsOfEachSource,
        messageUpdatedEvent(
          "event:doc",
          makeMessage(main, MessageId.make("doc"), at(7), {
            attachments: [
              {
                type: "file",
                name: "doc.docx",
                id: doc,
                mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                sizeBytes: 3,
              },
            ],
          }),
        ),
      ]);
      const first = yield* read("attachment:" + orders, { maxChars: 2 });
      expect(first.structuredContent).toMatchObject({
        text: "a",
        offset: 0,
        nextOffset: 1,
        hasMore: true,
        totalChars: 4,
        textSource: "utf8",
      });
      expect(first.content).toEqual([
        { type: "text", text: JSON.stringify(first.structuredContent) },
      ]);
      expect((yield* read("attachment:" + orders, { offset: 1 })).structuredContent).toMatchObject({
        text: "😀b",
        offset: 1,
        nextOffset: null,
        hasMore: false,
      });
      expect(
        (yield* read("attachment:" + page, { offset: 3, maxChars: 6 })).structuredContent,
      ).toMatchObject({
        text: "Report",
        offset: 3,
        nextOffset: 9,
        hasMore: true,
        totalChars: 13,
        textSource: "utf8",
      });
      expect((yield* read("attachment:" + doc)).structuredContent).toMatchObject({
        text: "extracted contents",
        textSource: "extracted",
      });
      expect((yield* failureOf(yield* read("attachment:" + missing))).message).toBe(
        "The attachment file is no longer on disk.",
      );
    }).pipe(Effect.provide(layerServer)),
);

it.effect(
  "[control:attachments-mcp-read-boundary] refuses internal files even with previews and restores missing disk images",
  () =>
    Effect.gen(function* () {
      const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const secret = path.join(secretsDir, "secret.png");
      const alias = path.join(stateDir, "alias.png");
      const original = path.join(stateDir, "original.png");
      yield* fs.makeDirectory(secretsDir, { recursive: true });
      yield* fs.writeFileString(secret, "private");
      yield* fs.symlink(secret, alias);
      yield* fs.writeFile(original, Buffer.from(png.data, "base64"));
      const paths = [
        secret,
        alias,
        original,
        path.join(stateDir, "data.sqlite"),
        path.join(stateDir, "gone.png"),
      ];
      yield* seed([
        thread(main),
        messageUpdatedEvent(
          "event:images",
          makeMessage(main, MessageId.make("images"), at(1), {
            mediaSizes: Object.fromEntries(paths.map((file) => [file, { width: 1, height: 1 }])),
          }),
        ),
      ]);
      const { attachments } = yield* list({});
      expect(attachments).toHaveLength(paths.length);
      for (const { key, name } of attachments) {
        yield* sql`
          INSERT INTO thread_attachment_previews (
            record_id, entry_key, source_revision, mime_type, width, height, created_at, bytes
          ) VALUES ('images',${key},'old','image/jpeg',1,1,${DateTime.formatIso(start)},${new Uint8Array([1, 2, 3])})`;
        const reply = yield* read(key);
        if (name === "original.png") {
          expect(reply.content[1]).toEqual({
            ...png,
            data: new Uint8Array(Buffer.from(png.data, "base64")),
          });
          expect(reply.structuredContent).not.toHaveProperty("previewFallback");
        } else if (name === "gone.png") {
          expect(reply.structuredContent).toMatchObject({
            originalMissing: true,
            previewFallback: true,
          });
          expect(reply.content[1]).toEqual({
            type: "image",
            mimeType: "image/jpeg",
            data: new Uint8Array([1, 2, 3]),
          });
        } else
          expect(yield* failureOf(reply)).toEqual({
            code: "invalid_request",
            message: "This attachment points to a server-internal file and cannot be read.",
          });
      }
    }).pipe(Effect.provide(layerServer)),
);

it.effect("reads across and beyond the 2 MiB boundary in UTF-16 offsets", () =>
  Effect.gen(function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    const offset = 2 * 1024 * 1024 - 1;
    yield* fs.writeFileString(
      path.join(attachmentsDir, orders + ".csv"),
      "a".repeat(offset) + "😀end",
    );
    yield* seed(attachmentsOfEachSource);
    const key = "attachment:" + orders;
    const totalChars = offset + 5;
    expect((yield* read(key, { offset, maxChars: 1 })).structuredContent).toMatchObject({
      text: "😀",
      offset,
      nextOffset: offset + 2,
      hasMore: true,
      totalChars,
    });
    expect((yield* read(key, { offset: offset + 2 })).structuredContent).toMatchObject({
      text: "end",
      nextOffset: null,
      hasMore: false,
      totalChars,
    });
    expect((yield* read(key, { offset: totalChars + 1 })).structuredContent).toMatchObject({
      text: "",
      offset: totalChars,
      nextOffset: null,
      hasMore: false,
      totalChars,
    });
  }).pipe(Effect.provide(layerServer)),
);

it.effect("refuses videos and binary files", () =>
  Effect.gen(function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    yield* fs.writeFileString(path.join(attachmentsDir, orders + ".csv"), "a\0b");
    const video = fileId("e", "mp4");
    yield* seed([
      ...attachmentsOfEachSource,
      messageUpdatedEvent(
        "event:video",
        makeMessage(main, MessageId.make("video"), at(7), {
          attachments: [
            { type: "file", name: "movie.mp4", id: video, mimeType: "video/mp4", sizeBytes: 3 },
          ],
        }),
      ),
    ]);
    expect(yield* failureOf(yield* read("attachment:" + video))).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("Video attachments"),
    });
    expect(yield* failureOf(yield* read("attachment:" + orders))).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("binary file"),
    });
    yield* fs.writeFile(
      path.join(attachmentsDir, orders + ".csv"),
      Uint8Array.from([0xff, 0xfe, 0xfd]),
    );
    expect(yield* failureOf(yield* read("attachment:" + orders))).toMatchObject({
      code: "invalid_request",
      message: "This binary file cannot be read as text.",
    });
  }).pipe(Effect.provide(layerServer)),
);

const decodePublished = Schema.decodeUnknownEffect(
  AttachmentToolkit.tools.cocode_thread_attach.successSchema,
);
const decodeUpload = Schema.decodeUnknownEffect(
  AttachmentToolkit.tools.cocode_attachment_prepare_upload.successSchema,
);
const activeRun = makeRun(main, RunId.make("active"), at(2), { status: "running" });
const sourceKey = "attachment:" + orders;
const setupFiles = Effect.fn("test.setupFiles")(function* (
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir, attachmentsDir, secretsDir } = yield* ServerConfig.ServerConfig;
  const root = path.join(stateDir, "work");
  for (const dir of [root, attachmentsDir, secretsDir])
    yield* fs.makeDirectory(dir, { recursive: true });
  const source = path.join(attachmentsDir, orders + ".csv");
  yield* fs.writeFileString(source, "a,b");
  yield* seed([
    thread(main, { worktreePath: root, ...overrides }),
    thread(child),
    runEvent("active-event", "run.created", activeRun),
    messageUpdatedEvent(
      "source-event",
      makeMessage(main, MessageId.make("source"), at(1), {
        attachments: [
          { type: "file", name: "orders.csv", mimeType: "text/csv", sizeBytes: 3, id: orders },
        ],
      }),
    ),
  ]);
  return { fs, path, root, source, attachmentsDir, secretsDir, stateDir };
});
it.effect(
  "[control:attachments-mcp-clone-on-forward] publish and send clone the original independently",
  () =>
    Effect.gen(function* () {
      const { fs, path, root, source } = yield* setupFiles();
      yield* fs.writeFileString(path.join(root, "notes.txt"), "abc");
      const forward = { source: "thread_attachment", key: sourceKey };
      const publish = yield* call("cocode_thread_attach", {
        attachments: [forward, { source: "local_path", path: "notes.txt" }],
        caption: "Notes",
      });
      expect(publish.structuredContent).toMatchObject({
        threadId: main,
        caption: "Notes",
        publishedAttachments: [{ name: "orders.csv" }, { name: "notes.txt" }],
      });
      const published = yield* decodePublished(publish.structuredContent);
      const input = { threadId: child, clientRequestId: "forward", attachments: [forward] };
      const send = yield* call("cocode_thread_send_attachments", input);
      expect(send.structuredContent).toMatchObject({ threadId: child });
      yield* fs.rename(source, source + ".moved");
      expect((yield* call("cocode_thread_send_attachments", input)).structuredContent).toEqual(
        send.structuredContent,
      );
      yield* fs.rename(source + ".moved", source);
      const sent = yield* list({ threadId: child });
      expect(sent.attachments).toHaveLength(1);
      expect(
        new Set([
          sourceKey,
          "attachment:" + published.publishedAttachments[0]?.id,
          sent.attachments[0]?.key,
        ]).size,
      ).toBe(3);
      expect(yield* fs.readFileString(source)).toBe("a,b");
      expect((yield* list({ scope: "thread" })).attachments.map((a) => a.key)).toEqual([sourceKey]);
    }).pipe(Effect.provide(makeLayerServer([]))),
);

it.effect(
  "[control:attachments-stage-cleanup] a failed batch leaves no pending or partial files",
  () =>
    Effect.gen(function* () {
      const { fs, path, root, secretsDir, attachmentsDir } = yield* setupFiles();
      const secret = path.join(secretsDir, "hidden.txt");
      const huge = path.join(root, "huge.png");
      yield* fs.writeFileString(secret, "secret");
      yield* fs.writeFileString(huge, "x");
      yield* fs.truncate(huge, 11 * 1024 * 1024);
      const before = yield* fs.readDirectory(attachmentsDir);
      for (const file of [secret, huge, path.join(root, "missing"), root]) {
        const result = yield* call("cocode_thread_attach", {
          attachments: [
            { source: "thread_attachment", key: sourceKey },
            { source: "local_path", path: file },
          ],
        });
        expect((yield* failureOf(result)).code).toBe("invalid_request");
        expect(yield* fs.readDirectory(attachmentsDir)).toEqual(before);
      }
      const rejected = yield* call("cocode_thread_send_attachments", {
        threadId: child,
        attachments: [
          { source: "thread_attachment", key: sourceKey },
          { id: "foreign", type: "file", name: "x.txt", mimeType: "text/plain", sizeBytes: 1 },
        ],
      });
      expect((yield* failureOf(rejected)).code).toBe("invalid_request");
      expect(yield* fs.readDirectory(attachmentsDir)).toEqual(before);
    }).pipe(Effect.provide(layerServer)),
);

const exportFile = (destinationPath: string, overwrite = false) =>
  call("cocode_thread_attachment_export", { key: sourceKey, destinationPath, overwrite });
it.effect(
  "[control:attachments-mcp-export-containment] rejects traversal, internal paths and symlinks",
  () =>
    Effect.gen(function* () {
      const { fs, path, root, stateDir, source } = yield* setupFiles();
      yield* fs.symlink(stateDir, path.join(root, "escape"));
      yield* fs.symlink(source, path.join(root, "alias"));
      for (const dest of ["../outside", source, "escape/new/notes", "alias", ".git/config"]) {
        expect((yield* failureOf(yield* exportFile(dest, true))).code).toBe("invalid_request");
      }
      expect(yield* fs.exists(path.join(stateDir, "new"))).toBe(false);
      expect(yield* fs.readFileString(source)).toBe("a,b");
    }).pipe(Effect.provide(layerServer)),
);
it.effect.each([{ interactionMode: "plan" }, { runtimeMode: "approval-required" }] as const)(
  "[control:attachments-mcp-export-containment] denies %o",
  (mode) =>
    Effect.gen(function* () {
      yield* setupFiles(mode);
      expect((yield* failureOf(yield* exportFile("file"))).code).toBe("capability_denied");
    }).pipe(Effect.provide(layerServer)),
);
it.effect(
  "[control:attachments-export-no-clobber] only replaces an existing file when requested",
  () =>
    Effect.gen(function* () {
      const { fs, path, root } = yield* setupFiles();
      const dest = "reports/orders.csv";
      const file = path.join(root, dest);
      expect((yield* exportFile(dest)).structuredContent).toMatchObject({
        path: file,
        sizeBytes: 3,
        key: sourceKey,
      });
      yield* fs.writeFileString(file, "mine");
      expect((yield* failureOf(yield* exportFile(dest))).message).toContain("overwrite: true");
      expect(yield* fs.readFileString(file)).toBe("mine");
      expect((yield* exportFile(dest, true)).isError).toBe(false);
      expect(yield* fs.readFileString(file)).toBe("a,b");
      expect(yield* fs.readDirectory(path.dirname(file))).toEqual(["orders.csv"]);
    }).pipe(Effect.provide(layerServer)),
);

it.effect(
  "[control:attachments-mcp-remove-safety] [control:attachments-mcp-remove-idempotent] removes only unprotected keys once",
  () =>
    Effect.gen(function* () {
      yield* setupFiles();
      yield* seed([tool(main, "live", 3, { runId: activeRun.id }), tool(main, "old", 1)]);
      const disk = "shown-image:reply:/tmp/photo.png";
      const live = "tool-image:0:live",
        old = "tool-image:0:old";
      const remove = () =>
        call("cocode_thread_attachments_remove", { keys: [disk, live, old, old] });
      const refused = [
        { key: disk, reason: "user-disk-file" },
        { key: live, reason: "agent-running" },
      ];
      expect((yield* remove()).structuredContent).toEqual({
        threadId: main,
        removed: [old],
        refused,
      });
      expect((yield* remove()).structuredContent).toEqual({ threadId: main, removed: [], refused });
    }).pipe(Effect.provide(layerServer)),
);

it.effect("[control:attachments-mcp-remove-safety] keeps a queued prompt's last file", () =>
  Effect.gen(function* () {
    yield* setupFiles();
    const run = makeRun(child, RunId.make("queued"), at(3), { status: "queued" });
    yield* seed([
      runEvent("queued-run", "run.created", run),
      messageUpdatedEvent(
        "queued-message",
        makeMessage(child, run.userMessageId, at(3), {
          runId: run.id,
          role: "user",
          text: "",
          attachments: [
            {
              type: "file",
              id: "queued-file",
              name: "queued.txt",
              mimeType: "text/plain",
              sizeBytes: 1,
            },
          ],
        }),
      ),
    ]);
    const key = "attachment:queued-file";
    expect(
      (yield* call("cocode_thread_attachments_remove", { threadId: child, keys: [key] }))
        .structuredContent,
    ).toEqual({ threadId: child, removed: [], refused: [{ key, reason: "message-not-sent" }] });
  }).pipe(Effect.provide(layerServer)),
);

it.effect(
  "[control:attachments-stage-cleanup] only the upload owner can publish and consume it",
  () =>
    Effect.gen(function* () {
      const { fs, path, attachmentsDir } = yield* setupFiles();
      const upload = { type: "file", name: "draft.txt", sizeBytes: 3, mimeType: "text/plain" };
      const prepare = yield* call("cocode_attachment_prepare_upload", { upload });
      const { attachmentId } = yield* decodeUpload(prepare.structuredContent);
      const pending = path.join(attachmentsDir, attachmentId + ".txt");
      yield* fs.writeFileString(pending, "abc");
      const input = { attachments: [{ ...upload, id: attachmentId }] };
      const other = {
        ...agent,
        thread: {
          threadId: child,
          providerSessionId: "other",
          providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
        },
      };
      yield* seed([
        runEvent(
          "child-active",
          "run.created",
          makeRun(child, RunId.make("child-run"), at(3), { status: "running" }),
        ),
      ]);
      expect((yield* failureOf(yield* call("cocode_thread_attach", input, other))).code).toBe(
        "invalid_request",
      );
      expect(yield* fs.exists(pending)).toBe(true);
      const result = yield* decodePublished(
        (yield* call("cocode_thread_attach", input)).structuredContent,
      );
      expect(result.publishedAttachments[0]?.id).toMatch(/^main-/);
      expect(yield* fs.exists(pending)).toBe(false);
    }).pipe(Effect.provide(layerServer)),
);

it.effect(
  "[control:attachments-mcp-export-containment] refuses server state even within the workspace",
  () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const { fs, path } = yield* setupFiles({ worktreePath: stateDir });
      const dest = "protected.sqlite";
      expect((yield* failureOf(yield* exportFile(dest))).code).toBe("invalid_request");
      expect(yield* fs.exists(path.join(stateDir, dest))).toBe(false);
    }).pipe(Effect.provide(layerServer)),
);
