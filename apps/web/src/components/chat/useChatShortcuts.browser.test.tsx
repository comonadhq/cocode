import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type KeybindingCommand,
  type ResolvedKeybindingsConfig,
} from "@cocode/contracts";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@cocode/shared/keybindings";
import { isElementOfAnyWindow, OwnerWindowContext } from "~/lib/ownerWindow";
import { isEditableFocused } from "~/lib/editableFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { isPreviewFocused } from "~/lib/previewFocus";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { act, render } from "../../../test/render";
import type { ChatComposerHandle } from "./ChatComposer";
import { ComposerStashMenu } from "./ComposerStashMenu";
import { useAssistantCitationTarget } from "./useAssistantCitationTarget";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";
import { useChatShortcuts } from "./useChatShortcuts";

const shortcutContext = {
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
  modelPickerOpen: false,
};

const stopBindings = DEFAULT_RESOLVED_KEYBINDINGS.filter(
  ({ command }) => command === "thread.stop",
);

const focusOnMount = (element: HTMLElement | null) => element?.focus();

const ctrl = (key: string, command: KeybindingCommand, shiftKey = false) => ({
  command,
  shortcut: { key, metaKey: false, ctrlKey: true, shiftKey, altKey: false, modKey: false },
});

// Stands in for the right panel's launcher, which needs the whole app around it. Like the
// real one it takes focus, advertises its letters in `data-surface-launcher-keys`, and
// claims one from its own window capture listener unless the key was already handled.
function Launcher(props: { keys: string; received: string[] }) {
  useEffect(() => {
    const claim = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const key = surfaceShortcutKey(event);
      if (key === null || !props.keys.toLowerCase().includes(key)) return;
      event.preventDefault();
      props.received.push(event.key);
    };
    window.addEventListener("keydown", claim, true);
    return () => window.removeEventListener("keydown", claim, true);
  }, [props.keys, props.received]);
  return (
    <div
      ref={focusOnMount}
      tabIndex={0}
      aria-label="Open a surface"
      data-surface-launcher-keys={props.keys}
    />
  );
}

// The chat's shortcut listener registers when the chat mounts, so a launcher that opens
// later registers after it. Tests mount the chat first and add the launcher by rerendering.
function Chat(props: {
  disabled?: boolean;
  modelPickerOpen?: boolean;
  findCloses?: string[];
  composerKeys: string[];
  launcher?: { keys: string; received: string[] };
  copied?: string[];
  finds?: string[];
  stops?: string[];
  keybindings?: ResolvedKeybindingsConfig;
  onContextRead?: () => void;
  scriptKeybindings?: ResolvedKeybindingsConfig;
  scriptsRan?: string[];
}) {
  useChatShortcuts({
    enabled: !props.disabled,
    keybindings: props.keybindings ?? [
      ...stopBindings,
      ctrl("f", "chat.find"),
      ctrl("x", "thread.stop", true),
      ctrl("c", "thread.copyReference", true),
    ],
    scriptKeybindings: props.scriptKeybindings ?? [],
    getShortcutContext: (target) => {
      props.onContextRead?.();
      const element = isElementOfAnyWindow(target) ? target : null;
      const composer = element?.tagName === "TEXTAREA";
      return {
        ...shortcutContext,
        modelPickerOpen: props.modelPickerOpen ?? false,
        terminalFocus: isTerminalFocused(element?.ownerDocument),
        previewFocus: isPreviewFocused(element?.ownerDocument),
        editableFocus: isEditableFocused(target),
        composerFocus: composer,
        composerEmpty: composer && "value" in element && !element.value,
      };
    },
    threadFindActive: props.findCloses !== undefined,
    // Type-to-focus only calls insertTextAtEnd, so the stand-in composer implements just that.
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          props.composerKeys.push(key);
          return true;
        },
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => void props.findCloses?.push("main"),
    commands: {
      "thread.stop": () => void props.stops?.push("stop"),
      "chat.find": () => void props.finds?.push("main"),
      "thread.copyReference": () => void props.copied?.push("main"),
    },
    fallback: (command) =>
      props.scriptsRan && command.startsWith("script.")
        ? () => void props.scriptsRan?.push(command)
        : undefined,
  });
  return props.launcher ? <Launcher {...props.launcher} /> : null;
}

// router: false because the chat shortcuts and the launcher stand-in never navigate.
const options = { router: false } as const;

it.each([
  ["toolbar", "[control:sync-fix-53864]"],
  ["composer", "[control:sync-fix-53962]"],
])("%s focus lets the shortcut cite the selected reply exactly once %s", async (focus) => {
  const onCite = vi.fn(() => true);
  function Conversation() {
    const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
    return (
      <>
        <Chat composerKeys={[]} keybindings={[ctrl("y", "chat.citeSelection")]} />
        <textarea aria-label="Composer" />
        <div ref={setViewport} data-assistant-citation-viewport>
          <span data-assistant-citation-source="reply">Selected reply</span>
        </div>
        <AssistantSelectionToolbar
          viewport={viewport}
          threadRef={{
            environmentId: EnvironmentId.make("local"),
            threadId: ThreadId.make("thread"),
          }}
          onCite={onCite}
        />
      </>
    );
  }
  await using screen = await render(<Conversation />, options);
  const composer = screen.getByRole("textbox", { name: "Composer" });
  await act(() => composer.element().focus());
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(screen.getByText("Selected reply").element());
  selection?.removeAllRanges();
  selection?.addRange(range);
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  await expect.element(cite).toBeVisible();
  if (focus === "toolbar") await act(() => cite.element().focus());
  const target = focus === "toolbar" ? cite : composer;
  await expect.element(target).toHaveFocus();
  const shortcut = (options?: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      key: "y",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      view: window,
      ...options,
    });
    target.element().dispatchEvent(event);
    return event.defaultPrevented;
  };
  await act(() => {
    expect(shortcut({ isComposing: true })).toBe(false);
    expect(shortcut({ keyCode: 229 })).toBe(false);
    if (focus === "composer") {
      selection?.removeAllRanges();
      expect(shortcut()).toBe(false);
      selection?.addRange(range);
    }
    expect(onCite).not.toHaveBeenCalled();
    expect(shortcut()).toBe(true);
  });
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ messageId: "reply", text: "Selected reply" }),
    expect.objectContaining({ source: screen.getByText("Selected reply").element() }),
  );
  expect(selection?.isCollapsed).toBe(true);
});

it("leaves the launcher's letters to the launcher, in either case", async () => {
  const composerKeys: string[] = [];
  const received: string[] = [];
  await using screen = await render(<Chat composerKeys={composerKeys} />, options);
  await screen.rerender(<Chat composerKeys={composerKeys} launcher={{ keys: "BT", received }} />);

  await userEvent.keyboard("tT");

  expect(received).toEqual(["t", "T"]);
  expect(composerKeys).toEqual([]);
});

it("still types other letters into the composer while the launcher is open", async () => {
  const composerKeys: string[] = [];
  const received: string[] = [];
  await using screen = await render(<Chat composerKeys={composerKeys} />, options);
  await screen.rerender(<Chat composerKeys={composerKeys} launcher={{ keys: "BT", received }} />);

  await userEvent.keyboard("a");

  expect(composerKeys).toEqual(["a"]);
  expect(received).toEqual([]);
});

it("[control:sync-perf-50077] skips chat context for typing in an editor and keeps custom Find keys", async () => {
  const read = vi.fn();
  const finds: string[] = [];
  const composerKeys: string[] = [];
  const rules = compileResolvedKeybindingsConfig([
    { key: "t", command: "usage.tokens", when: "usagePageOpen" },
    { key: "ctrl+g", command: "chat.find", when: "composerFocus" },
  ]);
  await using screen = await render(
    <>
      <Chat composerKeys={composerKeys} keybindings={rules} finds={finds} onContextRead={read} />
      <textarea aria-label="Composer" />
    </>,
    options,
  );
  const editor = screen.getByLabelText("Composer");
  await editor.click();
  await userEvent.keyboard("test");
  editor
    .element()
    .dispatchEvent(new KeyboardEvent("keydown", { key: "あ", bubbles: true, isComposing: true }));
  await expect.element(editor).toHaveValue("test");
  expect(composerKeys).toEqual([]);
  expect(finds).toEqual([]);
  const typingReads = read.mock.calls.length;
  await userEvent.keyboard("{Control>}g{/Control}");
  expect(finds).toEqual(["main"]);
  expect({ typingReads, total: read.mock.calls.length }).toEqual({ typingReads: 0, total: 1 });
});

it("[control:sync-perf-52080] skips unrelated context with project scripts and keeps app shortcuts first", async () => {
  const read = vi.fn();
  const scriptsRan: string[] = [];
  const finds: string[] = [];
  const primary = compileResolvedKeybindingsConfig([
    { key: "ctrl+u", command: "usage.cost" },
    { key: "ctrl+f", command: "chat.find" },
  ]);
  const active = compileResolvedKeybindingsConfig([
    { key: "ctrl+u", command: "usage.cost" },
    { key: "ctrl+f", command: "script.build.run" },
    { key: "ctrl+r", command: "script.build.run" },
  ]);
  await using screen = await render(
    <>
      <Chat
        composerKeys={[]}
        keybindings={primary}
        scriptKeybindings={active}
        scriptsRan={scriptsRan}
        onContextRead={read}
        finds={finds}
      />
      <textarea aria-label="Editor" />
    </>,
    options,
  );
  await screen.getByLabelText("Editor").click();
  await userEvent.keyboard("{Control>}u{/Control}");
  const unrelated = read.mock.calls.length;
  await userEvent.keyboard("{Control>}fr{/Control}");
  expect(finds).toEqual(["main"]);
  expect(scriptsRan).toEqual(["script.build.run"]);
  expect({ unrelated, total: read.mock.calls.length }).toEqual({ unrelated: 0, total: 2 });
});

const sideChatKeybindings: ResolvedKeybindingsConfig = [
  ...stopBindings,
  ctrl("m", "modelPicker.toggle", true),
  ctrl("x", "thread.stop", true),
  ctrl("c", "thread.copyReference", true),
  // The default find rule, with ctrl for mod so it matches on every platform.
  ...compileResolvedKeybindingsConfig([
    { key: "ctrl+f", command: "chat.find", when: "!terminalFocus && !previewFocus" },
  ]),
];

// A side chat in the main chat's right panel: no window listeners, only its pane's find and its
// composer's own chords. Passing `findCloses` opens its find.
function SideChat(props: {
  toggles: string[];
  stops: string[];
  copied?: string[];
  finds?: string[];
  findCloses?: string[];
}) {
  const [composerElement, setComposerElement] = useState<HTMLDivElement | null>(null);
  useChatShortcuts({
    enabled: false,
    embedded: true,
    composerElement,
    keybindings: sideChatKeybindings,
    scriptKeybindings: [],
    getShortcutContext: () => ({ ...shortcutContext, previewFocus: isPreviewFocused() }),
    threadFindActive: props.findCloses !== undefined,
    composerRef: {
      current: {
        toggleModelPicker: () => props.toggles.push("model"),
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => void props.findCloses?.push("side"),
    commands: {
      "thread.stop": () => void props.stops.push("stop"),
      "chat.find": () => void props.finds?.push("side"),
      "thread.copyReference": () => void props.copied?.push("side"),
    },
    fallback: () => undefined,
  });
  return (
    <>
      <div data-preview-panel-mode="inline">
        <div data-side-chat-pane>
          <input aria-label="Side chat find" />
          <div tabIndex={0} aria-label="Side chat timeline">
            Conversation
          </div>
          <div ref={setComposerElement}>
            <textarea aria-label="Side chat composer" />
          </div>
        </div>
      </div>
      <textarea aria-label="Main composer" />
    </>
  );
}

it("runs a side chat's composer chords only from its composer, and never thread commands", async () => {
  const toggles: string[] = [];
  const stops: string[] = [];
  await using screen = await render(<SideChat toggles={toggles} stops={stops} />, options);

  await userEvent.click(screen.getByLabelText("Side chat composer"));
  await userEvent.keyboard("{Control>}{Shift>}MX{/Shift}{/Control}");
  await userEvent.click(screen.getByLabelText("Main composer"));
  await userEvent.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");

  expect(toggles).toEqual(["model"]);
  expect(stops).toEqual([]);
});

const ctrlAlt = (key: string, command: KeybindingCommand) => ({
  command,
  shortcut: { key, metaKey: false, ctrlKey: true, shiftKey: false, altKey: true, modKey: false },
});

// The main chat's window listener while focus sits in a side chat pane in its right panel.
function ChatWithSideChatPane(props: { ran: string[] }) {
  useChatShortcuts({
    enabled: true,
    keybindings: [
      ...stopBindings,
      ctrlAlt("b", "rightPanel.toggle"),
      ctrlAlt("k", "rightPanel.close"),
      ctrl("x", "thread.stop", true),
    ],
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          props.ran.push(`typed ${key}`);
          return true;
        },
      } satisfies Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {
      "rightPanel.toggle": () => void props.ran.push("toggle"),
      "rightPanel.close": () => void props.ran.push("close"),
      "thread.stop": () => void props.ran.push("stop"),
    },
    fallback: () => undefined,
  });
  return (
    <div data-side-chat-pane>
      <div role="region" aria-label="Conversation" tabIndex={0}>
        A side chat message
      </div>
      <textarea aria-label="Message Side chat" />
    </div>
  );
}

it("runs right panel commands from inside a side chat pane, but not thread commands", async () => {
  const ran: string[] = [];
  await using screen = await render(<ChatWithSideChatPane ran={ran} />, options);

  await userEvent.click(screen.getByLabelText("Message Side chat"));
  await userEvent.keyboard("{Control>}{Alt>}BK{/Alt}{/Control}");
  await userEvent.keyboard("{Control>}{Shift>}X{/Shift}{/Control}");
  await userEvent.click(screen.getByRole("region", { name: "Conversation" }));
  await userEvent.keyboard("{Control>}{Alt>}B{/Alt}{/Control}");
  await userEvent.keyboard("q{Escape}");

  expect(ran).toEqual(["toggle", "close", "toggle"]);
});

it("stops only the thread that owns the focused composer window", async () => {
  const popoutStops: string[] = [];
  const mainStops: string[] = [];
  function PopOut() {
    const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
    const view = frame?.contentWindow;
    const [open, setOpen] = useState(true);
    const composerFormRef = useRef<HTMLFormElement>(null);
    return (
      <>
        <Chat composerKeys={[]} stops={mainStops} />
        <iframe title="Pop-out" sandbox="allow-same-origin" ref={setFrame} />
        {view &&
          createPortal(
            <OwnerWindowContext value={view}>
              <form ref={composerFormRef}>
                <Chat composerKeys={[]} stops={popoutStops} />
                <textarea aria-label="Pop-out composer" />
                <input aria-label="Pop-out find" />
                <button type="button" data-preview-panel-mode="inline">
                  Preview
                </button>
                <button type="button" data-terminal-owner="drawer">
                  Terminal
                </button>
              </form>
              {open && (
                <ComposerStashMenu
                  composerFormRef={composerFormRef}
                  entries={[]}
                  stashShortcutLabel={null}
                  onClose={() => setOpen(false)}
                  onRestore={() => {}}
                  onDelete={() => {}}
                />
              )}
            </OwnerWindowContext>,
            view.document.body,
          )}
      </>
    );
  }
  await using screen = await render(<PopOut />, options);
  const frame = screen.getByTitle("Pop-out").element();
  if (!(frame instanceof HTMLIFrameElement)) throw new Error("Missing pop-out");
  const popout = frame.contentDocument;
  const composer = popout?.querySelector("textarea");
  if (!popout || !composer) throw new Error("Missing pop-out composer");
  composer.focus();
  await userEvent.keyboard("{Control>}{Shift>}X{/Shift}{/Control}");
  expect([mainStops, popoutStops]).toEqual([[], ["stop"]]);
  expect(popout.querySelector("[data-composer-stash-drawer]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(popout.querySelector("[data-composer-stash-drawer]")).toBeNull();
  for (const selector of ["input", "[data-preview-panel-mode]", "[data-terminal-owner]"]) {
    const control = popout.querySelector<HTMLElement>(selector);
    if (!control) throw new Error("Missing pop-out control");
    control.focus();
    await userEvent.keyboard("{Escape}");
    expect(popout.activeElement).toBe(control);
    expect(popoutStops).toEqual(["stop"]);
  }
  composer.focus();
  await userEvent.keyboard("{Escape}");
  expect([mainStops, popoutStops]).toEqual([[], ["stop", "stop"]]);
});

it("[control:sync-shortcut-50351] leaves Escape to inner controls, open layers, Find and input methods before stopping", async () => {
  const stops: string[] = [];
  const findCloses: string[] = [];
  const props = { composerKeys: [], stops };
  await using screen = await render(
    <>
      <Chat {...props} />
      <button type="button" onKeyDown={(event) => event.preventDefault()}>
        Cancel action
      </button>
    </>,
    options,
  );
  await userEvent.click(screen.getByRole("button", { name: "Cancel action" }));
  await userEvent.keyboard("{Escape}");
  await screen.rerender(
    <>
      <Chat {...props} />
      <div data-open data-slot="menu-popup" />
    </>,
  );
  await userEvent.keyboard("{Escape}");
  await screen.rerender(<Chat {...props} modelPickerOpen />);
  await userEvent.keyboard("{Escape}");
  await screen.rerender(<Chat {...props} findCloses={findCloses} />);
  await userEvent.keyboard("{Escape}");
  expect(findCloses).toEqual(["main"]);
  await screen.rerender(
    <>
      <Chat {...props} />
      <textarea aria-label="Composer" />
    </>,
  );
  const composer = screen.getByLabelText("Composer");
  await userEvent.click(composer);
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    composer.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  }
  await composer.fill("draft");
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual([]);
  await composer.fill("");
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual(["stop"]);
  await expect.element(composer).toHaveFocus();
});

it("ignores Find in a disabled chat when the active chat owns Escape", async () => {
  const stops: string[] = [];
  const findCloses: string[] = [];
  await using _screen = await render(
    <>
      <Chat composerKeys={[]} disabled findCloses={findCloses} />
      <Chat composerKeys={[]} stops={stops} />
    </>,
    options,
  );
  await userEvent.keyboard("{Escape}");
  expect([stops, findCloses]).toEqual([["stop"], []]);
});

it("consumes bare Escape when dismissing a live citation before stopping the run", async () => {
  const stops: string[] = [];
  const request = {
    key: "k1",
    citation: {
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("msg-1"),
      text: "quoted answer",
      start: 0,
      end: 13,
      prefix: "",
      suffix: "",
    },
  } as const;
  function Citation({ active }: { active: boolean }) {
    const { target, positioning, onListLoad } = useAssistantCitationTarget({
      request: active ? request : null,
      phase: active ? { _tag: "ready", rowId: "row-1" } : null,
      viewport: null,
      onManualNavigation: () => {},
    });
    return (
      <>
        <Chat composerKeys={[]} stops={stops} />
        <button type="button" onClick={onListLoad}>
          Load list
        </button>
        <button type="button" onClick={target?.onComplete}>
          {target && !positioning ? "Highlighted" : "Complete citation"}
        </button>
      </>
    );
  }
  await using screen = await render(<Citation active={false} />, options);
  await userEvent.click(screen.getByRole("button", { name: "Load list" }));
  await userEvent.click(screen.getByRole("button", { name: "Complete citation" }));
  await screen.rerender(<Citation active />);
  await userEvent.keyboard("{Enter}");
  const highlight = screen.getByRole("button", { name: "Highlighted" });
  await expect.element(highlight).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(highlight).not.toBeInTheDocument();
  expect(stops).toEqual([]);
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual(["stop"]);
});

it("[control:sync-fix-52141] runs thread.copyReference for the side chat when focus is inside the side chat pane", async () => {
  const copied: string[] = [];
  await using screen = await render(
    <>
      <Chat composerKeys={[]} copied={copied} />
      <SideChat toggles={[]} stops={[]} copied={copied} />
    </>,
    options,
  );

  await userEvent.click(screen.getByLabelText("Side chat timeline"));
  await userEvent.keyboard("{Control>}{Shift>}C{/Shift}{/Control}");
  await userEvent.click(screen.getByLabelText("Main composer"));
  await userEvent.keyboard("{Control>}{Shift>}C{/Shift}{/Control}");

  expect(copied).toEqual(["side", "main"]);
});
