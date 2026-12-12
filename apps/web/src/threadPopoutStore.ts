import { scopedThreadKey } from "@cocode/client-runtime/environment";
import type { AssistantCitation, ScopedThreadRef } from "@cocode/contracts";
import { isMacPlatform } from "@cocode/shared/keybindings";
import { create } from "zustand";

import { isElectron } from "./env";
import { readAppliedThemeCss, subscribeThemeCss } from "./themeCss";

export interface ThreadPopout {
  readonly key: string;
  readonly name: string;
  readonly threadRef: ScopedThreadRef;
  readonly window: Window;
  readonly chat: HTMLElement;
  readonly popups: HTMLElement;
  readonly ChatView: typeof import("./components/ChatView").default;
  readonly dispose: () => void;
}

export const useThreadPopoutStore = create<{
  readonly popouts: ReadonlyArray<ThreadPopout>;
  readonly citations: Readonly<Record<string, ThreadPopoutCitation>>;
  readonly workingKey: string | null;
}>(() => ({ popouts: [], citations: {}, workingKey: null }));

export interface ThreadPopoutCitation {
  readonly citation: AssistantCitation;
  readonly activation: string;
}

export const threadPopoutsSupported =
  isElectron && typeof window.desktopBridge?.allowThreadPopout === "function";

// `window.open` reuses a window that has the same name, and a closing window keeps its name for a
// moment. A fresh name for each pop-out always makes a new window.
let openedPopouts = 0;

function findThreadPopout(threadRef: ScopedThreadRef): ThreadPopout | undefined {
  const key = scopedThreadKey(threadRef);
  return useThreadPopoutStore.getState().popouts.find((popout) => popout.key === key);
}

export function useThreadPopout(threadRef: ScopedThreadRef | null): ThreadPopout | undefined {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useThreadPopoutStore((state) => state.popouts.find((popout) => popout.key === key));
}

export function useWorkingThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore((state) =>
    state.popouts.find((popout) => popout.key === state.workingKey),
  );
}

function focusMainWindow(): void {
  useThreadPopoutStore.setState({ workingKey: null });
}

export function isThreadPoppedOut(threadRef: ScopedThreadRef): boolean {
  return findThreadPopout(threadRef) !== undefined;
}

export function threadPopoutWindow(threadRef: ScopedThreadRef): Window | undefined {
  return findThreadPopout(threadRef)?.window;
}

export function isThreadPopoutFocused(threadRef: ScopedThreadRef): boolean {
  return findThreadPopout(threadRef)?.window.document.hasFocus() ?? false;
}

export function showThreadPopoutCitation(
  threadRef: ScopedThreadRef,
  citation: ThreadPopoutCitation,
): void {
  useThreadPopoutStore.setState((state) => ({
    citations: { ...state.citations, [scopedThreadKey(threadRef)]: citation },
  }));
}

export function focusedThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .popouts.find((popout) => popout.window.document.hasFocus());
}

export function focusedClipboard(): Clipboard {
  return (focusedThreadPopout()?.window.navigator ?? navigator).clipboard;
}

export function revealThreadPopout(threadRef: ScopedThreadRef): boolean {
  const popout = findThreadPopout(threadRef);
  if (popout) void window.desktopBridge?.revealThreadPopout(popout.name);
  return popout !== undefined;
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
}

function windowControlsOverlayOf(view: Window | null): WindowControlsOverlay | undefined {
  const navigator: (Navigator & { windowControlsOverlay?: WindowControlsOverlay }) | undefined =
    view?.navigator;
  return navigator?.windowControlsOverlay;
}

function mirrorDocumentStyles(child: Document): () => void {
  const copies = new Map<Node, Node>();
  const overlay = windowControlsOverlayOf(child.defaultView);
  const syncHead = () => {
    const sources = document.head.querySelectorAll('style, link[rel="stylesheet"]');
    const live = new Set<Node>(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.parentNode?.removeChild(copy);
      copies.delete(source);
    }
    for (const source of sources) {
      const previous = copies.get(source);
      if (previous?.textContent === source.textContent) continue;
      const copy = child.importNode(source, true);
      if (previous) previous.parentNode?.replaceChild(copy, previous);
      else child.head.appendChild(copy);
      copies.set(source, copy);
    }
  };
  const syncRoot = () => {
    const source = document.documentElement;
    for (const name of child.documentElement.getAttributeNames()) {
      if (!source.hasAttribute(name)) child.documentElement.removeAttribute(name);
    }
    for (const name of source.getAttributeNames()) {
      child.documentElement.setAttribute(name, source.getAttribute(name) ?? "");
    }
    child.documentElement.classList.toggle("wco", overlay?.visible === true);
  };
  syncHead();
  syncRoot();
  // A theme's own CSS is a constructed sheet, which only the document that made it can use.
  const view = child.defaultView;
  const themeCopy = view ? new view.CSSStyleSheet() : null;
  const syncThemeCss = () => themeCopy?.replaceSync(readAppliedThemeCss());
  if (themeCopy) child.adoptedStyleSheets = [themeCopy];
  syncThemeCss();
  const stopThemeCss = subscribeThemeCss(syncThemeCss);
  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  overlay?.addEventListener("geometrychange", syncRoot);
  return () => {
    headObserver.disconnect();
    rootObserver.disconnect();
    overlay?.removeEventListener("geometrychange", syncRoot);
    stopThemeCss();
  };
}

function trackWindowButtons(child: Document, name: string): () => void {
  if (!isMacPlatform(navigator.platform)) return () => {};
  child.body.toggleAttribute("data-popout-window-buttons", true);
  const onChange = window.desktopBridge?.onWindowFullscreenStateChange;
  if (typeof onChange !== "function") return () => {};
  return onChange((fullscreen) => {
    child.body.toggleAttribute("data-popout-window-buttons", !fullscreen);
  }, name);
}

// React and its libraries check instanceof against the opener. Insertion adopts these nodes.
function makeNodesWithThisDocument(child: Document): void {
  Object.defineProperties(child, {
    createElement: { value: document.createElement.bind(document) },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
}

function createPopoutContainer(child: Document): HTMLElement {
  const container = document.createElement("div");
  child.body.appendChild(container);
  return container;
}

function stylesLoaded(child: Document): Promise<unknown> {
  const pending = [
    ...child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => link.sheet === null);
  return Promise.all(
    pending.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

const pendingOpens = new Map<string, () => void>();

export async function openThreadPopout(threadRef: ScopedThreadRef): Promise<boolean> {
  if (revealThreadPopout(threadRef)) return true;
  const key = scopedThreadKey(threadRef);
  if (pendingOpens.has(key)) return true;
  const closed = Promise.withResolvers<"closed">();
  const cancel = () => closed.resolve("closed");
  pendingOpens.set(key, cancel);
  try {
    const name = `cocode-thread-popout:${++openedPopouts}`;
    await window.desktopBridge?.allowThreadPopout(name);
    if (pendingOpens.get(key) !== cancel) return true;
    const child = window.open("about:blank", name, "popup");
    if (child === null) return false;
    using resources = new DisposableStack();
    resources.defer(() => child.close());
    makeNodesWithThisDocument(child.document);
    resources.defer(mirrorDocumentStyles(child.document));
    resources.defer(trackWindowButtons(child.document, name));
    child.addEventListener("pagehide", cancel, { once: true });
    resources.defer(() => child.removeEventListener("pagehide", cancel));

    // A closed window can leave stylesheet loads pending indefinitely.
    const ready = await Promise.race([
      Promise.all([
        import("./components/ChatView"),
        import("./pierre-icons"),
        stylesLoaded(child.document),
      ]),
      closed.promise,
    ]);
    if (ready === "closed" || pendingOpens.get(key) !== cancel || child.closed) return true;
    child.removeEventListener("pagehide", cancel);
    ready[1].ensurePierreIconSprite(child.document);
    const onClose = () => closeThreadPopout(threadRef);
    const onFocus = () => useThreadPopoutStore.setState({ workingKey: key });
    child.addEventListener("pagehide", onClose);
    child.addEventListener("focus", onFocus);
    resources.defer(() => child.removeEventListener("pagehide", onClose));
    resources.defer(() => child.removeEventListener("focus", onFocus));
    const chat = createPopoutContainer(child.document);
    const popups = createPopoutContainer(child.document);
    const lifetime = resources.move();
    const popout: ThreadPopout = {
      key,
      name,
      threadRef,
      window: child,
      chat,
      popups,
      ChatView: ready[0].default,
      dispose: () => lifetime.dispose(),
    };
    window.addEventListener("focus", focusMainWindow);
    useThreadPopoutStore.setState((state) => ({
      popouts: [...state.popouts, popout],
      workingKey: child.document.hasFocus() ? key : state.workingKey,
    }));
    return true;
  } finally {
    if (pendingOpens.get(key) === cancel) pendingOpens.delete(key);
  }
}

export function closeAllThreadPopouts(): void {
  for (const cancel of pendingOpens.values()) cancel();
  pendingOpens.clear();
  for (const popout of useThreadPopoutStore.getState().popouts) closeThreadPopout(popout.threadRef);
}

export function closeThreadPopout(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  pendingOpens.get(key)?.();
  pendingOpens.delete(key);
  const popout = findThreadPopout(threadRef);
  if (!popout) return;
  useThreadPopoutStore.setState((state) => {
    const { [key]: _citation, ...citations } = state.citations;
    return {
      popouts: state.popouts.filter((entry) => entry !== popout),
      citations,
      workingKey: state.workingKey === key ? null : state.workingKey,
    };
  });
  if (useThreadPopoutStore.getState().popouts.length === 0) {
    window.removeEventListener("focus", focusMainWindow);
  }
  popout.dispose();
}
