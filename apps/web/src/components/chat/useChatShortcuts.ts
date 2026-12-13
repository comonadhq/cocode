import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@cocode/contracts";
import { useEffect, useEffectEvent, useRef } from "react";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { resolveChatShortcutCommand, type ShortcutMatchContext } from "../../keybindings";
import { hasCurrentCitationSelection } from "../../lib/assistantTextSelection";
import { isTerminalCloseConfirmPending } from "../../lib/terminalCloseConfirm";
import {
  preventRepeatedTerminalCloseShortcut,
  preventTerminalCloseShortcut,
} from "../../lib/terminalCloseShortcut";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { getTerminalFocusOwner, type TerminalFocusOwner } from "../../lib/terminalFocus";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { BranchToolbarHandle } from "../BranchToolbar";
import {
  shouldTypeToFocusComposer,
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
} from "./composerFocusRedirect";
import { COMPOSER_SHORTCUT_COMMANDS, composerShortcutCommands } from "./composerShortcuts";

/** Returning false lets the key through, except for cycling while a terminal owns focus. */
export type ChatShortcutHandler = (context: {
  readonly event: KeyboardEvent;
  readonly terminalFocusOwner: TerminalFocusOwner | null;
}) => boolean | void;

export type ChatShortcutCommands = Partial<Record<KeybindingCommand, ChatShortcutHandler>>;

/** Window-level commands the main chat still runs while focus is in its side chat pane. */
const SIDE_CHAT_PANE_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "rightPanel.toggle",
  "rightPanel.close",
  "rightPanel.toggleMaximized",
]);

const ESCAPE_LAYER = `${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR},[data-composer-stash-drawer="true"],[data-mcp-app-fullscreen]`;

interface ChatShortcutsInput {
  readonly enabled: boolean;
  /**
   * A side chat inside another chat leaves the window to the outer chat. It listens on its
   * side chat pane, around `composerElement`: find and Escape closing it anywhere in the pane,
   * composer chords only inside `composerElement`.
   */
  readonly embedded?: boolean;
  readonly composerElement?: HTMLElement | null;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scriptKeybindings: ResolvedKeybindingsConfig;
  readonly getShortcutContext: (target: EventTarget | null) => ShortcutMatchContext & {
    readonly modelPickerOpen: boolean;
  };
  readonly threadFindActive: boolean;
  /** Takes type-to-focus keys and the composer and branch toolbar chords. */
  readonly composerRef: ComposerHandleRef;
  readonly branchToolbarRef: { readonly current: BranchToolbarHandle | null };
  readonly closeThreadFind: () => void;
  readonly commands: ChatShortcutCommands;
  /** Handles commands not in `commands`, such as project scripts. */
  readonly fallback: (command: KeybindingCommand) => ChatShortcutHandler | undefined;
}

/**
 * The chat's window keyboard shortcuts, plus Escape closing thread find.
 * Listeners attach once; the effect events read the latest input, so handlers
 * act on the current render without re-registering on every change.
 */
export function useChatShortcuts(input: ChatShortcutsInput) {
  const view = useOwnerWindow();
  const embedded = input.embedded === true;
  const composerElement = embedded ? (input.composerElement ?? null) : null;
  const pendingStops = useRef(new WeakSet<KeyboardEvent>());
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (isElementOfAnyWindow(event.target) && event.target.closest("[data-keybinding-capture]")) {
      return;
    }
    const { keybindings } = input;
    if (preventRepeatedTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return;
    }
    if (input.threadFindActive && event.key === "Escape") return;
    if (isTerminalCloseConfirmPending(view) && preventTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return;
    }
    if (!input.enabled || isCommandPaletteOpen(view)) return;
    const inSideChatPane = isInSideChatPane(event.target);
    const terminalFocusOwner = getTerminalFocusOwner(view.document);
    if (event.defaultPrevented && terminalFocusOwner === null) return;
    let context: ReturnType<ChatShortcutsInput["getShortcutContext"]> | undefined;
    const readContext = () => {
      if (context === undefined) context = input.getShortcutContext(event.target);
      return context;
    };
    const command = resolveChatShortcutCommand(event, keybindings, input.scriptKeybindings, {
      matchCommand: (candidate) =>
        candidate === "chat.citeSelection" ||
        (inSideChatPane
          ? SIDE_CHAT_PANE_COMMANDS.has(candidate)
          : input.commands[candidate] !== undefined ||
            COMPOSER_SHORTCUT_COMMANDS.has(candidate) ||
            input.fallback(candidate) !== undefined),
      readContext,
    });
    if (
      command === "chat.citeSelection" &&
      !readContext().terminalFocus &&
      !readContext().modelPickerOpen &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      const cite = view.document.querySelector<HTMLButtonElement>(
        "button[data-assistant-cite-action]:enabled",
      );
      if (cite && (!readContext().editableFocus || hasCurrentCitationSelection(cite))) {
        event.preventDefault();
        event.stopPropagation();
        cite.click();
        return;
      }
    }

    if (
      !inSideChatPane &&
      shouldTypeToFocusComposer(event) &&
      !readContext().terminalFocus &&
      !readContext().modelPickerOpen &&
      input.composerRef.current?.insertTextAtEnd(event.key) === true
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (!command || (inSideChatPane && !SIDE_CHAT_PANE_COMMANDS.has(command))) return;
    if (command === "thread.stop" && event.key === "Escape") {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        readContext().modelPickerOpen ||
        view.document.querySelector(ESCAPE_LAYER)
      )
        return;
      if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        pendingStops.current.add(event);
        return;
      }
    }
    const run =
      input.commands[command] ??
      composerShortcutCommands(input.composerRef, input.branchToolbarRef)[command] ??
      input.fallback(command);
    if (!run) return;
    const handled = run({ event, terminalFocusOwner });
    if (
      handled === false &&
      (terminalFocusOwner === null ||
        (command !== "terminal.previous" && command !== "terminal.next"))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
  });
  const handleEscape = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      (!embedded && !input.enabled) ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen(view) ||
      isInSideChatPane(event.target) !== embedded
    )
      return;
    if (input.threadFindActive) {
      const context = input.getShortcutContext(event.target);
      if (context.terminalFocus || context.previewFocus || context.modelPickerOpen) return;
      input.closeThreadFind();
    } else {
      if (!pendingStops.current.delete(event) || view.document.querySelector(ESCAPE_LAYER)) return;
      const stop = input.commands["thread.stop"];
      if (
        !stop ||
        stop({ event, terminalFocusOwner: getTerminalFocusOwner(view.document) }) === false
      )
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  const handleSideChatShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen(view)) return;
    const command = resolveChatShortcutCommand(event, input.keybindings, input.scriptKeybindings, {
      matchCommand: (candidate) =>
        candidate === "chat.find" ||
        candidate === "thread.copyReference" ||
        COMPOSER_SHORTCUT_COMMANDS.has(candidate),
      readContext: () => input.getShortcutContext(event.target),
    });
    let run: ChatShortcutHandler | undefined;
    if (command === "chat.find" || command === "thread.copyReference")
      run = input.commands[command];
    else if (command && event.target instanceof Node && composerElement?.contains(event.target)) {
      run = composerShortcutCommands(input.composerRef, input.branchToolbarRef)[command];
    }
    if (!run || run({ event, terminalFocusOwner: null }) === false) return;
    event.preventDefault();
    event.stopPropagation();
  });
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- attaches keydown listeners for chat shortcuts and find dismissal: on the window, or on an embedded chat's side chat pane
  useEffect(() => {
    const target: Pick<HTMLElement, "addEventListener" | "removeEventListener"> | null = embedded
      ? (composerElement?.closest<HTMLElement>("[data-side-chat-pane]") ?? null)
      : view;
    if (!target) return;
    const onKeyDownCapture = (event: KeyboardEvent) =>
      embedded ? handleSideChatShortcut(event) : handleShortcut(event);
    const onKeyDown = (event: KeyboardEvent) => handleEscape(event);
    target.addEventListener("keydown", onKeyDownCapture, true);
    target.addEventListener("keydown", onKeyDown);
    return () => {
      target.removeEventListener("keydown", onKeyDownCapture, true);
      target.removeEventListener("keydown", onKeyDown);
    };
  }, [composerElement, embedded, view]);
}
