import { WorkspaceMutationIdContext } from "../chat/ChatMarkdownMedia";
import { InlineAudioPreview } from "./InlineAudioPreview";
import recording from "~/assets/notification-input.mp3?url";
import { DEFAULT_THEMES, preloadHighlighter } from "@pierre/diffs";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { EnvironmentId, ThreadId, type ProjectReadFileResult } from "@cocode/contracts";
import { AsyncResult } from "effect/reactivity";
import JSZip from "jszip";
import { createContext, StrictMode, use, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import appCss from "~/index.css?inline";
import { isMacPlatform } from "~/lib/utils";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";

const RefreshPending = createContext(false);

const state = vi.hoisted(() => ({
  file: null as ProjectReadFileResult | null,
  fileRefresh: vi.fn(),
  optimistic: null as ProjectReadFileResult | null,
  writeFile: vi.fn(),
  assetUrl: { _tag: "Loading" } as import("~/assets/assetUrls").AssetUrlState,
  assetUrlForRevision: null as
    | ((
        revision: string | null | undefined,
        waiting: boolean,
      ) => import("~/assets/assetUrls").AssetUrlState)
    | null,
  assetResources: [] as Array<import("@cocode/contracts").AssetResource>,
  mintUrl: vi.fn<() => Promise<string | null>>(),
  browserAssetMints: 0,
  openedBrowserUrls: [] as string[],
  diffWorkersReady: true,
  isLocalFile: false,
}));

vi.mock(import("@cocode/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: unknown) =>
    state.writeFile(request)) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.writeFile) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "dark" }) as never,
  useRenderedAppearance: () => "dark",
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => state.mintUrl,
  useAssetUrlState: (
    _environmentId: unknown,
    resource: import("@cocode/contracts").AssetResource | null,
    revision?: string | null,
  ) => {
    const waiting = use(RefreshPending);
    if (resource) state.assetResources.push(resource);
    return state.assetUrlForRevision
      ? state.assetUrlForRevision(revision, waiting)
      : state.assetUrl;
  },
}));
vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  usePreviewAvailable: () => true,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://environment.test",
}));
vi.mock(import("~/state/clientHostEnvironment"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    clientHostEnvironmentAtom: (() => Atom.make(state.isLocalFile)) as never,
  };
});
vi.mock(import("~/state/assets"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  // Like the real query family, a minted URL stays cached until the atom is refreshed.
  const createUrl = Atom.family((_key: string) =>
    Atom.make(
      Effect.sync(() => ({
        relativeUrl: `/api/assets/mint-${++state.browserAssetMints}/page.html`,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })),
    ).pipe(Atom.keepAlive),
  );
  return {
    ...actual,
    assetEnvironment: {
      ...actual.assetEnvironment,
      createUrl: ((target: { input: { resource: { path: string } } }) =>
        createUrl(target.input.resource.path)) as never,
    },
  };
});
vi.mock(import("~/browser/openFileInPreview"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    openFileInPreview: (async (input: Parameters<typeof actual.openFileInPreview>[0]) => {
      const result = await input.createAssetUrl({
        environmentId: input.threadRef.environmentId,
        input: {
          resource: {
            _tag: "workspace-file",
            threadId: input.threadRef.threadId,
            path: input.filePath,
          },
        },
      });
      if (result._tag === "Success") state.openedBrowserUrls.push(result.value.relativeUrl);
      return AsyncResult.success(undefined);
    }) as never,
  };
});
// The Word engine compiles a large WebAssembly bundle; these tests only need the URL it loads.
vi.mock(import("./OfficeFilePreview"), () => ({
  OfficeFilePreview: ({ src }: { src: string }) => <div data-testid="office-preview">{src}</div>,
}));
vi.mock(import("./FileBreadcrumbs"), () => ({ FileBreadcrumbs: () => <></> }));
vi.mock(import("./FileBrowserPanel"), () => ({
  default: ({ onRefreshSelectedFile }: { onRefreshSelectedFile?: () => void }) => (
    <div role="tree">
      {onRefreshSelectedFile ? (
        <button type="button" onClick={onRefreshSelectedFile}>
          Refresh workspace files
        </button>
      ) : null}
      <button type="button" role="treeitem" data-item-path="src/">
        src
      </button>
      <button type="button" role="treeitem" data-item-path="server.ts">
        server.ts
      </button>
    </div>
  ),
}));
vi.mock(import("../DiffWorkerPoolProvider"), () => ({
  // Like the real provider, a pool that is still starting unmounts the viewer it wraps.
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => (
    <>{state.diffWorkersReady ? children : null}</>
  ),
}));
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: () => ({
    data: state.file,
    error: null,
    isPending: false,
    readError: null,
    isNotFile: false,
    isFile: true,
    refresh: state.fileRefresh,
  }),
  getOptimisticProjectFileQueryData: () => state.optimistic,
  getUnsavedProjectFileQueryData: () => null,
  setProjectFileQueryData: (
    _environmentId: EnvironmentId,
    _cwd: string,
    relativePath: string,
    contents: string,
  ) => {
    state.optimistic = { relativePath, contents, truncated: false, byteLength: contents.length };
  },
  confirmProjectFileQueryData: () => true,
}));

import { __resetClientSettingsPersistenceForTests } from "~/hooks/useSettings";
import FilePreviewPanel from "./FilePreviewPanel";
import BinaryViewer from "./BinaryViewer";

const environmentId = EnvironmentId.make("markdown-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
function setup() {
  const keys = ["cocode.fileExplorerOpen", "cocode.renderMarkdown"];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  state.file = null;
  state.isLocalFile = false;
  state.fileRefresh.mockReset();
  state.optimistic = null;
  state.assetUrl = { _tag: "Loading" };
  state.assetUrlForRevision = null;
  state.assetResources = [];
  state.openedBrowserUrls = [];
  state.diffWorkersReady = true;
  let mints = 0;
  state.mintUrl.mockReset().mockImplementation(async () => `/assets/report.docx?mint=${++mints}`);
  state.writeFile.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  return {
    [Symbol.dispose]() {
      for (const [index, key] of keys.entries()) {
        const value = previous[index];
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
}

function markdownPreview(
  truncated: boolean,
  contents = "- [ ] Keep the rest of this file\n",
  relativePath = "tasks.md",
) {
  state.file = {
    relativePath,
    contents,
    byteLength: truncated ? 1_200_000 : contents.length,
    truncated,
  };
  return filePreview(relativePath);
}

function filePreview(
  relativePath: string,
  workspaceMutationId: string | null = null,
  reveal: { line: number; requestId: number } | null = null,
  thread = threadRef,
) {
  return (
    <FilePreviewPanel
      environmentId={environmentId}
      cwd="/workspace"
      projectName="Project"
      relativePath={relativePath}
      threadRef={thread}
      composerDraftTarget={thread}
      keybindings={[]}
      availableEditors={[]}
      openInShortcutEnabled={false}
      revealLine={reveal?.line ?? null}
      revealRequestId={reveal?.requestId ?? 0}
      onOpenFile={vi.fn()}
      onNavigateFolder={vi.fn()}
      folderTrail={undefined}
      onPendingChange={vi.fn()}
      selectedFilePending={false}
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function documentPreview(workspaceMutationId: string, fileRevision: string) {
  state.file = null;
  state.assetUrl = {
    _tag: "Success",
    url: "/assets/report.docx",
    expiresAt: Number.MAX_SAFE_INTEGER,
    fileRevision,
  };
  return filePreview("report.docx", workspaceMutationId);
}

function deepActiveElement() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

describe("source file focus", () => {
  it("[control:viewer-typing] types in the file after Find", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const panel = () => (
      <div {...workspaceAreaProps("panel", 1, "Workspace panel")}>
        <div data-right-panel-surface-content>{filePreview("server.ts")}</div>
      </div>
    );
    const editorHasFocus = () => expect(deepActiveElement()?.matches("[data-content]")).toBe(true);

    await using screen = await render(panel());
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    expect(focus.focus("panel")).toBe(true);
    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 18,
      truncated: false,
    };
    await screen.rerender(panel());
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard("x");
    await vi.waitFor(() => expect(deepActiveElement()?.textContent).toContain("xconst server"));

    (deepActiveElement() as HTMLElement).blur();
    expect(focus.focus("panel", false)).toBe(true);
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    await vi.waitFor(() => expect(deepActiveElement()).toBeInstanceOf(HTMLInputElement));
    const findField = deepActiveElement();
    if (!(findField instanceof HTMLInputElement)) throw new Error("Expected the find field");
    await userEvent.keyboard("server");
    findField.blur();
    expect(focus.focus("panel", false)).toBe(true);
    await vi.waitFor(editorHasFocus);
    const editor = deepActiveElement();
    await userEvent.keyboard("ab");
    await vi.waitFor(() => expect(editor?.textContent).toContain("xabconst server"));
    expect(findField.value).toBe("server");
    editorHasFocus();
  });

  it("does not undo a reload from disk back over the reloaded file", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const file = (contents: string) => {
      state.file = {
        relativePath: "server.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("server.ts");
    };
    const editor = () =>
      [...document.querySelectorAll("*")]
        .map((element) => element.shadowRoot?.querySelector<HTMLElement>("[data-content]"))
        .find((content) => content != null);

    await using screen = await render(file("const server = 1;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 1"));
    await screen.rerender(file("const server = 2;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 2"));

    requirePresent(editor()).focus();
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    expect(state.optimistic?.contents ?? "const server = 2;\n").toBe("const server = 2;\n");
    expect(editor()?.textContent).toContain("server = 2");
  });
});

describe("source file scroll", () => {
  it("returns a file tab to where it was scrolled after another file was shown", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const sourceFile = (relativePath: string, lines: number) => {
      const contents = Array.from({ length: lines }, (_, i) => `const line${i} = ${i};`).join("\n");
      state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
      // The app mounts under StrictMode, whose remount must not wipe the saved offset.
      return (
        <StrictMode>
          <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
            {filePreview(relativePath)}
          </div>
        </StrictMode>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");

    await using screen = await render(sourceFile("a.ts", 2000));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(5000));
    requirePresent(scroller()).scrollTop = 4200;
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));

    await screen.rerender(sourceFile("b.ts", 1500));
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(0));
    await screen.rerender(sourceFile("a.ts", 2000));

    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));
  });

  it("centers a linked line in a scrolled read-only file, and again when the viewer is rebuilt", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["text"] });
    // Wrapped lines of differing lengths, so the viewer estimates heights until it measures them.
    const contents = Array.from(
      { length: 140 },
      (_, i) =>
        `Line ${i + 1}. ${"Notes that wrap across the preview. ".repeat(2 + ((i * 7) % 9))}`,
    ).join("\n");
    // A file outside the workspace is read-only, which CodeView renders.
    const hostFile = (reveal: { line: number; requestId: number } | null) => {
      const relativePath = "/outside/notes.txt";
      state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
      return (
        <div style={{ height: 400, width: 500, display: "flex", flexDirection: "column" }}>
          {filePreview(relativePath, null, reveal)}
        </div>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");
    const row = (line: number) =>
      document.querySelector("diffs-container")?.shadowRoot?.querySelector(`[data-line="${line}"]`);
    const middle = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect ? (rect.top + rect.bottom) / 2 : Number.NaN;
    };
    const lineIsCentered = () =>
      expect(Math.abs(middle(row(82)) - middle(scroller()))).toBeLessThan(2);

    await using screen = await render(hostFile(null));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(3000));
    scroller()!.scrollTop = 2500;
    // The viewer has moved its window of mounted rows to the new offset.
    await vi.waitFor(() => expect(row(1)).toBeNull());

    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(lineIsCentered);

    // Starting the worker pool unmounts the viewer and mounts a new one.
    state.diffWorkersReady = false;
    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(() => expect(scroller()).toBeNull());
    state.diffWorkersReady = true;
    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(lineIsCentered);
  });

  it.each([
    {
      label: "keeps a downward drag whose anchor stays mounted across a window shift",
      startLine: 65,
      initialScrollLine: 65,
      direction: "down" as const,
      targetFirstMounted: 101,
      expectedIncludedLine: 121,
    },
    {
      label: "keeps a downward drag whose anchor unmounts on a window shift",
      startLine: 5,
      initialScrollLine: null,
      direction: "down" as const,
      targetFirstMounted: 101,
      expectedIncludedLine: 121,
    },
    {
      label: "keeps an upward drag whose anchor unmounts on a window shift",
      startLine: 385,
      initialScrollLine: 385,
      direction: "up" as const,
      targetFirstMounted: 201,
      expectedIncludedLine: 290,
    },
  ])(
    "[control:sync-fix-51308] $label",
    async ({
      label,
      startLine,
      initialScrollLine,
      direction,
      targetFirstMounted,
      expectedIncludedLine,
    }) => {
      using _settings = setup();
      localStorage.setItem("cocode.renderMarkdown", "false");
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["markdown"] });

      const lines = Array.from({ length: 400 }, (_, index) => `line ${index + 1} markdown content`);
      const contents = `${lines.join("\n")}\n`;
      state.file = {
        relativePath: "notes.md",
        contents,
        byteLength: contents.length,
        truncated: false,
      };

      await using screen = await render(
        <div style={{ width: 560, height: 400, display: "flex", flexDirection: "column" }}>
          {/* Each case gets its own thread so it does not resume the previous case's scroll. */}
          {filePreview("notes.md", null, null, { environmentId, threadId: ThreadId.make(label) })}
        </div>,
      );

      const shadowRoot = () => screen.container.querySelector("diffs-container")?.shadowRoot;
      const rows = () => shadowRoot()?.querySelectorAll<HTMLElement>("[data-line]") ?? [];
      await vi.waitFor(() =>
        expect(
          shadowRoot()?.querySelector('[data-content][contenteditable="true"]'),
        ).not.toBeNull(),
      );

      const scroller = screen.container.querySelector<HTMLElement>(".file-preview-virtualizer")!;
      if (initialScrollLine !== null) {
        if (direction === "up") {
          await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(5000));
          scroller.scrollTop = scroller.scrollHeight;
          await vi.waitFor(() =>
            expect(
              [...rows()].some((row) => row.getAttribute("data-line") === String(startLine)),
            ).toBe(true),
          );
        }
        const target = [...rows()].find(
          (row) => row.getAttribute("data-line") === String(initialScrollLine),
        );
        expect(target).toBeDefined();
        target!.scrollIntoView({ block: direction === "up" ? "end" : "start" });
        await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
      }

      const startRow = [...rows()].find(
        (row) => row.getAttribute("data-line") === String(startLine),
      );
      expect(startRow).toBeDefined();
      const startRect = startRow!.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const nearEdgeY = direction === "down" ? scrollerRect.bottom - 5 : scrollerRect.top + 5;
      const outsideEdgeY = direction === "down" ? scrollerRect.bottom + 60 : scrollerRect.top - 60;
      const frame = window.frameElement?.getBoundingClientRect();
      const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
        cdp().send("Input.dispatchMouseEvent", {
          type,
          x: x + (frame?.left ?? 0),
          y: y + (frame?.top ?? 0),
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });

      const startX = direction === "up" ? startRect.left + 140 : startRect.left + 2;
      // The editor records the drag anchor on the press's selectionchange; drag only after it.
      const anchored = new Promise((resolve) =>
        document.addEventListener("selectionchange", resolve, { once: true }),
      );
      await mouse("mousePressed", startX, startRect.top + 5);
      await anchored;
      await mouse("mouseMoved", startRect.left + 80, nearEdgeY);
      const firstMounted = () => Number(rows()[0]?.getAttribute("data-line"));
      const rowsPerMove = 20;
      const step = rowsPerMove * startRect.height * (direction === "down" ? 1 : -1);
      for (let offset = 0; offset < lines.length; offset += rowsPerMove) {
        scroller.scrollTop += step;
        await mouse("mouseMoved", startRect.left + 80, outsideEdgeY);
        const first = firstMounted();
        if (direction === "down" ? first >= targetFirstMounted : first <= targetFirstMounted) break;
      }
      if (direction === "down") {
        expect(firstMounted()).toBeGreaterThanOrEqual(targetFirstMounted);
      } else {
        expect(firstMounted()).toBeLessThanOrEqual(targetFirstMounted);
      }
      await mouse("mouseReleased", startRect.left + 80, outsideEdgeY);

      const overlayRanges = shadowRoot()!.querySelectorAll("[data-selection-range]");
      expect(overlayRanges.length).toBeGreaterThan(0);

      const clipboardData = new DataTransfer();
      const contentEl = shadowRoot()!.querySelector("[data-content]")!;
      const handled = !contentEl.dispatchEvent(
        new ClipboardEvent("copy", {
          clipboardData,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      expect(handled).toBe(true);
      const copied = clipboardData.getData("text/plain");
      expect(copied).toContain(`line ${startLine} `);
      expect(copied).toContain(`line ${expectedIncludedLine} markdown content`);
    },
  );
});

it("[control:sync-fix-52406] keeps inline audio across URL renewals and reloads replaced recordings at the same URL", async () => {
  using _settings = setup();
  const preview = (mutation: string) => (
    <WorkspaceMutationIdContext value={mutation}>
      <InlineAudioPreview
        name="sound.mp3"
        environmentId={environmentId}
        resource={{
          _tag: "media-file",
          threadId: threadRef.threadId,
          path: "/repo/sound.mp3",
        }}
      />
    </WorkspaceMutationIdContext>
  );
  const grants = new Map<string | null | undefined, typeof state.assetUrl>();
  state.assetUrlForRevision = (revision) => {
    const grant = grants.get(revision) ?? state.assetUrl;
    grants.set(revision, grant);
    return grant;
  };
  const mint = (id: number, fileRevision: string) => {
    state.assetUrl = {
      _tag: "Success",
      url: `${recording}?mint=${id}`,
      expiresAt: 0,
      fileRevision,
    };
  };
  mint(1, "original");
  await using screen = await render(preview("first"));
  await expect.element(screen.getByRole("button", { name: "Play sound.mp3" })).toBeEnabled();
  const original = requirePresent(screen.container.querySelector("audio"));
  mint(2, "original");
  await screen.rerender(preview("second"));
  expect(screen.container.querySelector("audio")).toBe(original);
  expect(new URL(original.src).searchParams.get("mint")).toBe("1");
  mint(1, "replacement");
  await screen.rerender(preview("third"));
  const reloaded = requirePresent(screen.container.querySelector("audio"));
  expect(reloaded).not.toBe(original);
  expect(new URL(reloaded.src).searchParams.get("file-revision")).toBe("replacement");
});

describe("rendered Markdown task saves", () => {
  it("renders the whole file of a truncated read, read-only", async () => {
    using _settings = setup();
    state.assetUrl = {
      _tag: "Success",
      url: "/assets/tasks.md",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        new URL(String(input), location.href).pathname === "/assets/tasks.md"
          ? Promise.resolve(
              new Response("- [ ] Keep the rest of this file\n\nPast the first megabyte\n"),
            )
          : realFetch(input, init),
      );
    await using screen = await render(markdownPreview(true));
    await expect.element(screen.getByText("Past the first megabyte")).toBeVisible();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.disabled).toBe(true);
    await act(async () => checkbox.click());
    expect(state.optimistic).toBeNull();
    expect(state.writeFile).not.toHaveBeenCalled();
  });

  it("still toggles and saves tasks from a complete read", async () => {
    using _settings = setup();
    await using screen = await render(markdownPreview(false));
    // The virtualized list mounts its pieces after measuring the viewport.
    await expect.element(screen.getByRole("checkbox")).toBeInTheDocument();
    using _timers = fakeTimers();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(false);
    await act(async () => checkbox.click());
    await vi.advanceTimersByTimeAsync(500);
    expect(state.writeFile).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        cwd: "/workspace",
        relativePath: "tasks.md",
        contents: "- [x] Keep the rest of this file\n",
      },
    });
  });
});

describe("workspace document previews", () => {
  it("keeps an unchanged document loaded when another workspace change lands", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");
    const loaded = preview.element();

    await screen.rerender(documentPreview("mutation-2", "revision-1"));

    expect(state.mintUrl, "an unchanged document re-minted its URL").toHaveBeenCalledOnce();
    expect(screen.container.contains(loaded), "an unchanged document was remounted").toBe(true);
  });

  it("loads the new bytes when the document itself changes", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");

    await screen.rerender(documentPreview("mutation-2", "revision-2"));

    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=2");
  });
});

describe("open file in preview browser", () => {
  it("mints a fresh asset URL on every click so the browser cannot reuse cached bytes", async () => {
    using _settings = setup();
    state.file = {
      relativePath: "page.html",
      contents: "<h1>page</h1>",
      byteLength: 13,
      truncated: false,
    };
    await using screen = await render(filePreview("page.html"));
    const button = screen.getByRole("button", { name: "Open file in preview browser" });

    await userEvent.click(button);
    await vi.waitFor(() => expect(state.openedBrowserUrls).toHaveLength(1));
    await userEvent.click(button);
    await vi.waitFor(() => expect(state.openedBrowserUrls).toHaveLength(2));

    expect(state.openedBrowserUrls[1], "the second click reused the first signed URL").not.toBe(
      state.openedBrowserUrls[0],
    );
  });
});

describe("workspace browser preview refresh", () => {
  it.each([
    {
      label: "reloads a rendered HTML preview on refresh when fileRevision advances",
      relativePath: "page.html",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
    },
    {
      label: "reloads a rendered HTML preview on refresh without a server fileRevision",
      relativePath: "page.html",
      workspaceMutationId: "mutation-1" as string | null,
      withFileRevision: false,
    },
    {
      label: "reloads a PDF preview on refresh when fileRevision advances",
      relativePath: "report.pdf",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
    },
  ])("$label", async ({ relativePath, workspaceMutationId, withFileRevision }) => {
    using _settings = setup();
    state.isLocalFile = true;
    using _native = vi.spyOn(navigator, "pdfViewerEnabled", "get").mockReturnValue(true);
    localStorage.setItem("cocode.fileExplorerOpen", "true");
    const isPdf = relativePath.endsWith(".pdf");
    const mediaType = isPdf ? "application/pdf" : "text/html";
    const v1Url = `data:${mediaType},v1`;
    const v2Url = `data:${mediaType},v2`;
    if (!isPdf) {
      state.file = {
        relativePath,
        contents: "<h1>v1</h1>",
        byteLength: 11,
        truncated: false,
      };
    }
    const seenRevisions: Array<string | null | undefined> = [];
    state.assetUrlForRevision = (revision) => {
      seenRevisions.push(revision);
      const refreshed = revision !== workspaceMutationId;
      return {
        _tag: "Success",
        url: refreshed ? v2Url : v1Url,
        expiresAt: Number.MAX_SAFE_INTEGER,
        ...(withFileRevision ? { fileRevision: refreshed ? "rev-2" : "rev-1" } : {}),
      };
    };

    await using screen = await render(filePreview(relativePath, workspaceMutationId));
    const shownIframeSrc = () =>
      screen.container.querySelector('iframe:not([aria-hidden="true"])')?.getAttribute("src");
    await vi.waitFor(() => expect(shownIframeSrc()?.startsWith(v1Url)).toBe(true));

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

    await vi.waitFor(() => expect(shownIframeSrc()?.startsWith(v2Url)).toBe(true));
    expect(seenRevisions.at(-1)).not.toBe(workspaceMutationId);
    if (isPdf) expect(state.fileRefresh).not.toHaveBeenCalled();
    else expect(state.fileRefresh).toHaveBeenCalledOnce();
  });
});

describe("workspace large file preview refresh", () => {
  it.each([
    {
      label: "reloads a large file preview on refresh when fileRevision advances",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
      assetPath: "/assets/large-refresh-rev.md",
    },
    {
      label: "reloads a large file preview on refresh without a server fileRevision",
      workspaceMutationId: "mutation-1" as string | null,
      withFileRevision: false,
      assetPath: "/assets/large-refresh-legacy.md",
    },
  ])("$label", async ({ workspaceMutationId, withFileRevision, assetPath }) => {
    using _settings = setup();
    localStorage.setItem("cocode.fileExplorerOpen", "true");
    state.file = {
      relativePath: "large.md",
      contents: "Initial preview.\n",
      byteLength: 1_200_000,
      truncated: true,
    };
    state.assetUrlForRevision = (revision, waitingForRefresh) => {
      const refreshed = (revision ?? null) !== workspaceMutationId;
      if (refreshed && waitingForRefresh) {
        return {
          _tag: "Success",
          url: `${assetPath}?v=1`,
          expiresAt: Number.MAX_SAFE_INTEGER,
          waiting: true,
          ...(withFileRevision ? { fileRevision: "rev-1" } : {}),
        };
      }
      return {
        _tag: "Success",
        url: refreshed ? `${assetPath}?v=2` : `${assetPath}?v=1`,
        expiresAt: Number.MAX_SAFE_INTEGER,
        ...(withFileRevision ? { fileRevision: refreshed ? "rev-2" : "rev-1" } : {}),
      };
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(String(input), location.href);
      if (url.pathname !== assetPath) return realFetch(input, init);
      const version = url.searchParams.get("v");
      if (version === "1") return Promise.resolve(new Response("Initial large body.\n"));
      if (version === "2") return Promise.resolve(new Response("Updated large body.\n"));
      return Promise.resolve(new Response("", { status: 404 }));
    });

    const preview = (waiting: boolean) => (
      <RefreshPending value={waiting}>
        {filePreview("large.md", workspaceMutationId)}
      </RefreshPending>
    );
    await using screen = await render(preview(true));
    await expect.element(screen.getByText("Initial large body.")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));
    await expect.element(screen.getByRole("status", { name: "Loading file" })).toBeVisible();
    await screen.rerender(preview(false));

    await expect.element(screen.getByText("Updated large body.")).toBeVisible();
  });
});

describe("rendered Markdown select all", () => {
  it("copies the whole chunked file with its own line endings", async () => {
    using _settings = setup();
    const contents = `first\r\r# ${"x\r\r# ".repeat(2_000)}end`;
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "cr.md")}
      </div>,
    );
    const firstChunk = await vi.waitFor(() => {
      const first = document.querySelector("h1");
      expect(first).not.toBeNull();
      return first!;
    });
    await userEvent.click(firstChunk);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    let copied: string | undefined;
    const read = (event: ClipboardEvent) => {
      copied = event.clipboardData?.getData("text/plain");
    };
    window.addEventListener("copy", read);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("copy", read) };
    document.execCommand("copy");
    expect(copied).toBe(contents);
  });
});

describe("table preview select all", () => {
  it("selects only the table, headers included, in archive and SQLite previews", async () => {
    using _style = withAppCss();
    const selectAll = isMacPlatform(navigator.platform)
      ? "{Meta>}a{/Meta}"
      : "{Control>}a{/Control}";
    const archiveSrc = URL.createObjectURL(
      new Blob([
        await new JSZip().file("readme.txt", "hello").generateAsync({ type: "arraybuffer" }),
      ]),
    );
    const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
      import("sql.js"),
      import("sql.js/dist/sql-wasm.wasm?url"),
    ]);
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const database = new SQL.Database();
    database.run(
      "CREATE TABLE products (name TEXT, price INTEGER); INSERT INTO products VALUES ('Widget Alpha', 29)",
    );
    const sqliteSrc = URL.createObjectURL(new Blob([new Uint8Array(database.export())]));
    database.close();
    try {
      {
        await using screen = await render(
          <>
            <p>Transcript text from the chat thread.</p>
            {sized(<BinaryViewer src={archiveSrc} name="bundle.zip" kind="archive" />)}
          </>,
        );
        await expect.element(screen.getByText("readme.txt")).toBeVisible();
        await userEvent.click(screen.getByText("1 KB"));
        await userEvent.keyboard(selectAll);
        const selection = window.getSelection()?.toString() ?? "";
        expect(selection).toContain("Name");
        expect(selection).toContain("readme.txt");
        expect(selection).not.toContain("Archive contents");
        expect(selection).not.toContain("Transcript text from the chat thread.");
      }

      {
        await using screen = await render(
          <>
            <p>Transcript text from the chat thread.</p>
            {sized(<BinaryViewer src={sqliteSrc} name="catalog.sqlite" kind="sqlite" />)}
          </>,
        );
        await expect.element(screen.getByText("Widget Alpha")).toBeVisible();
        await userEvent.click(screen.getByText("Widget Alpha"));
        await userEvent.keyboard(selectAll);
        const selection = window.getSelection()?.toString() ?? "";
        expect(selection).toContain("price");
        expect(selection).toContain("Widget Alpha");
        expect(selection).not.toContain("Read-only.");
        expect(selection).not.toContain("Transcript text from the chat thread.");

        window.getSelection()?.removeAllRanges();
        const scroller = screen
          .getByRole("table", { name: "catalog.sqlite: products" })
          .element().parentElement;
        await act(() =>
          screen.container.querySelector<HTMLButtonElement>('[aria-label="Table"]')!.focus(),
        );
        await userEvent.tab();
        expect(document.activeElement).toBe(scroller);
        await userEvent.keyboard(selectAll);
        const tabSelection = window.getSelection()?.toString() ?? "";
        expect(tabSelection).toContain("price");
        expect(tabSelection).toContain("Widget Alpha");
        expect(tabSelection).not.toContain("Read-only.");
        expect(tabSelection).not.toContain("Transcript text from the chat thread.");
      }
    } finally {
      URL.revokeObjectURL(archiveSrc);
      URL.revokeObjectURL(sqliteSrc);
    }
  });
});

describe("rendered Markdown fragment links", () => {
  const sections = Array.from(
    { length: 40 },
    (_, index) => `## Part ${index}\n\n${"Words. ".repeat(80)}`,
  );
  it("[control:sync-fix-52819] scrolls to a heading in a piece the list has not mounted yet", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const contents = `[Jump](#bottom-section)\n\n${sections.join("\n\n")}\n\n## Bottom Section\n`;
    await using screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "long.md")}
      </div>,
    );
    const link = screen.getByRole("link", { name: "Jump" });
    await expect.element(link).toBeVisible();
    expect(document.getElementById("user-content-bottom-section")).toBeNull();
    await userEvent.click(link);
    await expect.element(screen.getByRole("heading", { name: "Bottom Section" })).toBeInViewport();
  });

  it("[control:sync-fix-52927] resolves a repeated heading across distant pieces in both directions", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const contents = `## Setup\n\n[Second](#setup-1)\n\n${sections.join("\n\n")}\n\n## Setup\n\n[First](#setup)\n`;
    await using screen = await render(sized(markdownPreview(false, contents, "repeated.md")));
    const second = screen.getByRole("link", { name: "Second" });
    const first = screen.getByRole("link", { name: "First" });
    await expect.element(second).toBeInViewport();
    await userEvent.click(second);
    await expect.element(first).toBeInViewport();
    await userEvent.click(first);
    await expect.element(second).toBeInViewport();
  });

  it("[control:sync-fix-53186] reserves an explicit id in a later piece before assigning heading ids", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const contents = `[Jump](#bottom-section)\n\n## Setup\n\n${sections.join("\n\n")}\n\n## Bottom Section\n\n<a id="setup">Explicit</a> [Back](#setup-1)\n`;
    await using screen = await render(sized(markdownPreview(false, contents, "explicit.md")));
    const link = screen.getByRole("link", { name: "Jump" });
    await expect.element(link).toBeInViewport();
    await userEvent.click(link);
    await expect.element(screen.getByRole("heading", { name: "Bottom Section" })).toBeInViewport();
    await userEvent.click(screen.getByRole("link", { name: "Back" }));
    await expect.element(screen.getByRole("heading", { name: "Setup" })).toBeInViewport();
  });
});

describe("rendered Markdown relative images", () => {
  it.each([
    ["2026-11-23T14:05/README.md", "/workspace/2026-11-23T14:05/diagram.png"],
    ["/README.md", "/diagram.png"],
  ])("resolves relative images in %s against its folder", async (relativePath, expectedPath) => {
    using _settings = setup();
    await using _screen = await render(
      markdownPreview(false, "![diagram](diagram.png)\n", relativePath),
    );
    await vi.waitFor(() => expect(state.assetResources).not.toHaveLength(0));
    expect(state.assetResources).toContainEqual(
      expect.objectContaining({ _tag: "media-file", path: expectedPath }),
    );
  });
});

function withAppCss() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function sized(children: ReactNode) {
  return (
    <div style={{ width: 500, height: 400, display: "flex", flexDirection: "column" }}>
      {children}
    </div>
  );
}

describe("source file quotes", () => {
  async function openSelection() {
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    await using resources = new AsyncDisposableStack();
    resources.use(setup());
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    resources.defer(() => style.remove());
    const thread = { environmentId, threadId: ThreadId.make("quote-selection") };
    resources.defer(() => useComposerDraftStore.getState().clearComposerContent(thread));
    const preview = (contents: string) => {
      state.file = {
        relativePath: "src/sample.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return (
        <div className="flex h-[500px] w-[800px] flex-col">
          {filePreview("src/sample.ts", null, null, thread)}
        </div>
      );
    };
    const screen = resources.use(
      await render(
        preview("const alpha = 1;\nconst beta = 2;\nconst gamma = 3;\nconst delta = 4;"),
      ),
    );
    const select = async (keys: string) => {
      const root = await vi.waitFor(() => {
        const shadow = requirePresent(
          screen.container.querySelector("diffs-container")?.shadowRoot,
        );
        expect(shadow.querySelector('[data-content][contenteditable="true"]')).not.toBeNull();
        return shadow;
      });
      const anchored = new Promise<Event>((resolve) => {
        document.addEventListener("selectionchange", resolve, { once: true });
      });
      await userEvent.click(requirePresent(root.querySelector<HTMLElement>('[data-line="1"]')));
      await anchored;
      await vi.waitFor(() => {
        expect(deepActiveElement()?.matches("[data-content]")).toBe(true);
        expect(root.querySelector("[data-caret]")).not.toBeNull();
      });
      await userEvent.keyboard(keys);
      await vi.waitFor(() => expect(root.querySelector("[data-selection-range]")).not.toBeNull());
      return vi.waitFor(() =>
        requirePresent(document.querySelector("[data-file-selection-toolbar]")),
      );
    };
    const mounted = resources.move();
    return {
      screen,
      select,
      reload: () => screen.rerender(preview("const one = 10;\nconst two = 20;\n")),
      comments: () =>
        useComposerDraftStore.getState().getComposerDraft(thread)?.reviewComments ?? [],
      [Symbol.asyncDispose]: () => mounted.disposeAsync(),
    };
  }

  it("[control:sync-quote-editor] [control:sync-quote-keyboard] adds the exact lines to the draft from the toolbar and the comment form", async () => {
    await using file = await openSelection();
    const toolbar = await file.select("{Shift>}{ArrowDown}{ArrowDown}{ArrowRight}{/Shift}");
    document.dispatchEvent(new Event("selectionchange"));
    const root = requirePresent(file.screen.container.querySelector("diffs-container")?.shadowRoot);
    expect(root.querySelector("[data-selection-range]")).not.toBeNull();
    await userEvent.click(
      requirePresent(
        toolbar.querySelector<HTMLButtonElement>(
          'button[aria-label="Quote selection in composer"]',
        ),
      ),
    );
    await vi.waitFor(() => {
      expect(file.comments()).toHaveLength(1);
      expect(file.comments()[0]).toMatchObject({
        filePath: "src/sample.ts",
        sectionId: "file:src/sample.ts",
        sectionTitle: "File excerpt",
        rangeLabel: "L1 to L3",
        text: "",
        fenceLanguage: "ts",
        diff: "const alpha = 1;\nconst beta = 2;\nconst gamma = 3;",
      });
      expect(document.querySelector("[data-file-selection-toolbar]")).toBeNull();
    });
    const next = await file.select("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
    await userEvent.click(
      requirePresent(
        next.querySelector<HTMLButtonElement>('button[aria-label="Comment on selection"]'),
      ),
    );
    const quote = await vi.waitFor(() =>
      requirePresent(
        Array.from(
          file.screen.container.querySelectorAll("[data-diff-comment-annotation] button"),
        ).find((candidate) => candidate.textContent?.trim() === "Quote"),
      ),
    );
    await userEvent.click(quote);
    await vi.waitFor(() => {
      expect(file.comments()).toHaveLength(2);
      expect(file.comments()[1]).toMatchObject({
        rangeLabel: "L1 to L2",
        sectionTitle: "File excerpt",
        text: "",
      });
      expect(file.screen.container.querySelector("[data-diff-comment-annotation]")).toBeNull();
    });
  });

  it("[control:sync-quote-dismissal] dismisses the selection on Escape and on file reload without changing the draft", async () => {
    await using file = await openSelection();
    const keys = "{Shift>}{ArrowDown}{ArrowRight}{/Shift}";
    await file.select(keys);
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() =>
      expect(document.querySelector("[data-file-selection-toolbar]")).toBeNull(),
    );
    await file.select(keys);
    await file.reload();
    await vi.waitFor(() =>
      expect(document.querySelector("[data-file-selection-toolbar]")).toBeNull(),
    );
    expect(file.comments()).toEqual([]);
  });
});

it("[control:sync-fix-49907] [control:sync-fix-50102] keeps a draft on a CR line and lets the user comment again when its line is removed", async () => {
  using _settings = setup();
  await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
  const file = (contents: string) => {
    state.file = {
      relativePath: "server.ts",
      contents,
      byteLength: contents.length,
      truncated: false,
    };
    return filePreview("server.ts");
  };
  const lineNumber = (line: number) =>
    screen.container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLElement>(`[data-column-number="${line}"]`);
  await using screen = await render(file("const a = 1;\nconst b = 2;\nconst c = 3;\n"));
  await vi.waitFor(() => expect(lineNumber(3)).toBeTruthy());
  await userEvent.click(requirePresent(lineNumber(3)));
  await screen.getByRole("textbox", { name: "Comment on lines L3" }).fill("Unsent note");

  await screen.rerender(file("const a = 1;\rconst b = 2;\rconst c = 4;"));
  await expect
    .element(screen.getByRole("textbox", { name: "Comment on lines L3" }))
    .toHaveValue("Unsent note");
  await screen.rerender(file("const a = 1;\n"));
  await vi.waitFor(() => expect(lineNumber(3)).toBeNull());
  await userEvent.click(requirePresent(lineNumber(1)));
  await expect
    .element(screen.getByRole("textbox", { name: "Comment on lines L1" }))
    .toBeInTheDocument();
});

describe("workspace image previews", () => {
  it("[control:sync-fix-54097] keeps an unchanged image loaded across commands and reloads it on refresh", async () => {
    using _settings = setup();
    localStorage.setItem("cocode.fileExplorerOpen", "true");
    state.assetUrl = {
      _tag: "Success",
      url: "/favicon-16x16.png",
      expiresAt: Number.MAX_SAFE_INTEGER,
      fileRevision: "revision-1",
    };
    const image = () => screen.container.querySelector("img[src^='/favicon-16x16.png']");
    await using screen = await render(filePreview("diagram.png", "mutation-1"));
    await vi.waitFor(() => expect(image()).not.toBeNull());
    const loaded = image();

    await screen.rerender(filePreview("diagram.png", "mutation-2"));
    expect(image(), "an unchanged image was remounted").toBe(loaded);

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));
    await vi.waitFor(() => expect(requirePresent(image())).not.toBe(loaded));
  });
});
