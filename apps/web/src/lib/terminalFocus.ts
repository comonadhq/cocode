import { scopedThreadKey } from "@cocode/client-runtime/environment";
import type { ScopedThreadRef } from "@cocode/contracts";

import {
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "../rightPanelStore";
import { threadPopoutWindow } from "../threadPopoutStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";

export type TerminalFocusOwner = "drawer" | "right-panel";

export function getTerminalFocusOwner(doc: Document = document): TerminalFocusOwner | null {
  const activeElement = doc.activeElement;
  if (!activeElement?.isConnected) return null;
  const owner = activeElement.closest<HTMLElement>("[data-terminal-owner]")?.dataset.terminalOwner;
  if (owner === "drawer" || owner === "right-panel") return owner;
  return null;
}

export function isTerminalFocused(doc: Document = document): boolean {
  return getTerminalFocusOwner(doc) !== null;
}

export function subscribeToTerminalFocusChanges(listener: () => void): () => void {
  window.addEventListener("focusin", listener, true);
  window.addEventListener("focusout", listener, true);
  return () => {
    window.removeEventListener("focusin", listener, true);
    window.removeEventListener("focusout", listener, true);
  };
}

interface TerminalFocusTarget {
  readonly threadRef: ScopedThreadRef;
  readonly terminalId: string;
  readonly element?: HTMLElement;
  /** Returns false when the target cannot take focus yet (hidden, or no operate grant). */
  readonly focus: () => boolean;
}

const focusTargets = new Set<TerminalFocusTarget>();
const lastThreadFocus = new Map<string, "composer" | { terminalId: string }>();
interface WindowFocus {
  pending: { readonly threadKey: string; readonly terminalId: string } | null;
  enteredThreadKey: string | null;
  navigationRequestThreadKey: string | null;
}

const mainFocus: WindowFocus = {
  pending: null,
  enteredThreadKey: null,
  navigationRequestThreadKey: null,
};
const popoutFocus = new WeakMap<Window, WindowFocus>();
const lastEnteredThreadByRoot = new WeakMap<HTMLElement, string>();

function focusFor(threadRef: ScopedThreadRef): WindowFocus {
  const view = threadPopoutWindow(threadRef);
  if (!view) return mainFocus;
  const existing = popoutFocus.get(view);
  if (existing) return existing;
  const focus = { pending: null, enteredThreadKey: null, navigationRequestThreadKey: null };
  popoutFocus.set(view, focus);
  return focus;
}

function focusMountedTarget(threadKey: string, terminalId: string): boolean {
  for (const target of focusTargets) {
    if (
      target.terminalId === terminalId &&
      scopedThreadKey(target.threadRef) === threadKey &&
      target.focus()
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Focuses a thread's terminal when its viewport can take focus, or once it can.
 * Opening, creating or switching to a terminal usually mounts or shows its
 * viewport after the handler returns, so the request waits for the viewport.
 */
export function focusTerminal(threadRef: ScopedThreadRef, terminalId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  focusFor(threadRef).pending = focusMountedTarget(threadKey, terminalId)
    ? null
    : { threadKey, terminalId };
}

/**
 * Focuses the drawer terminal the store now marks active, after an open, close
 * or switch. A thread whose drawer ended up closed drops its waiting request.
 */
export function focusActiveDrawerTerminal(threadRef: ScopedThreadRef): void {
  const { terminalOpen, activeTerminalId } = selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  );
  if (terminalOpen && activeTerminalId) focusTerminal(threadRef, activeTerminalId);
  else cancelTerminalFocus(threadRef);
}

function visiblePanel(threadRef: ScopedThreadRef) {
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  return threadPopoutWindow(threadRef) ? withoutConversationSurfaces(state) : state;
}

export function focusActivePanelTerminal(threadRef: ScopedThreadRef): void {
  const { isOpen, activeSurfaceId, surfaces } = visiblePanel(threadRef);
  const surface = isOpen ? surfaces.find((candidate) => candidate.id === activeSurfaceId) : null;
  if (surface?.kind === "terminal") focusTerminal(threadRef, surface.activeTerminalId);
}

/**
 * After a right panel surface closes, focuses the terminal surface the panel
 * fell back to. A terminal surface that was already active keeps its focus as is.
 */
export function focusPanelTerminalAfterClose(
  threadRef: ScopedThreadRef,
  previousActiveSurfaceId: string | null,
): void {
  const { activeSurfaceId } = visiblePanel(threadRef);
  if (activeSurfaceId !== previousActiveSurfaceId) focusActivePanelTerminal(threadRef);
}

/**
 * Focuses a terminal from a handler that may also navigate to its thread (a
 * sidebar terminal reveal). When it does, that thread's entry keeps this request
 * instead of focusing the drawer.
 */
export function focusTerminalOnNavigation(threadRef: ScopedThreadRef, terminalId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  const focus = focusFor(threadRef);
  focus.navigationRequestThreadKey = threadKey === focus.enteredThreadKey ? null : threadKey;
  focusTerminal(threadRef, terminalId);
}

export function restoreFocusOnThreadEnter(
  threadRef: ScopedThreadRef,
  content: { readonly root: HTMLElement; readonly focusComposer: () => void },
): () => void {
  const threadKey = scopedThreadKey(threadRef);
  const focus = focusFor(threadRef);
  const requestedByHandler =
    focus.navigationRequestThreadKey === threadKey ||
    (lastEnteredThreadByRoot.get(content.root) === threadKey &&
      focus.pending?.threadKey === threadKey);
  if (!requestedByHandler) focus.pending = null;
  lastEnteredThreadByRoot.set(content.root, threadKey);
  focus.navigationRequestThreadKey = null;
  focus.enteredThreadKey = threadKey;
  const previous = lastThreadFocus.get(threadKey);
  const isTerminalElement = (element: Element) =>
    element.closest("[data-terminal-owner]") !== null ||
    Array.from(focusTargets).some((target) => target.element?.contains(element));
  const remember = () => {
    const element = content.root.ownerDocument.activeElement;
    if (!element) return;
    const terminal = Array.from(focusTargets).find((target) => target.element?.contains(element));
    if (terminal) {
      if (scopedThreadKey(terminal.threadRef) === threadKey)
        lastThreadFocus.set(threadKey, { terminalId: terminal.terminalId });
    } else if (
      content.root.contains(element) &&
      element.closest('[data-workspace-area="composer"]')
    ) {
      lastThreadFocus.set(threadKey, "composer");
    }
  };
  const onFocusIn = () => {
    remember();
    if (focus.pending?.threadKey !== threadKey) return;
    const element = content.root.ownerDocument.activeElement;
    if (
      element &&
      content.root.contains(element) &&
      element.closest('[data-workspace-area="composer"]')
    ) {
      focus.pending = null;
    }
  };
  const OwnerElement = content.root.ownerDocument.defaultView?.Element;
  const onPointerDown = (event: Event) => {
    if (focus.pending?.threadKey !== threadKey) return;
    if (OwnerElement === undefined || !(event.target instanceof OwnerElement)) return;
    if (!isTerminalElement(event.target)) focus.pending = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (focus.pending?.threadKey !== threadKey) return;
    if (OwnerElement === undefined || !(event.target instanceof OwnerElement)) return;
    const { key } = event;
    if (key === "Shift" || key === "Control" || key === "Alt" || key === "Meta") return;
    if (
      (key === "Tab" && !isTerminalElement(event.target)) ||
      (content.root.contains(event.target) &&
        event.target.closest('[data-workspace-area="composer"]'))
    ) {
      focus.pending = null;
    }
  };
  content.root.ownerDocument.addEventListener("focusin", onFocusIn);
  content.root.ownerDocument.addEventListener("pointerdown", onPointerDown, true);
  content.root.ownerDocument.addEventListener("keydown", onKeyDown, true);
  if (!requestedByHandler) {
    const drawer = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    );
    const panel = visiblePanel(threadRef);
    const panelTerminal = panel.isOpen
      ? panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId)
      : null;
    if (previous === "composer") {
      content.focusComposer();
    } else if (
      previous &&
      ((drawer.terminalOpen &&
        drawer.terminalGroups
          .find((group) => group.id === drawer.activeTerminalGroupId)
          ?.terminalIds.includes(previous.terminalId)) ||
        (panelTerminal?.kind === "terminal" &&
          panelTerminal.terminalIds.includes(previous.terminalId)))
    ) {
      focusTerminal(threadRef, previous.terminalId);
    } else if (drawer.terminalOpen && drawer.activeTerminalId) {
      focusTerminal(threadRef, drawer.activeTerminalId);
    } else content.focusComposer();
  }
  if (requestedByHandler) remember();
  return () => {
    content.root.ownerDocument.removeEventListener("focusin", onFocusIn);
    content.root.ownerDocument.removeEventListener("pointerdown", onPointerDown, true);
    content.root.ownerDocument.removeEventListener("keydown", onKeyDown, true);
    // A handler navigating elsewhere marks its target before this cleanup runs.
    if (focus.enteredThreadKey === threadKey) focus.enteredThreadKey = null;
  };
}

function cancelTerminalFocus(threadRef: ScopedThreadRef): void {
  const focus = focusFor(threadRef);
  if (focus.pending?.threadKey === scopedThreadKey(threadRef)) focus.pending = null;
}

/**
 * Retries a waiting request once a mounted viewport can take it: when it is
 * shown (a viewport kept mounted while hidden has `display: none`) or when the
 * operate grant arrives. Neither ever invents a request.
 */
export function consumePendingTerminalFocus(threadRef: ScopedThreadRef, terminalId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  const focus = focusFor(threadRef);
  if (
    focus.pending?.threadKey === threadKey &&
    focus.pending.terminalId === terminalId &&
    focusMountedTarget(threadKey, terminalId)
  ) {
    focus.pending = null;
  }
}

export function registerTerminalFocusTarget(target: TerminalFocusTarget): () => void {
  focusTargets.add(target);
  consumePendingTerminalFocus(target.threadRef, target.terminalId);
  return () => {
    focusTargets.delete(target);
  };
}

/**
 * A viewport's `focus` for its target. Focus lands on the mount until the
 * surface exists, and the surface takes it over from there.
 */
export function focusTerminalViewport(input: {
  readonly mount: HTMLElement;
  readonly surface: { focus(): void } | null;
  readonly canOperate: boolean;
  readonly visible: boolean;
}): boolean {
  // A hidden drawer is clipped, not display:none: the mount would take focus
  // while the surface refuses it, and the request would be spent on a wrapper
  // that ignores typing.
  if (!input.canOperate || !input.visible) return false;
  input.mount.focus({ preventScroll: true });
  input.surface?.focus();
  return input.mount.contains(input.mount.ownerDocument.activeElement);
}
