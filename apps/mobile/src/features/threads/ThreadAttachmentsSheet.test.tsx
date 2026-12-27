import * as Sizing from "../../components/ui/useAndroidControlSizing";
import { resolveAndroidControlSizing } from "../../lib/androidControlSizing";
import {
  pendingThreadMessageJump,
  finishThreadMessageJump,
} from "@cocode/client-runtime/thread-message-jump";
import { scopedThreadKey } from "../../lib/scopedEntities";
import * as Menu from "../../components/ui/Menu";
import * as Search from "../../components/ui/SearchField";
import {
  type AddedToDraft,
  deletedAttachmentsAtom,
} from "@cocode/client-runtime/state/threadAttachments";
import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@cocode/contracts/baseSchemas";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import { RegistryContext } from "@effect/atom-react";
import { createNavigationContainerRef } from "@react-navigation/native";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { requireNativeModule } from "expo";
import { act, type ReactNode, use } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import * as AppBar from "../../components/ui/AppBar";
import * as Dialog from "../../components/ui/Dialog";
import * as SheetHeader from "../../components/ui/SheetHeader";
import * as Assets from "../../state/assets";
import * as LinkedThread from "../../state/linkedThread";
import { threadAttachments } from "../../state/threadAttachments";
import * as Actions from "../../state/use-thread-attachment-actions";
import { WorkspacePaneStateContext } from "../layout/adaptive-workspace-context";
import {
  ThreadInspectorNavigationContext,
  type ThreadInspectorTarget,
} from "./thread-inspector-navigation";
import type { AttachmentsHeaderProps, ThreadAttachmentsPaneProps } from "./ThreadAttachmentsPane";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("main");
const webCheck = ThreadId.make("web-check");
const now = new Date(2026, 11, 24, 15, 30);
const createdAt = DateTime.makeUnsafe(new Date(2026, 11, 24, 14, 2));

const file = (
  name: string,
  fields: Partial<ThreadAttachmentEntry> = {},
): ThreadAttachmentEntry => ({
  key: `attachment:${name}`,
  kind: "file",
  maker: "user",
  name,
  mimeType: "text/plain",
  sizeBytes: null,
  asset: { _tag: "attachment", attachmentId: name },
  threadId,
  runId: null,
  record: { _tag: "message", messageId: MessageId.make(`message-${name}`) },
  createdAt,
  reverted: false,
  ...fields,
});
const screenshot = (name: string): ThreadAttachmentEntry =>
  file(name, {
    key: `tool-image:0:${name}`,
    kind: "image",
    maker: "agent",
    mimeType: "image/png",
    asset: {
      _tag: "tool-output-image",
      threadId: webCheck,
      itemId: TurnItemId.make(name),
      index: 0,
    },
    threadId: webCheck,
  });
const listOf = (
  entries: ReadonlyArray<ThreadAttachmentEntry>,
  fields: Partial<ThreadAttachmentsListResult> = {},
): ThreadAttachmentsListResult => ({
  entries,
  nextCursor: null,
  total: entries.length,
  threads: [
    { threadId, title: "Fix the sign-in error", parentThreadId: null },
    { threadId: webCheck, title: "web-check", parentThreadId: threadId },
  ],
  remoteTasks: [],
  ...fields,
});

const mayAll = {
  isSupported: true,
  needsServerUpdate: false,
  isConnected: true,
  canDelete: true,
  canAddToChat: true,
};
const offline = { ...mayAll, isConnected: false, canDelete: false, canAddToChat: false };
const readOnly = { ...mayAll, canDelete: false, canAddToChat: false };
const EVERYTHING = {
  scope: "tree",
  kind: null,
  maker: null,
  query: "",
  makerThreadId: null,
} as const;

const Header = (props: AttachmentsHeaderProps) => (
  <header>
    <h1>{props.title}</h1>
    {props.onCancelSelection ? (
      <button aria-label="Cancel" onClick={props.onCancelSelection} />
    ) : null}
    {props.actions.map((action) => (
      <button
        key={action.accessibilityLabel}
        aria-label={action.accessibilityLabel}
        disabled={action.disabled}
        onClick={action.onPress}
      />
    ))}
  </header>
);

interface ViewerAction {
  readonly identifier: string;
  readonly index: number;
  readonly type: string;
}

async function mount(loadScreen: () => Promise<(update: object) => ReactNode>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await using setup = new AsyncDisposableStack();
  vi.useFakeTimers({ toFake: ["Date"], now });
  setup.defer(() => void vi.useRealTimers());
  setup
    .use(vi.spyOn(Assets, "refreshAssetUrl"))
    .mockImplementation(async (_environmentId, resource) => `https://host/${resource._tag}`);
  setup.use(vi.spyOn(Assets, "useImageAssetUrlState")).mockReturnValue({ _tag: "Loading" });
  const menu = setup
    .use(vi.spyOn(Menu, "Menu"))
    .mockImplementation(({ children }) => <>{children}</>);
  setup
    .use(vi.spyOn(Sizing, "useAndroidControlSizing"))
    .mockReturnValue(resolveAndroidControlSizing(16));
  const search = setup.use(vi.spyOn(Search, "SearchField"));
  const viewer: {
    opened: unknown[][];
    removed: unknown[][];
    listener?: (event: ViewerAction) => void;
  } = { opened: [], removed: [] };
  Object.assign(requireNativeModule<object>("CoCodeNativeControls"), {
    presentFiles: (...args: unknown[]) => {
      viewer.opened.push(args);
      return new Promise<void>(() => {});
    },
    updateFile: async () => {},
    dismissFile: async () => {},
    isFilePreviewFinished: () => false,
    removeFile: async (...args: unknown[]) => void viewer.removed.push(args),
    addListener: (_event: string, listener: (event: ViewerAction) => void) => {
      viewer.listener = listener;
      return { remove: () => undefined };
    },
  });
  const screen = await loadScreen();
  const host = document.createElement("div");
  const root = createRoot(host);
  setup.defer(() => act(async () => root.unmount()));
  const show = (update: object = {}) => act(async () => root.render(screen(update)));
  await show();
  const buttons = () =>
    [...host.querySelectorAll("button")]
      .filter((button) => !button.disabled)
      .map((button) => button.getAttribute("aria-label") ?? button.textContent)
      .filter((label) => label !== "ListEnd");
  const press = (label: string) =>
    act(async () => {
      const button = [...host.querySelectorAll("button")].find(
        (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === label,
      );
      if (!button) throw new Error(`No button "${label}" in ${buttons().join(", ")}`);
      button.click();
    });
  const open = setup.move();
  return {
    viewer,
    search: (query: string) =>
      act(async () => {
        search.mock.lastCall?.[0].onChangeText(query);
      }),
    chooseAction: (title: string) =>
      act(async () => {
        const props = menu.mock.lastCall?.[0];
        const action = props?.actions.find((item) => item.title === title);
        if (!action?.id) throw new Error(`Missing action ${title}`);
        props?.onPressAction?.({ nativeEvent: { event: action.id } });
      }),
    show,
    press,
    buttons,
    title: () => host.querySelector("h1")?.textContent,
    text: () => host.textContent,
    act: (index: number, type: string, detail: object = {}) =>
      act(async () => {
        const identifier = String(viewer.opened.at(-1)?.[4]);
        viewer.listener?.({ identifier, index, type, ...detail });
      }),
    [Symbol.asyncDispose]: () => open.disposeAsync(),
  };
}

async function openPane(options: Partial<ThreadAttachmentsPaneProps> = {}) {
  const calls: unknown[][] = [];
  const note =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const props: ThreadAttachmentsPaneProps = {
    target: { environmentId, threadId },
    access: mayAll,
    list: listOf([]),
    hasFailed: false,
    isAnswered: true,
    onRefresh: note("refresh"),
    onLoadMore: note("load more"),
    filter: EVERYTHING,
    onFilterChange: note("filter"),
    renderHeader: Header,
    addToChat: async (entries) => ({ added: entries, didNotFit: [], failed: [] }),
    addDrawing: async (entry) => ({ added: [entry], didNotFit: [], failed: [] }),
    onSent: note("sent"),
    deleteEntries: async (entries) => entries,
    onShowInChat: note("show in chat"),
    onOpenThread: note("open thread"),
    onOpenRemoteTask: note("open task"),
    onOpenFile: note("open file"),
    ...options,
  };
  const pane = await mount(async () => {
    const { ThreadAttachmentsPane } = await import("./ThreadAttachmentsPane");
    return (update) => <ThreadAttachmentsPane {...props} {...update} />;
  });
  return { ...pane, calls, show: (next: Partial<ThreadAttachmentsPaneProps>) => pane.show(next) };
}

function InspectorColumn(props: {
  readonly onOpen: (target: ThreadInspectorTarget) => void;
  readonly children: ReactNode;
}) {
  const pane = use(WorkspacePaneStateContext);
  return (
    <WorkspacePaneStateContext
      value={{ ...pane, fileInspector: { ...pane.fileInspector, supported: true } }}
    >
      <ThreadInspectorNavigationContext value={props.onOpen}>
        {props.children}
      </ThreadInspectorNavigationContext>
    </WorkspacePaneStateContext>
  );
}

async function openSheet(
  place: "sheet" | "inspector" | "inspector column",
  entries: ReadonlyArray<ThreadAttachmentEntry>,
  cached: { readonly timestamp?: number; readonly waiting?: boolean } = {},
  initialMode?: "pick",
) {
  const navigation = createNavigationContainerRef();
  const calls: unknown[][] = [];
  const reads: unknown[] = [];
  await using setup = new AsyncDisposableStack();
  const registry = setup.adopt(AtomRegistry.make(), (made) => made.dispose());
  const pages = Atom.make(AsyncResult.success([listOf(entries)] as const, cached));
  setup.use(vi.spyOn(threadAttachments, "pages")).mockImplementation((target) => {
    if (!reads.length) calls.push(["read", target]);
    reads.push(target);
    return pages;
  });
  for (const name of ["goBack", "navigate", "dispatch"] as const) {
    setup
      .use(vi.spyOn(navigation, name))
      .mockImplementation((...args: unknown[]) => void calls.push([name, ...args]));
  }
  setup.use(vi.spyOn(AppBar, "AppBar")).mockReturnValue(<></>);
  const header = setup.use(vi.spyOn(SheetHeader, "SheetHeader")).mockReturnValue(<></>);
  setup.use(vi.spyOn(Actions, "useThreadAttachmentAccess")).mockReturnValue(mayAll);
  setup
    .use(vi.spyOn(Actions, "useAddFilesToThreadChat"))
    .mockReturnValue(async (items) => ({ added: items, didNotFit: [], failed: [] }));
  setup.use(vi.spyOn(Actions, "useDeleteThreadAttachments")).mockReturnValue(async () => []);
  setup
    .use(vi.spyOn(LinkedThread, "useLinkedThreadReach"))
    .mockReturnValue({ ownConnection: () => ({ connected: true }), isLinked: () => false });
  const sheet = setup.use(
    await mount(async () => {
      const { ThreadAttachmentsSheet } = await import("./ThreadAttachmentsSheet");
      const sheet = (
        <ThreadAttachmentsSheet
          presentation={place === "sheet" ? "sheet" : "inspector"}
          route={{ params: { environmentId, threadId, ...(initialMode ? { initialMode } : {}) } }}
        />
      );
      return () => (
        <RegistryContext value={registry}>
          {place === "inspector column" ? (
            <InspectorColumn onOpen={(target) => void calls.push(["open beside", target])}>
              {sheet}
            </InspectorColumn>
          ) : (
            sheet
          )}
        </RegistryContext>
      );
    }),
  );
  const open = setup.move();
  const chooseFilter = (title: string) =>
    act(async () => {
      const kinds = header.mock.lastCall?.[0].menus?.[0]?.items[0];
      const choices = kinds && "items" in kinds ? kinds.items : [];
      const choice = choices.find((item) => item.title === title);
      if (!choice || !("onPress" in choice)) throw new Error(`No filter "${title}"`);
      choice.onPress();
    });
  return {
    ...sheet,
    reads,
    calls,
    registry,
    pages,
    chooseFilter,
    cancel: () =>
      act(async () => {
        header.mock.lastCall?.[0].onCancel?.();
      }),
    [Symbol.asyncDispose]: () => open.disposeAsync(),
  };
}

const controls = ["All", "Images", "Documents", "Pages", "Videos", "You", "Agents", "List view"];

it("sends the trimmed search and inline filters and clears search independently", async () => {
  await using sheet = await openSheet("sheet", [file("notes.txt")]);
  await sheet.press("Documents");
  await sheet.press("Agents");
  await sheet.search("  notes  ");
  expect(sheet.reads.at(-1)).toEqual({
    environmentId,
    input: { threadId, scope: "tree", maker: "agent", kind: "file", query: "notes" },
  });
  await sheet.press("Clear search");
  await sheet.press("You");
  expect(sheet.reads.at(-1)).toEqual({
    environmentId,
    input: { threadId, scope: "tree", kind: "file", maker: "user" },
  });
});

it("changes layout and shows the source turn from the file menu", async () => {
  const itemId = TurnItemId.make("tool-1");
  await using sheet = await openSheet("sheet", [
    file("notes.txt", { record: { _tag: "turn-item", itemId } }),
  ]);
  await sheet.press("List view");
  expect(sheet.text()).toContain("TXT · You · 2:02 PM");
  await sheet.press("Grid view");
  expect(sheet.text()).not.toContain("TXT · You · 2:02 PM");
  const key = scopedThreadKey(environmentId, threadId);
  try {
    await sheet.chooseAction("Show in chat");
    expect(pendingThreadMessageJump(key)).toBe(itemId);
    expect(sheet.calls.at(-1)).toEqual(["goBack"]);
  } finally {
    finishThreadMessageJump(key);
  }
});

it("picks in one tap when opened from the composer", async () => {
  await using pane = await openPane({ initialMode: "pick", list: listOf([file("notes.txt")]) });
  expect(pane.title()).toBe("0 selected");
  await pane.press(tile("notes.txt"));
  await pane.press("Add 1 to chat");
  expect(pane.calls).toEqual([["sent"]]);
});

const tile = (name: string, maker = "You") => `${name}, ${maker}, 2:02 PM`;

it.each([
  [
    "an old server",
    { access: { ...readOnly, needsServerUpdate: true }, list: null },
    "Update this environment's CoCode server",
    [],
  ],
  ["no connection and no list", { access: offline, list: null }, "You are offline", []],
  ["a failed read", { list: null, hasFailed: true }, "Could not load attachments", ["Retry"]],
  ["an empty thread", {}, "No attachments yet", []],
  [
    "a filter without a match",
    { filter: { ...EVERYTHING, kind: "video" } },
    "Nothing matches these filters",
    ["Clear filters"],
  ],
] satisfies ReadonlyArray<
  readonly [string, Partial<ThreadAttachmentsPaneProps>, string, ReadonlyArray<string>]
>)("says what to do for %s", async (_, props, text, buttons) => {
  await using pane = await openPane(props);

  expect(pane.text()).toContain(text);
  expect(pane.buttons()).toEqual(
    "access" in props && props.access.needsServerUpdate ? buttons : [...controls, ...buttons],
  );
});

it("keeps the threads of the list when a person clears the other filters", async () => {
  await using pane = await openPane({
    filter: {
      scope: "thread",
      kind: "video",
      makerThreadId: webCheck,
      maker: "agent",
      query: "demo",
    },
  });
  await pane.press("Clear filters");

  expect(pane.calls).toEqual([["filter", { ...EVERYTHING, scope: "thread" }]]);
});

it.each([
  ["offline", offline, "You are offline"],
  ["read-only", readOnly, "notes.txt"],
])(
  "lists and opens files, and offers no action, in a session that is %s",
  async (_, access, text) => {
    await using pane = await openPane({ access, list: listOf([file("notes.txt")]) });
    await pane.press(tile("notes.txt"));

    expect(pane.text()).toContain(text);
    expect(pane.buttons()).toEqual([...controls, tile("notes.txt")]);
    expect(pane.calls).toEqual([
      [
        "open file",
        {
          ...openedFile,
        },
      ],
    ]);
  },
);

it("opens the thread of an agent that ran on another machine", async () => {
  const task = {
    environmentId: EnvironmentId.make("studio"),
    environmentLabel: "Studio Mac",
    threadId: ThreadId.make("remote"),
  };
  await using pane = await openPane({ list: listOf([], { remoteTasks: [task] }) });
  await pane.press("1 agent ran on Studio MacOpen thread");

  expect(pane.calls).toEqual([["open task", task]]);
});

it("offers Delete and no Add to chat in a thread that a provider started", async () => {
  await using pane = await openPane({
    access: { ...mayAll, canAddToChat: false },
    list: listOf([file("notes.txt")]),
  });
  await pane.press("Select");
  await pane.press(tile("notes.txt"));

  expect(pane.title()).toBe("1 selected");
  expect(pane.buttons()).toEqual([
    "Cancel",
    "Deselect all",
    ...controls,
    tile("notes.txt"),
    "Delete",
  ]);
});

it("reads the next page at the end of the list only while there is one", async () => {
  const list = listOf([file("notes.txt")]);
  await using pane = await openPane({ list });
  await pane.press("ListEnd");
  await pane.show({ list: { ...list, nextCursor: "next" }, access: offline });
  await pane.press("ListEnd");
  expect(pane.calls).toEqual([]);

  await pane.show({ list: { ...list, nextCursor: "next" } });
  await pane.press("ListEnd");
  expect(pane.calls).toEqual([["load more"]]);
});

it("keeps what did not fit selected, and closes once everything is in the chat", async () => {
  const [a, b, c] = [file("a.txt"), file("b.txt"), file("c.txt")];
  const sent: string[][] = [];
  await using pane = await openPane({
    list: listOf([a, b, c]),
    addToChat: async (entries) => {
      sent.push(entries.map(({ name }) => name));
      return sent.length === 1
        ? { added: [a], didNotFit: [c], failed: [] }
        : { added: entries, didNotFit: [], failed: [] };
    },
  });
  await pane.press("Select");
  await pane.press(tile("a.txt"));
  await pane.press(tile("c.txt"));
  await pane.press("Add 2 to chat");
  expect(pane.title()).toBe("1 selected");
  expect(pane.calls).toEqual([]);

  await pane.press("Add 1 to chat");
  expect(sent).toEqual([["a.txt", "c.txt"], ["c.txt"]]);
  expect(pane.title()).toBe("Attachments");
  expect(pane.calls).toEqual([["sent"]]);
});

it("keeps a file that a person selects while a delete runs", async () => {
  const [a, b] = [file("a.txt"), file("b.txt")];
  const deletion = Promise.withResolvers<ReadonlyArray<ThreadAttachmentEntry>>();
  await using pane = await openPane({
    list: listOf([a, b]),
    deleteEntries: (_entries, onConfirmed) => {
      onConfirmed?.();
      return deletion.promise;
    },
  });
  await pane.press("Select");
  await pane.press(tile("a.txt"));
  await pane.press("Delete");
  await pane.press(tile("b.txt"));
  await act(async () => deletion.resolve([a]));
  await pane.show({ list: listOf([b]) });

  expect(pane.title()).toBe("1 selected");
});

it("opens the pictures of the list with only the actions that the session allows", async () => {
  const list = listOf([screenshot("/sign-in"), file("notes.txt"), screenshot("/orders")]);
  await using pane = await openPane({ list, access: readOnly });
  await pane.press(tile("/orders", "web-check"));
  const [, names, index, , , actions] = pane.viewer.opened[0] ?? [];
  expect([names, index, actions]).toEqual([
    ["/sign-in", "/orders"],
    1,
    { openThread: "Show in chat" },
  ]);

  await pane.act(0, "open-thread");
  expect(pane.calls).toEqual([["show in chat", list.entries[0]]]);
});

it("drops a picture from the viewer only when the server deleted it", async () => {
  const list = listOf([screenshot("/sign-in"), screenshot("/orders")]);
  await using pane = await openPane({
    list,
    deleteEntries: async (entries) => entries.filter(({ name }) => name === "/orders"),
  });
  await pane.press(tile("/sign-in", "web-check"));
  await pane.act(0, "delete");
  await pane.act(1, "delete");

  expect(pane.viewer.removed.map(([, index]) => index)).toEqual([1]);
});

const drawing = {
  uri: "file:///tmp/cocode-marked-1.jpeg",
  name: "/sign-in.jpeg",
  mimeType: "image/jpeg",
  sizeBytes: 9,
};

it.each([
  ["with a connection", mayAll],
  ["after the connection dropped", offline],
])("sends a drawing under the name of its picture %s", async (_, access) => {
  const entry = screenshot("/sign-in");
  const list = listOf([entry]);
  const sent: unknown[] = [];
  await using pane = await openPane({
    list,
    addDrawing: async (of, { dispose: _dispose, ...copy }) => {
      sent.push([of.key, copy]);
      return { added: [of], didNotFit: [], failed: [] };
    },
  });
  await pane.press(tile("/sign-in", "web-check"));
  await pane.show({ access });
  await pane.act(0, "marked-up", drawing);

  expect(sent).toEqual([[entry.key, { ...drawing, name: "sign-in.jpeg" }]]);
  expect(pane.calls).toEqual([["sent"]]);
});

it("leaves the next picture open when a send ends late", async () => {
  const entry = screenshot("/orders");
  const sending = Promise.withResolvers<AddedToDraft<ThreadAttachmentEntry>>();
  await using pane = await openPane({
    list: listOf([entry, screenshot("/sign-in")]),
    addToChat: () => sending.promise,
  });
  await pane.press(tile("/orders", "web-check"));
  await pane.act(0, "add-to-chat");
  await pane.press(tile("/sign-in", "web-check"));
  await act(async () => sending.resolve({ added: [entry], didNotFit: [], failed: [] }));

  expect(pane.viewer.opened).toHaveLength(2);
  expect(pane.calls).toEqual([]);
});

it("calls a list empty only after its answer came", async () => {
  await using pane = await openPane({ isAnswered: false });
  expect(pane.text()).not.toContain("No attachments yet");

  await pane.show({ isAnswered: true });
  expect(pane.text()).toContain("No attachments yet");
});

it("does not trust the empty list of an earlier visit", async () => {
  const cached = { timestamp: now.getTime() - 1000, waiting: true };
  await using sheet = await openSheet("sheet", [], cached);
  expect(sheet.text()).not.toContain("No attachments yet");

  const answer = AsyncResult.success([listOf([])] as const, { timestamp: now.getTime() });
  await act(async () => sheet.registry.set(sheet.pages, answer));
  expect(sheet.text()).toContain("No attachments yet");
});

it("keeps the text of an empty list when a person picks the same filter again", async () => {
  await using sheet = await openSheet("sheet", []);
  expect(sheet.text()).toContain("No attachments yet");
  vi.setSystemTime(now.getTime() + 1000);
  await sheet.chooseFilter("All");

  expect(sheet.text()).toContain("No attachments yet");
});

it("says the kind and the state of a tile to a person who does not see it", async () => {
  await using pane = await openPane({
    list: listOf([
      file("Summary.html", { kind: "page" }),
      file("oven.mp4", { kind: "video" }),
      screenshot("/orders"),
    ]),
  });
  vi.mocked(Assets.useImageAssetUrlState).mockReturnValue({
    _tag: "Failure",
    reason: "not-found",
  });
  await pane.show({ isAnswered: true });

  expect(pane.buttons()).toEqual([
    "Select",
    ...controls,
    "Summary.html, You, 2:02 PM, Page",
    "oven.mp4, You, 2:02 PM, Video",
    "/orders, web-check, 2:02 PM, The file is no longer on the disk",
  ]);
});

it("keeps the picture open when its thread is deleted", async () => {
  using alert = vi.spyOn(Dialog, "alert").mockReturnValue();
  const list = listOf([screenshot("/sign-in")]);
  await using pane = await openPane({
    list: {
      ...list,
      threads: list.threads.map((thread) =>
        thread.threadId === webCheck ? { ...thread, deleted: true } : thread,
      ),
    },
  });
  await pane.press(tile("/sign-in", "web-check"));
  await pane.act(0, "open-thread");

  expect(alert.mock.calls).toEqual([["This thread is no longer available"]]);
  expect(pane.calls).toEqual([]);
});

it("hides a deleted file before the next answer", async () => {
  const deleted = deletedAttachmentsAtom(EnvironmentId.make("environment"));
  await using sheet = await openSheet("sheet", [file("notes.txt"), file("plan.md")]);
  expect(sheet.buttons()).toEqual([...controls, tile("notes.txt"), tile("plan.md")]);
  await act(async () => sheet.registry.set(deleted, [`${threadId}/attachment:notes.txt`]));

  expect(sheet.buttons()).toEqual([...controls, tile("plan.md")]);
});

it("shows the name, the maker and the time of each picture in the viewer", async () => {
  const yesterday = DateTime.subtract(createdAt, { days: 1 });
  const list = listOf([screenshot("/sign-in"), { ...screenshot("/orders"), createdAt: yesterday }]);
  await using pane = await openPane({ list });
  await pane.press(tile("/sign-in", "web-check"));

  const [, titles, , , , , subtitles] = pane.viewer.opened[0] ?? [];
  expect([titles, subtitles]).toEqual([
    ["/sign-in", "/orders"],
    ["web-check, 2:02 PM", "web-check, 12/23 2:02 PM"],
  ]);
});

const openedFile = {
  sourceThreadId: threadId,
  attachmentKey: "attachment:notes.txt",
  attachmentKind: "file",
  recordKind: "message",
  recordId: "message-notes.txt",
  createdAt: DateTime.formatIso(createdAt),
  environmentId,
  threadId,
  attachmentId: "notes.txt",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: "0",
};

const child = { environmentId, threadId: webCheck };

it.each([
  {
    place: "sheet",
    file: [
      "dispatch",
      { type: "REPLACE", payload: { name: "ThreadAttachment", params: openedFile } },
    ],
    sent: [["goBack"]],
    owner: ["dispatch", { type: "REPLACE", payload: { name: "Thread", params: child } }],
  },
  {
    place: "inspector",
    file: ["navigate", "ThreadAttachment", openedFile],
    sent: [],
    owner: ["dispatch", { type: "PUSH", payload: { name: "Thread", params: child } }],
  },
  {
    place: "inspector column",
    file: ["navigate", "ThreadAttachment", openedFile],
    sent: [],
    owner: ["open beside", { type: "thread", ...child, openedFrom: "attachments" }],
  },
] as const)(
  "reads the whole tree, and the $place makes room for what a person opens or sends",
  async ({ place, file: opened, sent, owner }) => {
    await using sheet = await openSheet(place, [file("notes.txt"), screenshot("/orders")]);
    expect(sheet.calls.splice(0)).toEqual([
      ["read", { environmentId, input: { threadId, scope: "tree" } }],
    ]);

    await sheet.press(tile("notes.txt"));
    expect(sheet.calls.splice(0)).toEqual([opened]);

    await sheet.press(tile("/orders", "web-check"));
    await sheet.act(0, "add-to-chat");
    expect(sheet.calls.splice(0)).toEqual(sent);

    await sheet.press(tile("/orders", "web-check"));
    const key = scopedThreadKey(environmentId, webCheck);
    try {
      await sheet.act(0, "open-thread");
      expect(pendingThreadMessageJump(key)).toBe("message-/orders");
      expect(sheet.calls).toEqual([owner]);
    } finally {
      finishThreadMessageJump(key);
    }
  },
);

it("shows the loading tiles of a new filter in place of a message about no match", async () => {
  await using pane = await openPane({ list: listOf([file("notes.txt")]) });
  await pane.show({ list: null, filter: { ...EVERYTHING, kind: "video" } });

  expect(pane.text()).not.toContain("Nothing matches these filters");
  expect(pane.buttons()).toEqual(controls);

  await pane.show({ list: listOf([]), filter: { ...EVERYTHING, kind: "video" } });
  expect(pane.text()).toContain("Nothing matches these filters");
});

it("leaves the next screen alone when a send ends after the sheet closed", async () => {
  const entry = file("notes.txt");
  const sending = Promise.withResolvers<AddedToDraft<ThreadAttachmentEntry>>();
  const calls: unknown[][] = [];
  {
    await using pane = await openPane({
      list: listOf([entry]),
      addToChat: () => sending.promise,
      onSent: () => void calls.push(["sent"]),
    });
    await pane.press("Select");
    await pane.press(tile("notes.txt"));
    await pane.press("Add 1 to chat");
  }
  await act(async () => sending.resolve({ added: [entry], didNotFit: [], failed: [] }));

  expect(calls).toEqual([]);
});

it("returns to the composer on the first picker cancellation", async () => {
  await using sheet = await openSheet("sheet", [file("notes.txt")], {}, "pick");
  await sheet.cancel();
  expect(sheet.calls.at(-1)).toEqual(["goBack"]);
});

it("adds the entire selection across filter changes", async () => {
  const image = screenshot("plot.png");
  const doc = file("notes.txt");
  const added: ThreadAttachmentEntry[] = [];
  await using pane = await openPane({
    initialMode: "pick",
    list: listOf([image]),
    addToChat: async (entries) => {
      added.push(...entries);
      return { added: entries, didNotFit: [], failed: [] };
    },
  });
  await pane.press(tile(image.name, "web-check"));
  await pane.show({ filter: { ...EVERYTHING, kind: "file" }, list: listOf([doc]) });
  await pane.press("Select all");
  expect(pane.title()).toBe("2 selected");
  await pane.press("Deselect all");
  expect(pane.title()).toBe("1 selected");
  await pane.press(tile(doc.name));
  await pane.press("Add 2 to chat");
  expect(added).toEqual([image, doc]);
});

it("excludes shown images from bulk and viewer deletion", async () => {
  const image: ThreadAttachmentEntry = { ...screenshot("plot.png"), key: "shown-image:call:plot" };
  const doc = file("notes.txt");
  const deleted: ThreadAttachmentEntry[] = [];
  await using pane = await openPane({
    list: listOf([image, doc]),
    deleteEntries: async (entries) => {
      deleted.push(...entries);
      return entries;
    },
  });
  await pane.press("Select");
  await pane.press(tile(image.name, "web-check"));
  expect(pane.buttons()).not.toContain("Delete");
  await pane.press(tile(doc.name));
  await pane.press("Delete");
  expect(deleted).toEqual([doc]);
  expect(pane.title()).toBe("1 selected");
  await pane.press("Cancel");
  await pane.press(tile(image.name, "web-check"));
  expect(pane.viewer.opened[0]?.[5]).not.toHaveProperty("delete");
});

it("opens videos with the file action context", async () => {
  const video = file("clip.mp4", { kind: "video", mimeType: "video/mp4" });
  await using pane = await openPane({ list: listOf([video]) });
  await pane.press(tile(video.name) + ", Video");
  expect(pane.calls).toEqual([
    [
      "open file",
      expect.objectContaining({
        attachmentKind: "video",
        attachmentKey: video.key,
        recordId: "message-clip.mp4",
      }),
    ],
  ]);
});
