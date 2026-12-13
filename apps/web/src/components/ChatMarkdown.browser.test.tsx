import type { Nodes } from "hast";
import { markdownTree } from "../markdown/wordsHast";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { splitMarkdown } from "@cocode/shared/markdownChunks";
import { ChunkedMarkdown } from "./files/ChunkedMarkdown";
import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { AsyncResult } from "effect/reactivity";
import { type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import "../index.css";

import { getSyntaxHighlighterPromise } from "../lib/syntaxHighlighting";
import { filesystemEnvironment } from "../state/filesystem";
import { useRightPanelStore } from "../rightPanelStore";
import type { MarkdownExtensions } from "../markdown/wordsHast";
import { setMarkdownTaskChecked } from "@cocode/shared/markdownTaskEdits";
import { HostImageUrlContext } from "./chat/hostImageUrl";

const { workspaceSearch, filesystemMetadata } = vi.hoisted(() => ({
  workspaceSearch: vi.fn(),
  filesystemMetadata: vi.fn(),
}));
const parsedSources = vi.hoisted(() => [] as string[]);
const nativeFileDrag = vi.hoisted(() => ({ enabled: false }));
vi.mock(import("../useNativeFileDrag"), async (original) => {
  const actual = await original();
  return {
    useNativeFileDrag: (...args: Parameters<typeof actual.useNativeFileDrag>) => {
      const drag = actual.useNativeFileDrag(...args);
      return nativeFileDrag.enabled
        ? { draggable: true as const, onDragStart: drag.onDragStart ?? (() => {}) }
        : drag;
    },
  };
});
vi.mock(import("../markdown/wordsHast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    wordsHast: (source, options) => {
      parsedSources.push(source);
      return actual.wordsHast(source, options);
    },
  };
});

vi.mock(import("../state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: ((family: unknown) =>
    family === filesystemEnvironment.getMetadata ? filesystemMetadata : workspaceSearch) as never,
}));

// Atoms derived from the server config run in the real registry over a missing config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  const modelsConfig = Atom.make({
    environment: { platform: { os: "darwin" }, capabilities: {} },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((environmentId: string) =>
        environmentId === "models" ? modelsConfig : noConfig) as never,
    },
  };
});
vi.mock(import("../state/session"), async (original) => {
  const { AuthStandardClientScopes } = await import("@cocode/contracts");
  const granted = new Set<string>(AuthStandardClientScopes);
  const hasScope = (environmentId: unknown, scope: string) =>
    environmentId !== null && granted.has(scope);
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
const deniedEnvironmentId = vi.hoisted(() => "denied-environment");
vi.mock(import("../state/filesystem"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useFilesystemReadAccess: (environmentId: EnvironmentId | null) =>
      environmentId === deniedEnvironmentId
        ? { canReadFiles: false, isPending: false, error: null }
        : actual.useFilesystemReadAccess(environmentId),
  };
});
const threadWorktrees = vi.hoisted(() => new Map<string, string>());
vi.mock(import("../state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readThreadShell: ((ref: { threadId: string }) => {
      const worktreePath = threadWorktrees.get(ref.threadId);
      return worktreePath === undefined ? actual.readThreadShell(ref as never) : { worktreePath };
    }) as never,
  };
});
vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
const { renderDiagram } = vi.hoisted(() => ({
  renderDiagram: vi.fn<(source: string) => Promise<string> | undefined>(),
}));
// Control rendering latency without running Mermaid layout.
vi.mock(import("./chat/MermaidDiagram"), async (original) => {
  const { use } = await import("react");
  return {
    ...(await original()),
    MermaidDiagram: ({ source }: { source: string }) => {
      const pending = renderDiagram(source);
      return <svg role="img" aria-label={pending ? use(pending) : "Diagram"} />;
    },
  };
});

const appearance = vi.hoisted(() => ({
  value: "light" as "light" | "dark",
  listeners: new Set<() => void>(),
}));
vi.mock(import("../hooks/useTheme"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    appearance.listeners.add(listener);
    return () => appearance.listeners.delete(listener);
  };
  return {
    ...(await original()),
    useRenderedAppearance: () => useSyncExternalStore(subscribe, () => appearance.value),
  };
});

const settingsOverrides = vi.hoisted(() => ({ mathRenderingEnabled: false }));
vi.mock(import("../hooks/useSettings"), async (original) => {
  const actual = await original();
  type Settings = ReturnType<typeof actual.getClientSettings>;
  function useClientSettings<T = Settings>(select?: (settings: Settings) => T): T {
    const settings = { ...actual.getClientSettings(), ...settingsOverrides };
    return select ? select(settings) : (settings as T);
  }
  return { ...actual, useClientSettings };
});

import { MarkdownFindContext } from "./chat/markdownFindContext";
import { collectThreadFindRanges } from "./chat/threadFindHighlights";
import ChatMarkdown from "./ChatMarkdown";
import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
} from "../markdown-clipboard";

function setup() {
  appearance.value = "light";
  parsedSources.length = 0;
  settingsOverrides.mathRenderingEnabled = false;
  nativeFileDrag.enabled = false;
  renderDiagram.mockReset();
  threadWorktrees.clear();
  workspaceSearch.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  filesystemMetadata.mockReset().mockResolvedValue(AsyncResult.success({ entries: [null] }));
}

function renderText(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return render(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

function buttonsLabelled(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}

const USER_MESSAGE = { userMessage: true };

it("[control:sync-fix-50492-drag] loads a host image through the page's own route when there is no environment", async () => {
  setup();
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const hostImageUrl = vi.fn((_path: string) => pixel);
  await using screen = await render(
    <HostImageUrlContext value={hostImageUrl}>
      <ChatMarkdown cwd={undefined} text="![Shot](</work/my shot.png>)" />
    </HostImageUrlContext>,
  );
  await expect.element(screen.getByAltText("Shot")).toHaveAttribute("src", pixel);
  await expect.element(screen.getByAltText("Shot")).toHaveProperty("draggable", true);
  expect(new Set(hostImageUrl.mock.calls.map(([path]) => path))).toEqual(
    new Set(["/work/my shot.png"]),
  );
});

it("sizes a raw HTML image by width and height written with px units", async () => {
  setup();
  const largeImage = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
  )}`;
  await using screen = await render(
    <HostImageUrlContext value={() => largeImage}>
      <ChatMarkdown
        cwd={undefined}
        parseRawHtml
        text={
          '### PR Review in progress <img src="/work/spinner.gif" alt="spinner" width="14px" height="7px" />'
        }
      />
    </HostImageUrlContext>,
  );
  const image = screen.getByAltText("spinner");
  await expect.element(image).toHaveAttribute("src", largeImage);
  const element = image.element();
  if (!(element instanceof HTMLImageElement)) throw new Error("Expected a rendered image.");
  await element.decode();
  const { width, height } = element.getBoundingClientRect();
  expect({ width, height }).toEqual({ width: 14, height: 7 });
});

it("reuses the parse of a remounted message that has stable extensions", async () => {
  setup();
  const extensions = { userMessage: true };
  const message = <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={extensions} />;
  {
    await using first = await render(
      <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={extensions} isStreaming />,
    );
    await first.rerender(message);
  }
  await using screen = await render(message);
  await expect.element(screen.getByText("Cached text")).toBeVisible();
  const parses = () => parsedSources.filter((source) => source === "Cached text").length;
  expect(parses()).toBe(1);
  await screen.rerender(
    <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={{ userMessage: true }} />,
  );
  expect(parses()).toBe(2);
});

describe("Markdown fence previews", () => {
  it.each(["markdown", "md"])(
    "switches a %s fence between source and rendered Markdown",
    async (language) => {
      setup();
      const source = "# Release notes\n\nThis is **ready**.";
      const text = [`\`\`\`${language}`, source, "```"].join("\n");
      const message = (isStreaming: boolean) => (
        <ChatMarkdown
          cwd="/tmp/project"
          text={text}
          isStreaming={isStreaming}
          previewMarkdownFences
        />
      );

      await using screen = await render(message(true));
      const showPreview = screen.getByRole("button", { name: "Show rendered markdown" });
      const heading = screen.getByRole("heading", { name: "Release notes" });
      await expect.element(showPreview).not.toBeInTheDocument();

      await screen.rerender(message(false));
      await expect.element(heading).not.toBeInTheDocument();
      await showPreview.click();
      await expect.element(heading).toBeVisible();
      expect(screen.container.querySelector("strong")?.textContent).toBe("ready");

      using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
      await screen.getByRole("button", { name: "Copy code" }).click();
      expect(write).toHaveBeenCalledWith(source);

      await screen.getByRole("button", { name: "Show markdown source" }).click();
      await expect.element(heading).not.toBeInTheDocument();
      await expect.element(showPreview).toBeVisible();
    },
  );
});

describe("ChatMarkdown code block language", () => {
  it("[control:sync-fix-52890] labels a gitignore fence as gitignore while it highlights as ini", async () => {
    setup();
    await getSyntaxHighlighterPromise("ini");
    await using screen = await render(
      <ChatMarkdown cwd="/tmp/project" text={"```gitignore\n# deps\nnode_modules/\n```"} />,
    );

    await expect.element(screen.getByText("gitignore", { exact: true })).toBeVisible();
    expect(screen.container.querySelector("[aria-label='Language: ini']")).toBeNull();
    expect(screen.container.querySelector("[data-language]")?.getAttribute("data-language")).toBe(
      "gitignore",
    );
    await expect
      .poll(
        () =>
          new Set(
            Array.from(
              screen.container.querySelectorAll<HTMLElement>(".chat-markdown-shiki span[style]"),
              (span) => span.style.color,
            ).filter(Boolean),
          ).size,
      )
      .toBeGreaterThan(1);
  });
});

describe("ChatMarkdown favicon privacy", () => {
  it("suppresses private link images while preserving public links across updates", async () => {
    setup();
    const markdown = (url: string) => <ChatMarkdown cwd="/tmp/project" text={`[Link](${url})`} />;
    await using screen = await render(markdown("https://example.com"));
    const { container, rerender } = screen;
    expect([...container.querySelectorAll("img")].map((image) => image.src)).toEqual([
      "https://www.google.com/s2/favicons?domain=example.com&sz=32",
    ]);
    for (const url of ["http://192.168.1.10:8080", "http://localhost:3000", "http://home.arpa"]) {
      await rerender(markdown(url));
      expect(container.querySelectorAll("img")).toHaveLength(0);
    }
    await rerender(markdown("https://example.com"));
    expect(container.querySelectorAll("img")).toHaveLength(1);
    await rerender(markdown("https://github.com/pingdotgg/cocode/pull/1"));
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelector("a svg")).not.toBeNull();
  });
});

describe("ChatMarkdown details", () => {
  it("opens collapsed details by click, and by keyboard without losing focus", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "<details><summary>First</summary>\n\nHidden one\n\n</details>\n\n<details><summary>Second</summary>\n\nHidden two\n\n</details>"
        }
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "First" }));
    await expect.element(screen.getByText("Hidden one")).toBeVisible();
    await userEvent.tab();
    const second = screen.getByRole("button", { name: "Second" });
    await expect.element(second).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Hidden two")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });
});

describe("ChatMarkdown streaming", () => {
  it("runs only a complete single-line shell block after a click", async () => {
    setup();
    const onRunShellCommand = vi.fn();
    const message = (text: string, isStreaming = false) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        onRunShellCommand={onRunShellCommand}
      />
    );
    await using screen = await render(message("```bash\necho hello\n```", true));
    const { container, rerender } = screen;
    const runButtons = () => buttonsLabelled(container, "Run in terminal");
    expect(runButtons()).toHaveLength(0);

    await rerender(message("```bash\necho hello\n```"));
    await act(async () => runButtons()[0]!.click());
    expect(onRunShellCommand).toHaveBeenCalledExactlyOnceWith("echo hello");

    for (const text of [
      "~~~bash\necho tilde\n~~~",
      "> ```bash\n> echo quote\n> ```",
      "````bash\necho four\n````",
      "- Command\n\n  ```bash\n  echo list\n  ```",
      "```bash\r\necho crlf\r\n```\r",
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(1);
    }

    for (const text of [
      "```bash\necho one\necho two\n```",
      "```typescript\necho hello\n```",
      "```bash\n\n```",
      "```bash\necho hello\n\n```",
      "```bash\necho hello\\\n```",
      "```bash\necho safe \u202e#\n```",
      "```bash\necho incomplete",
      "~~~bash\necho incomplete",
      "````bash\necho incomplete\n```",
      '<pre><code class="language-bash">echo html</code></pre>',
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(0);
    }
  });

  it("edits the current task text and marker after reusing a renderer", async () => {
    setup();
    let editedText: string | undefined;
    let rerender: (next: ReactElement) => Promise<void> = async () => {};
    const message = (text: string): ReactElement => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        onTaskListChange={({ markerOffset, checked }) => {
          editedText = setMarkdownTaskChecked(text, markerOffset, checked);
          void rerender(message(editedText));
        }}
      />
    );
    await using rendered = await render(message("- [ ] First\n- [ ] Second"));
    rerender = rendered.rerender;
    const { container } = rendered;
    const checkboxes = () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const original = checkboxes()[1]!;
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);

    await act(async () => original.click());
    expect(editedText).toBe("- [ ] A longer first task\n- [x] Second");
    await vi.waitFor(() => expect(checkboxes()[1]!.checked).toBe(true));
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);
    expect(checkboxes()[1]!.checked).toBe(false);
  });
});

describe("ChatMarkdown workspace file opens", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("workspace"),
    threadId: ThreadId.make("thread"),
  };

  it("[control:sync-fix-53085-label] keeps code and image labels inside one file link", async () => {
    setup();
    await using screen = await renderText(
      "[Get `src/index.ts` and ![the manifest](./manifest.json)](/repo/cases.zip)",
      { cwd: "/repo", threadRef },
    );
    expect(
      [...screen.container.querySelectorAll("a")].map((a) => [
        a.textContent,
        a.getAttribute("href"),
      ]),
    ).toEqual([["Get src/index.ts and the manifest", "/repo/cases.zip"]]);
  });
  it("[control:sync-fix-53085] opens a named file in its original checkout", async () => {
    setup();
    const scratchThread = { ...threadRef, threadId: ThreadId.make("scratch-thread") };
    threadWorktrees.set(scratchThread.threadId, "/scratch/thread");
    filesystemMetadata.mockResolvedValue(AsyncResult.success({ entries: [{ kind: "file" }] }));
    using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
    await using screen = await renderText("[State](packages/state/filesystem.ts)", {
      cwd: "/repo-a",
      threadRef: scratchThread,
    });
    expect([...screen.container.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "State",
    ]);
    await act(async () => requirePresent(screen.container.querySelector("a")).click());

    await vi.waitFor(() =>
      expect(openFile).toHaveBeenCalledExactlyOnceWith(
        scratchThread,
        "/repo-a/packages/state/filesystem.ts",
        undefined,
      ),
    );
  });
});

describe("ChatMarkdown inline code selection", () => {
  it("selects the whole line on triple-click beside a favicon link or a file chip", async () => {
    setup();
    await using screen = await renderText(
      "Before [docs](https://example.com/docs) after words\n\nBefore [App.tsx](/tmp/project/src/App.tsx) after words",
    );
    const tripleClickWord = async (paragraph: HTMLElement, word: string) => {
      const text = [...paragraph.childNodes].find((node) => node.textContent?.includes(word))!;
      const range = document.createRange();
      range.setStart(text, text.textContent!.indexOf(word));
      range.setEnd(text, text.textContent!.indexOf(word) + word.length);
      const wordBox = range.getBoundingClientRect();
      const paragraphBox = paragraph.getBoundingClientRect();
      window.getSelection()?.removeAllRanges();
      await userEvent.tripleClick(paragraph, {
        position: {
          x: wordBox.left - paragraphBox.left + wordBox.width / 2,
          y: wordBox.top - paragraphBox.top + wordBox.height / 2,
        },
      });
      return window.getSelection()?.toString().trim();
    };

    const paragraphs = screen.container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    const selections = [];
    const lines = [];
    for (const paragraph of paragraphs) {
      lines.push(paragraph.textContent?.trim(), paragraph.textContent?.trim());
      selections.push(
        await tripleClickWord(paragraph, "Before"),
        await tripleClickWord(paragraph, "after"),
      );
    }
    expect(selections).toEqual(lines);
  });

  it("selects the whole line on triple-click beside a desktop-draggable inline-code file chip", async () => {
    setup();
    // Desktop on macOS and Windows makes local file chips draggable for native file drags.
    nativeFileDrag.enabled = true;
    filesystemMetadata.mockResolvedValue(AsyncResult.success({ entries: [{ kind: "file" }] }));
    await using screen = await renderText(
      "The template (`config/app.yaml.example`) and two docs still say 5 fps.",
      {
        threadRef: {
          environmentId: EnvironmentId.make("workspace"),
          threadId: ThreadId.make("thread"),
        },
      },
    );
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("a.chat-markdown-file-link")?.getAttribute("draggable"),
      ).toBe("true"),
    );
    const paragraph = screen.container.querySelector("p")!;
    const text = [...paragraph.childNodes].find((node) =>
      node.textContent?.includes("and two docs"),
    )!;
    const range = document.createRange();
    range.setStart(text, text.textContent!.indexOf("and"));
    range.setEnd(text, text.textContent!.indexOf("and") + 3);
    const wordBox = range.getBoundingClientRect();
    const paragraphBox = paragraph.getBoundingClientRect();
    await userEvent.tripleClick(paragraph, {
      position: {
        x: wordBox.left - paragraphBox.left + wordBox.width / 2,
        y: wordBox.top - paragraphBox.top + wordBox.height / 2,
      },
    });
    expect(window.getSelection()?.toString().trim()).toBe(paragraph.textContent?.trim());
  });
});

describe("ChatMarkdown copy", () => {
  it.each([
    { text: "   Plan\nnext" },
    { text: "Plan\n            Deep\n                        Deeper" },
    { text: "Plan\n\tTabbed\n \t Mixed" },
    { text: "- item\n    more\n      deeper\n- next" },
    { text: "Plan\n   Step one\n        Detail a", from: "Step one" },
  ])(
    "copies and selects user lines the same whether their typed indentation shows: $text",
    async (copy) => {
      setup();
      const copied = async (extensions: MarkdownExtensions) => {
        await using screen = await renderText(copy.text, {
          className: "user-message-markdown",
          lineBreaks: true,
          parseRawHtml: false,
          extensions,
        });
        const range = document.createRange();
        range.selectNodeContents(screen.container);
        if (copy.from) {
          const walker = document.createTreeWalker(screen.container, NodeFilter.SHOW_TEXT);
          let line = walker.nextNode();
          while (line && !requirePresent(line.textContent).includes(copy.from))
            line = walker.nextNode();
          // Start mid-line, three characters into the line's text.
          range.setStart(
            requirePresent(line),
            requirePresent(requirePresent(line).textContent).indexOf(copy.from) + 3,
          );
        }
        const selection = requirePresent(window.getSelection());
        selection.removeAllRanges();
        selection.addRange(range);
        // A drag or anything else that reads the selection gets its text, not the copy payload.
        return { payload: chatMarkdownClipboardPayload(selection), selected: selection.toString() };
      };
      const shown = await copied({ userMessage: true, leadingWhitespace: true });
      // The user pipeline as it was before typed indentation was shown.
      expect(shown).toEqual(await copied({ userMessage: true }));
    },
  );

  it("copies part of inline code without prose escapes", async () => {
    setup();
    await using screen = await renderText("Read `items[0]*_x` and a*b*c.");
    const code = requirePresent(
      requirePresent(screen.container.querySelector("p code")).firstChild,
    );
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(code, "items[0]*_".length);
    const selection = requirePresent(window.getSelection());
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("items[0]*_");
  });

  it.each([
    {
      source: "10. First\n11. Second\n12. Third\n\nAfter.",
      from: "Second",
      text: "11. Second\n12. Third\n\nAfter.",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D\n\nAfter.",
      from: "D",
      userMessage: true,
      text: "8. D\n\nAfter.",
    },
    {
      source: "1. Outer\n2. Next\n   1. Inner\n   2. Deeper\n\nAfter.",
      from: "Deeper",
      text: "2. 2. Deeper\n\nAfter.",
    },
    {
      source: "1. Install\n2. Configure\n3. Deploy",
      from: "Configure",
      to: "Deploy",
      text: "2. Configure\n3. Deploy",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D",
      from: "B",
      to: "C",
      userMessage: true,
      text: "2. B\n7. C",
    },
    {
      source: "- Install\n- Configure\n- Deploy",
      from: "Configure",
      to: "Deploy",
      text: "- Configure\n- Deploy",
    },
  ])(
    "copies $text with the markers its list shows",
    async ({ source, from, to, userMessage, text }) => {
      setup();
      await using screen = await renderText(
        source,
        userMessage ? { extensions: USER_MESSAGE } : {},
      );
      const itemText = (shown: string) =>
        requirePresent(
          [...screen.container.querySelectorAll("li")]
            .flatMap((item) => [...item.childNodes])
            .find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === shown),
        );
      const end = to
        ? itemText(to)
        : requirePresent(
            requirePresent([...screen.container.querySelectorAll("p")].at(-1)).firstChild,
          );
      const range = document.createRange();
      range.setStart(itemText(from), 0);
      range.setEnd(end, requirePresent(end.textContent).length);
      const selection = requirePresent(window.getSelection());
      selection.removeAllRanges();
      selection.addRange(range);
      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      // Rich paste reads back as the same list.
      expect(
        serializeRenderedMarkdownFragment(
          new DOMParser().parseFromString(requirePresent(payload).html, "text/html").body,
        ),
      ).toBe(text);
    },
  );

  it("[control:sync-fix-52502] copies an image's literal character references as text", async () => {
    setup();
    await using screen = await renderText(
      'See ![Q&amp;amp;A](missing.png "Use &amp;copy; here") now.',
    );
    const paragraph = requirePresent(screen.container.querySelector("p"));
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = requirePresent(window.getSelection());
    selection.removeAllRanges();
    selection.addRange(range);
    const text = chatMarkdownClipboardPayload(selection)?.text;
    expect(text).toBe('See ![Q\\&amp;A](missing.png "Use \\&copy; here") now.');
    await using pasted = await renderText(requirePresent(text));
    expect(pasted.container.querySelector("p")?.textContent).toBe(paragraph.textContent);
  });

  function copyParagraph(container: HTMLElement) {
    const paragraph = requirePresent(container.querySelector("p"));
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = requirePresent(window.getSelection());
    selection.removeAllRanges();
    selection.addRange(range);
    return requirePresent(chatMarkdownClipboardPayload(selection)?.text);
  }

  async function checkImageCopy(source: string, copy: string = source) {
    await using screen = await renderText(source);
    const copied = copyParagraph(screen.container);
    expect(copied).toBe(copy);
    await using pasted = await renderText(copied);
    expect(pasted.container.querySelector("p")?.textContent).toBe(
      requirePresent(screen.container.querySelector("p")).textContent,
    );
    expect(copyParagraph(pasted.container)).toBe(copy);
  }

  it("[control:sync-fix-52639] keeps literal emphasis and code in copied image text", async () => {
    setup();
    for (const source of [
      "See ![a\\*b\\*c](missing.png) now.",
      "See ![the \\`config\\` file](missing.png) now.",
      "See ![x \\~\\~old\\~\\~ y](missing.png) now.",
      "See ![\\_draft\\_ shot](missing.png) now.",
    ])
      await checkImageCopy(source);
  });

  it("[control:sync-fix-52666] keeps image paths after copying references and backslashes", async () => {
    setup();
    const PIXEL =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

    const imageSourceCases: ReadonlyArray<{
      readonly markdown: string;
      readonly copy: string;
      readonly pastedCopy?: string;
      readonly target: string;
      readonly theme?: "dark";
    }> = [
      {
        markdown: "See ![Shot](Q&amp;amp;A.png) now.",
        copy: "![Shot](Q&amp;amp;A.png)",
        target: "/tmp/project/Q&amp;A.png",
      },
      {
        markdown: "See ![Shot](chart.png?a=1&b=2) now.",
        copy: "![Shot](chart.png?a=1&b=2)",
        target: "/tmp/project/chart.png",
      },
      {
        markdown: String.raw`See ![Shot](<C:\My (Shots)\a.png>) now.`,
        copy: String.raw`![Shot](<C:\My%20(Shots)\a.png>)`,
        target: "C:/My (Shots)/a.png",
      },
      {
        theme: "dark",
        markdown: String.raw`See <picture><source media="(prefers-color-scheme: dark)" srcset="dir\.cocode\shot.png"><img src="fallback.png" alt="Shot"></picture> now.`,
        copy: String.raw`![Shot](dir\\.cocode\\shot.png)`,
        pastedCopy: "![Shot](dir%5C.cocode%5Cshot.png)",
        target: String.raw`/tmp/project/dir\.cocode\shot.png`,
      },
    ];

    for (const { markdown, copy, pastedCopy = copy, target, theme } of imageSourceCases) {
      appearance.value = theme ?? "light";
      const paths = new Set<string>();
      const renderImage = (text: string) =>
        render(
          <HostImageUrlContext
            value={(path) => {
              paths.add(path);
              return PIXEL;
            }}
          >
            <ChatMarkdown cwd="/tmp/project" text={text} />
          </HostImageUrlContext>,
        );
      await using screen = await renderImage(markdown);
      const copied = copyParagraph(screen.container);
      expect(copied).toBe(`See ${copy} now.`);
      expect([...paths]).toEqual([target]);
      paths.clear();
      await using pasted = await renderImage(copied);
      expect(copyParagraph(pasted.container)).toBe(`See ${pastedCopy} now.`);
      expect([...paths]).toEqual([target]);
    }
  });

  it("[control:sync-fix-52721] keeps literal angle brackets and line breaks in image descriptions", async () => {
    setup();
    await checkImageCopy(
      "See ![\\<https://example.com\\> and \\<dev@example.com\\>](missing.png) now.",
      "See ![\\<https://example.com> and \\<dev@example.com>](missing.png) now.",
    );
    await checkImageCopy(
      'See <img src="missing.png" alt="&amp;#10; one&#10;&#10;# two"> now.',
      "See ![\\&#10; one&#10;&#10;# two](missing.png) now.",
    );
    await checkImageCopy(
      'See <img src="missing.png" alt="Shot" title="one&#13;&#10;&#13;&#10;two"> now.',
      'See ![Shot](missing.png "one&#13;&#10;&#13;&#10;two") now.',
    );
  });

  it("[control:sync-fix-53258] keeps an empty image source separate from its title", async () => {
    setup();
    await checkImageCopy('See ![Shot](<> "my caption") now.');
  });

  it("[control:sync-fix-53346] keeps literal dollar signs in image descriptions with math enabled", async () => {
    setup();
    settingsOverrides.mathRenderingEnabled = true;
    await checkImageCopy("See ![costs \\$a\\$ or \\$b\\$](missing.png) now.");
  });

  it("[control:sync-fix-53230] preserves a Windows path in copied image text", async () => {
    setup();
    await using screen = await renderText(
      String.raw`See ![C:\Users\alice\shot_1.png](missing.png) now.`,
    );
    const paragraph = requirePresent(screen.container.querySelector("p"));
    const copied = serializeRenderedMarkdownFragment(paragraph);
    await using pasted = await renderText(copied);
    expect(pasted.container.querySelector("p")?.textContent).toBe(paragraph.textContent);
    expect(copied).toContain(String.raw`C\:`);
  });
  it("[control:sync-fix-52755] round-trips footnote references and rich definitions", async () => {
    setup();
    const source = [
      "# Title[^a]",
      "",
      "1. [More](https://example.com/)[^a]",
      "",
      "| Item |",
      "| --- |",
      "| Cell[^my-note] |",
      "",
      "[^a]: First paragraph.",
      "",
      "    Second paragraph.",
      "",
      "    - List item.",
      "",
      "    > Quote.",
      "",
      "    ```text",
      "    sample()",
      "    ```",
      "",
      "[^my-note]: Other note.",
    ].join("\n");
    await using screen = await renderText(source);
    const footnotes = requirePresent(screen.container.querySelector("section[data-footnotes]"));
    await vi.waitFor(() =>
      expect(footnotes.querySelector("pre:not([aria-hidden])")?.textContent).toContain("sample()"),
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = requirePresent(window.getSelection());
    selection.removeAllRanges();
    selection.addRange(range);
    const copied = chatMarkdownClipboardPayload(selection)?.text;
    expect(copied).toBe(source.replaceAll("[^a]", "[^1]").replaceAll("[^my-note]", "[^2]"));
    await using pasted = await renderText(requirePresent(copied));
    await vi.waitFor(() =>
      expect(
        pasted.container.querySelector("section pre:not([aria-hidden])")?.textContent,
      ).toContain("sample()"),
    );
    expect(pasted.container.querySelector("section[data-footnotes]")?.textContent).toBe(
      footnotes.textContent,
    );
  });

  it("copies matching footnote labels from separate rendered file chunks", async () => {
    setup();
    const markdown = splitMarkdown(
      `Claim[^1].\n\n<!-- ${"x".repeat(4096)} -->\n\nAgain[^note].\n\n[^1]: First.\n[^note]: Second.`,
    );
    expect(markdown.chunks.length).toBeGreaterThan(1);
    await using screen = await render(
      <div className="flex h-[600px] flex-col">
        <ChunkedMarkdown
          {...markdown}
          cwd="/tmp/project"
          relativePath="notes.md"
          threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
          workspaceMutationId={null}
        />
      </div>,
    );
    const root = screen.container;
    const ref = 'a[data-footnote-ref][href="#user-content-fn-2"]';
    await vi.waitFor(() => expect(root.querySelector(ref)?.textContent).toBe("2"));
    const anchor = requirePresent(root.querySelector(ref));
    const note = requirePresent(
      root.querySelector('section[data-footnotes] li[id="user-content-user-content-fn-2"]'),
    );
    expect(
      serializeRenderedMarkdownFragment(requirePresent(anchor.closest("p")?.parentElement)),
    ).toBe("Again[^2].");

    const range = document.createRange();
    const selection = requirePresent(window.getSelection());
    range.selectNodeContents(requirePresent(anchor.firstChild));
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboardData = new DataTransfer();
    anchor.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));
    expect(clipboardData.getData("text/plain")).toBe("[^2]");

    range.selectNode(note);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("[^2]: Second.");
  });

  it.each([
    ["<ul><li>Parent<ul><li>Child</li></ul></li></ul>", "- Parent\n  - Child"],
    ["<ul><li>Intro<p>Details</p></li></ul>", "- Intro\n\n  Details"],
    ["<ul><li>Note<blockquote>Quoted</blockquote></li></ul>", "- Note\n  > Quoted"],
    ["<ul><li>Intro<h3>Title</h3></li></ul>", "- Intro\n  ### Title"],
  ])(
    "[control:sync-fix-54109] copies compact raw HTML %s with each block on its own line",
    async (source, copy) => {
      setup();
      await using screen = await renderText(source);
      expect(screen.container.querySelector("li li, li p, li blockquote, li h3")).not.toBeNull();
      const range = document.createRange();
      range.selectNodeContents(screen.container);
      const selection = requirePresent(window.getSelection());
      selection.removeAllRanges();
      selection.addRange(range);
      expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
    },
  );

  it.each([
    ["<blockquote>Lead<ul><li>Item</li></ul></blockquote>", "> Lead\n>\n> - Item"],
    ["<blockquote>Lead<p>Details</p></blockquote>", "> Lead\n>\n> Details"],
    ["<blockquote>Lead<h3>Title</h3></blockquote>", "> Lead\n>\n> ### Title"],
  ])(
    "[control:sync-fix-54147] copies compact raw HTML quote %s with each block on its own line",
    async (source, copy) => {
      setup();
      await using screen = await renderText(source);
      expect(
        screen.container.querySelector("blockquote ul, blockquote p, blockquote h3"),
      ).not.toBeNull();
      const range = document.createRange();
      range.selectNodeContents(screen.container);
      const selection = requirePresent(window.getSelection());
      selection.removeAllRanges();
      selection.addRange(range);
      expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
    },
  );

  it.each([
    {
      label: "the full table",
      from: "Name",
      to: "20",
      text: "| Name | Role | Score |\n| :--- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
      cells: 9,
    },
    {
      label: "cells in one row",
      from: "Alice",
      to: "Engineer",
      text: "| Alice | Engineer |\n| :--- | :---: |",
      cells: 2,
    },
    {
      label: "a row whose selection stops at the start of the next row",
      from: "Name",
      to: "Alice",
      skipTo: true,
      text: "| Name | Role | Score |\n| :--- | :---: | ---: |",
      cells: 3,
    },
    {
      label: "one cell whose selection stops at the start of the next cell, as plain text",
      from: "Alice",
      to: "Engineer",
      skipTo: true,
      text: "Alice",
      cells: 0,
    },
    {
      label: "an empty cell the selection ends in",
      source: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
      from: "Item",
      to: "",
      text: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
      cells: 4,
    },
    {
      label: "cells from a middle column into the next row",
      from: "Engineer",
      to: "20",
      text: "|  | Engineer | 10 |\n| :--- | :---: | ---: |\n| Bob | Designer | 20 |",
      cells: 6,
    },
    {
      label: "cells from a middle column into the paragraph after the table",
      source:
        "| Key | Pair | Note |\n| --- | --- | --- |\n| A1 | B1 | C1 |\n| A2 | B2 | C2 |\n\nAfter",
      from: "B1",
      to: "After",
      text: "|  | B1 | C1 |\n| --- | --- | --- |\n| A2 | B2 | C2 |\n\nAfter",
      cells: 6,
    },
    {
      label: "cells from a nested table's second cell into the next outer row",
      source:
        "<table><tr><td><table><tr><td>I1</td><td>I2</td></tr></table></td><td>O1</td></tr><tr><td>O2</td><td>O3</td></tr></table>",
      from: "I2",
      to: "O3",
      text: "| \\| I2 \\| \\| --- \\| | O1 |\n| --- | --- |\n| O2 | O3 |",
      cells: 5,
    },
  ])(
    "copies $label from a rendered table",
    async ({
      source = "| Name | Role | Score |\n| :--- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
      from,
      to,
      skipTo,
      text,
      cells,
    }) => {
      setup();
      await using screen = await renderText(source);
      const cellNode = (shown: string) => {
        const cell = [...screen.container.querySelectorAll("th, td, p")].find(
          (cell) => cell.textContent === shown,
        )!;
        return cell.firstChild ?? cell;
      };
      const end = cellNode(to);
      const range = document.createRange();
      range.setStart(cellNode(from), 0);
      range.setEnd(end, skipTo ? 0 : end.textContent!.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      const pasted = new DOMParser().parseFromString(payload!.html, "text/html");
      expect(serializeRenderedMarkdownFragment(pasted.body)).toBe(text);
      expect(pasted.querySelectorAll("table th, table td")).toHaveLength(cells);
    },
  );
});

describe("ChatMarkdown editor deep links", () => {
  const hrefs = (container: HTMLElement) =>
    [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));

  it("keeps local editor file links", async () => {
    setup();
    await using screen = await renderText(
      "[file.md line 3](cursor://file/Users/me/repo/file.md:3) and [same](vscode://file/Users/me/repo/file.md:3:7)",
    );
    expect(hrefs(screen.container)).toEqual([
      "cursor://file/Users/me/repo/file.md:3",
      "vscode://file/Users/me/repo/file.md:3:7",
    ]);
  });

  it("still drops other editor links and unknown schemes", async () => {
    setup();
    await using screen = await renderText(
      "[prompt](cursor://anysphere.cursor-deeplink/prompt?text=hi) [user](cursor://me@file/Users/me/file.md) [unknown](foo://file/Users/me/file.md)",
    );
    expect(screen.container.innerHTML).not.toContain("://");
    expect(hrefs(screen.container).filter(Boolean)).toEqual([]);
  });
});

describe("ChatMarkdown Windows file links", () => {
  const environmentId = EnvironmentId.make("env-windows");
  const renderWindows = (text: string, parseRawHtml: boolean) =>
    renderText(text, {
      cwd: "C:/Users/shawn/project",
      environmentId,
      lineBreaks: !parseRawHtml,
      parseRawHtml,
    });
  const fileHrefs = (container: HTMLElement) =>
    [...container.querySelectorAll(".chat-markdown-file-link")].map((chip) =>
      chip.getAttribute("href"),
    );

  it("still rejects unsafe schemes", async () => {
    setup();
    for (const parseRawHtml of [true, false]) {
      await using screen = await renderWindows(
        "[unsafe](javascript:alert(1)) and [unknown](d:alert(1))",
        parseRawHtml,
      );
      const { container } = screen;
      expect(container.innerHTML).not.toContain("javascript:");
      expect(container.innerHTML).not.toContain("d:alert");
      expect(fileHrefs(container)).toEqual([]);
    }
  });
});

describe("ChatMarkdown copy of line breaks", () => {
  it.each([
    { text: "first line\nsecond line", user: true },
    { text: "first line  \nsecond line", user: false },
    { text: "first line\\\nsecond line", user: false },
  ])("copies each line break once: $text", async ({ text, user }) => {
    setup();
    await using screen = await renderText(
      text,
      user
        ? {
            className: "user-message-markdown",
            lineBreaks: true,
            parseRawHtml: false,
            extensions: { userMessage: true, leadingWhitespace: true },
          }
        : undefined,
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("first line\nsecond line");
  });
});

describe("ChatMarkdown copy of file link labels", () => {
  it.each([
    "file:///C:/work/[id]/page.tsx",
    String.raw`file:///C:\work\app\page.tsx`,
    "file:///home/me/[id]/page.tsx",
  ])("[control:sync-fix-50660] copies the label as shown: %s", async (url) => {
    setup();
    await using screen = await renderText(`See <${url}> here`, {
      className: "user-message-markdown",
      lineBreaks: true,
      parseRawHtml: false,
      extensions: { userMessage: true, leadingWhitespace: true },
    });
    const copy = screen.container
      .querySelector("[data-markdown-copy]")
      ?.getAttribute("data-markdown-copy");
    const link = markdownTree(copy ?? "", { singleTilde: false }).children[0];
    const label = (node: Nodes): string =>
      "value" in node
        ? node.value
        : node.type === "element" || node.type === "root"
          ? node.children.map(label).join("")
          : "";
    expect(label(requirePresent(link))).toBe(url);
  });

  it("[control:sync-fix-52908] copies a destination with an unmatched parenthesis that parses back to the file", async () => {
    setup();
    const url = "file:///home/me/a(b/page.tsx";
    await using screen = await renderText(`See <${url}> here`, {
      className: "user-message-markdown",
      lineBreaks: true,
      parseRawHtml: false,
      extensions: { userMessage: true, leadingWhitespace: true },
    });
    const copy = screen.container
      .querySelector("[data-markdown-copy]")
      ?.getAttribute("data-markdown-copy");
    const hrefs = (node: Nodes): unknown[] =>
      node.type === "element" && node.tagName === "a"
        ? [node.properties.href]
        : "children" in node
          ? node.children.flatMap(hrefs)
          : [];
    expect(hrefs(markdownTree(copy ?? "", { singleTilde: false }))).toEqual([
      "/home/me/a(b/page.tsx",
    ]);
  });
});

it("[control:sync-fix-53431-web] treats a thread link on the app's own origin as a thread", async () => {
  setup();
  const origin = window.location.origin;
  const otherPort = new URL(origin);
  otherPort.port = String(Number(otherPort.port || 80) + 1);
  await using screen = await render(
    <ChatMarkdown
      cwd={undefined}
      text={[
        "- [Hosted](https://code.comonad.co.uk/threads/env-1/thread-1)",
        `- [Short](${origin}/env-1/thread-1)`,
        `- [Canonical](${origin}/threads/env-1/thread-1)`,
        `- [Elsewhere](${otherPort.origin}/threads/env-1/thread-1)`,
      ].join("\n")}
    />,
  );
  await expect.element(screen.getByText("Elsewhere")).toBeVisible();
  const webLinks = [...screen.container.querySelectorAll("a[target=_blank]")].map(
    (anchor) => anchor.textContent,
  );
  expect(webLinks).toEqual(["Elsewhere"]);
});

it("[control:sync-fix-54101] keeps a relative workflow run link in the app", async () => {
  setup();
  await using screen = await render(
    <ChatMarkdown cwd={undefined} text="[Open workflow run](/workflows?env=env-1&run=run%253A1)" />,
  );
  await expect.element(screen.getByText("Open workflow run")).toBeVisible();
  expect(screen.container.querySelectorAll("a[target=_blank]")).toHaveLength(0);
  await userEvent.click(screen.getByRole("link", { name: "Open workflow run" }));
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe("/workflows");
    expect(screen.router?.state.location.search).toMatchObject({ env: "env-1", run: "run%3A1" });
  });
});

it("[control:sync-fix-52235] counts a suspended diagram source once during thread find", async () => {
  setup();
  const pending = Promise.withResolvers<string>();
  renderDiagram.mockReturnValue(pending.promise);
  await using screen = await render(
    <div data-timeline-row-id="diagram">
      <div data-thread-find-text>
        <MarkdownFindContext value>
          <ChatMarkdown cwd={undefined} text={"```mermaid\ngraph LR\nneedle-->Done\n```"} />
        </MarkdownFindContext>
      </div>
    </div>,
  );
  await vi.waitFor(() => expect(renderDiagram).toHaveBeenCalled());
  const occurrences = () =>
    collectThreadFindRanges(screen.container, "needle").map((match) => match.occurrence);
  const loading = occurrences();
  await act(() => pending.resolve("Ready"));
  await expect.element(screen.getByRole("img", { name: "Ready" })).toBeInTheDocument();
  expect([loading, occurrences()]).toEqual([[0], [0]]);
});
