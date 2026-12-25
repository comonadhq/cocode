import { RegistryContext } from "@effect/atom-react";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import {
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ThreadShell,
} from "@cocode/contracts/orchestrationV2";
import { ServerConfig } from "@cocode/contracts/server";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { Image } from "expo-image";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import * as Dialog from "../components/ui/Dialog";
import * as Download from "../lib/attachmentDownload";
import { makeRawThreadShell, makeThreadShellFixture } from "../test-fixtures";
import * as Entities from "./entities";
import * as Presentation from "./presentation";
import * as Session from "./session";
import * as Draft from "./threadAttachmentDraft";
import { environmentThreadShells, threadEnvironment } from "./threads";
import {
  takesMessages,
  threadAttachmentAccess,
  useAddDrawingToThreadChat,
  useDeleteThreadAttachments,
} from "./use-thread-attachment-actions";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("main");

const entry = (
  name: string,
  fields: Partial<ThreadAttachmentEntry> = {},
): ThreadAttachmentEntry => ({
  key: `attachment:${name}`,
  kind: "image",
  maker: "agent",
  name,
  mimeType: "image/png",
  sizeBytes: 1,
  asset: { _tag: "attachment", attachmentId: name },
  threadId,
  runId: null,
  record: { _tag: "message", messageId: MessageId.make(`message-${name}`) },
  createdAt: DateTime.makeUnsafe(0),
  reverted: false,
  ...fields,
});
const shownInReply = (name: string) => entry(name, { key: `shown-image:${name}:message` });

const refusal = (
  message: string,
  refused: ReadonlyArray<string> = [],
  reason: "agent-running" | "message-not-sent" = "agent-running",
) =>
  new OrchestrationV2DispatchCommandError({
    commandId: CommandId.make("remove"),
    commandType: "thread.attachments.remove",
    message,
    ...(refused.length > 0 ? { attachmentsInUse: refused, attachmentsInUseReason: reason } : {}),
  });

async function deleteAll(
  entries: ReadonlyArray<ThreadAttachmentEntry>,
  options: {
    readonly inUse?: string;
    readonly notSent?: string;
    readonly error?: string;
    readonly isConfirmed?: boolean;
    readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  } = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const removed: (readonly string[])[] = [];
  const alerts: unknown[][] = [];
  const questions: unknown[] = [];
  using _alert = vi
    .spyOn(Dialog, "alert")
    .mockImplementation((...args) => void alerts.push(args.filter((arg) => arg !== undefined)));
  using _confirm = vi.spyOn(Dialog, "confirm").mockImplementation(async (request) => {
    questions.push([request.title, request.message]);
    if (options.isConfirmed === false) request.onCancel?.();
    else request.onConfirm();
  });
  using _run = vi
    .spyOn(threadEnvironment.removeAttachments, "run")
    .mockImplementation((_registry, { input }) => {
      const refused = (name: string | undefined) =>
        input.keys.filter((key) => key === `attachment:${name}`);
      const [inUse, notSent] = [refused(options.inUse), refused(options.notSent)];
      if (inUse.length > 0) return Effect.fail(refusal("In use", inUse));
      if (notSent.length > 0) return Effect.fail(refusal("Not sent", notSent, "message-not-sent"));
      if (options.error !== undefined) return Effect.fail(refusal(options.error));
      removed.push(input.keys);
      return Effect.succeed({ sequence: 1 });
    });
  using _shells = vi
    .spyOn(environmentThreadShells, "environmentThreadsAtom")
    .mockReturnValue(Atom.make(options.shells ?? []));
  using clearedMemory = vi.spyOn(Image, "clearMemoryCache").mockResolvedValue(true);
  using clearedDisk = vi.spyOn(Image, "clearDiskCache").mockResolvedValue(true);
  const answers: Promise<ReadonlyArray<ThreadAttachmentEntry>>[] = [];
  function DeleteButton() {
    const deleteEntries = useDeleteThreadAttachments({ environmentId, threadId });
    return <button onClick={() => void answers.push(deleteEntries(entries))} />;
  }
  const registry = AtomRegistry.make();
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <DeleteButton />
      </RegistryContext>,
    ),
  );
  await act(async () => host.querySelector("button")?.click());
  const deleted = (await answers[0])?.map(({ name }) => name);
  await act(async () => root.unmount());
  registry.dispose();
  return {
    deleted,
    removed,
    alerts,
    questions,
    cacheClears: [clearedMemory.mock.calls.length, clearedDisk.mock.calls.length],
  };
}

describe("threadAttachmentAccess", () => {
  const thread = makeThreadShellFixture();
  const providerSubagent = {
    ...thread,
    source: makeRawThreadShell({
      creationSource: "provider",
      lineage: {
        rootThreadId: threadId,
        parentThreadId: threadId,
        relationshipToParent: "subagent",
      },
    }),
  };
  const session = {
    capabilities: { threadAttachments: true },
    isConnected: true,
    mayOperate: true,
    takesMessages: takesMessages(thread),
  };
  const all = {
    isSupported: true,
    needsServerUpdate: false,
    isConnected: true,
    canDelete: true,
    canAddToChat: true,
  };
  const readOnly = { ...all, canDelete: false, canAddToChat: false };

  it.each([
    ["a session that can send", {}, all],
    [
      "a server without attachments",
      { capabilities: {} },
      { ...readOnly, isSupported: false, needsServerUpdate: true },
    ],
    [
      "a server that did not answer yet",
      { capabilities: undefined, isConnected: false },
      { ...readOnly, isSupported: false, isConnected: false },
    ],
    ["an offline machine", { isConnected: false }, { ...readOnly, isConnected: false }],
    ["a read-only session", { mayOperate: false }, readOnly],
    [
      "a subagent that its provider started",
      { takesMessages: takesMessages(providerSubagent) },
      { ...all, canAddToChat: false },
    ],
    [
      "a thread that is not loaded",
      { takesMessages: takesMessages(null) },
      { ...all, canAddToChat: false },
    ],
  ])("%s", (_, fields, access) => {
    expect(threadAttachmentAccess({ ...session, ...fields })).toEqual(access);
  });
});

describe("useDeleteThreadAttachments", () => {
  it("deletes after one confirm and clears the picture cache", async () => {
    expect(await deleteAll([entry("/orders")])).toEqual({
      deleted: ["/orders"],
      removed: [["attachment:/orders"]],
      alerts: [],
      questions: [
        [
          'Delete "/orders"?',
          "It leaves this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen it.",
        ],
      ],
      cacheClears: [1, 1],
    });
  });

  it("deletes nothing when a person cancels", async () => {
    expect(await deleteAll([entry("/orders")], { isConfirmed: false })).toMatchObject({
      deleted: [],
      removed: [],
      alerts: [],
      cacheClears: [0, 0],
    });
  });

  it("asks nothing for a picture on the disk of the user", async () => {
    expect(await deleteAll([shownInReply("oven.png")])).toEqual({
      deleted: [],
      removed: [],
      alerts: [["This file is on your disk. CoCode does not delete it."]],
      questions: [],
      cacheClears: [0, 0],
    });
  });

  it("counts the originals and the files that stay on the disk", async () => {
    const opened = entry("weekly.png", { userFilePath: "/tmp/weekly.png" });
    const { questions, removed } = await deleteAll([
      entry("/orders"),
      opened,
      shownInReply("oven.png"),
    ]);

    expect(removed).toEqual([["attachment:/orders", "attachment:weekly.png"]]);
    expect(questions).toEqual([
      [
        "Delete 2 attachments?",
        "They leave this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen them. 1 original file stays on your disk. 1 file is on your disk. CoCode does not delete it.",
      ],
    ]);
  });

  it.each([
    ["", { createdAt: DateTime.makeUnsafe(-1) }],
    [" A fork that shows it loses it too.", { createdAt: DateTime.makeUnsafe(1) }],
  ])("warns about forks that were made after the file:%s", async (warning, fields) => {
    const fork = makeRawThreadShell({
      id: ThreadId.make("fork"),
      forkedFrom: { type: "run", threadId, runId: RunId.make("run") },
      ...fields,
    });
    const { questions } = await deleteAll([entry("/orders")], { shells: [fork] });

    expect(questions).toEqual([
      [
        'Delete "/orders"?',
        `It leaves this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen it.${warning}`,
      ],
    ]);
  });

  it.each([
    [
      "one in use",
      ["a"],
      { inUse: "a" },
      ["An agent is using this now. Try again when it finishes."],
    ],
    [
      "one that the agent did not get",
      ["a"],
      { notSent: "a" },
      ["This message did not reach the agent yet. Continue it or send it again first."],
    ],
    [
      "one that fails",
      ["a"],
      { error: "The disk is full." },
      ["Could not delete the attachment", "The disk is full."],
    ],
    [
      "a batch",
      ["a", "b", "c"],
      { inUse: "a", notSent: "b" },
      ["1 of 3 deleted. 1 is in use. 1 did not reach the agent yet."],
    ],
  ])("says why %s stays", async (_, names, options, alert) => {
    const { alerts, deleted } = await deleteAll(
      names.map((name) => entry(name)),
      options,
    );

    expect(alerts).toEqual([alert]);
    expect(deleted).toEqual(names.filter((name) => name === "c"));
  });
});

const serverConfig = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Host",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    capabilities: { repositoryIdentity: true, threadAttachments: true },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: [],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "cocode_session",
  },
  cwd: "/repo",
  keybindingsConfigPath: "/tmp/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/tmp/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: {},
});

describe("useAddDrawingToThreadChat", () => {
  async function addDrawing(
    fits: ReadonlyArray<boolean>,
    answers: ReadonlyArray<string>,
    isShareBroken = false,
  ) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const log: unknown[] = [];
    const tries = fits.values();
    const buttons = answers.values();
    using _config = vi.spyOn(Entities, "useEnvironmentServerConfig").mockReturnValue(serverConfig);
    using _shell = vi.spyOn(Entities, "useQuietThreadShellSelector").mockReturnValue(true);
    using _scope = vi.spyOn(Session, "useEnvironmentScope").mockReturnValue(true);
    using _connection = vi.spyOn(Presentation, "useEnvironmentConnection").mockReturnValue({
      isReady: true,
      connection: { phase: "connected", error: null, traceId: null },
    });
    using _draft = vi.spyOn(Draft, "addFilesToDraft").mockImplementation(async ({ items }) => {
      const isAdded = tries.next().value === true;
      log.push(isAdded ? "added" : "does not fit");
      return { added: isAdded ? items : [], didNotFit: isAdded ? [] : items, failed: [] };
    });
    using _share = vi
      .spyOn(Download, "shareLocalAttachment")
      .mockImplementation(async ({ uri }) => {
        log.push(`share ${uri}`);
        if (isShareBroken) throw new Error("No share sheet");
      });
    using _alert = vi.spyOn(Dialog, "alert").mockImplementation((_title, reason, choices) => {
      const answer = buttons.next().value;
      log.push(reason);
      choices?.find(({ text }) => text === answer)?.onPress?.();
    });
    const done = Promise.withResolvers<void>();
    function DrawButton() {
      const add = useAddDrawingToThreadChat({ environmentId, threadId });
      const drawing = {
        uri: "file:///marked.png",
        name: "orders.png",
        mimeType: "image/png",
        sizeBytes: 1,
        dispose: () => void log.push("removed"),
      };
      return <button onClick={() => void add("orders", drawing).then(() => done.resolve())} />;
    }
    const registry = AtomRegistry.make();
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <RegistryContext value={registry}>
          <DrawButton />
        </RegistryContext>,
      ),
    );
    await act(async () => {
      host.querySelector("button")?.click();
      await done.promise;
    });
    await act(async () => root.unmount());
    registry.dispose();
    return log;
  }

  it("removes the drawing only after it is in the draft", async () => {
    expect(await addDrawing([true], [])).toEqual(["added", "removed"]);
  });

  it("keeps a drawing that does not fit until the person adds, shares or discards it", async () => {
    const full = "1 did not fit in one message.";
    expect(await addDrawing([false, true], ["Try again"])).toEqual([
      "does not fit",
      full,
      "added",
      "removed",
    ]);
    expect(await addDrawing([false], ["Share", "Discard drawing"])).toEqual([
      "does not fit",
      full,
      "share file:///marked.png",
      full,
      "removed",
    ]);
    expect(await addDrawing([false], ["Share", "OK", "Discard drawing"], true)).toEqual([
      "does not fit",
      full,
      "share file:///marked.png",
      "Please try again.",
      full,
      "removed",
    ]);
  });
});
