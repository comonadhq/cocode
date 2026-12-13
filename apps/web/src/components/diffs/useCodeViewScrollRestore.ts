import type { CodeViewScrollTarget } from "@pierre/diffs";
import { useEffect, useState } from "react";

const STICKY_HEADER_HEIGHT = 32;

interface Viewer {
  getHeight(): number;
  getScrollHeight(): number;
  getRenderedItems(): ReadonlyArray<{ id: string; element?: HTMLElement }>;
  getTopForItem(id: string): number | undefined;
  getContainerElement(): HTMLElement | undefined;
  getScrollTop(): number;
}

interface ScrollRestoreHandle {
  getInstance(): Viewer | undefined;
  scrollTo(target: CodeViewScrollTarget): void;
}

interface TopLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly side: "additions" | "deletions";
}

interface SavedPosition {
  readonly scrollTop: number;
  readonly line: TopLine | null;
}

const positionByScopeKey = new Map<string, SavedPosition>();

function topLine(viewer: Viewer): TopLine | null {
  const container = viewer.getContainerElement();
  if (!container) return null;
  const y = container.getBoundingClientRect().top + STICKY_HEADER_HEIGHT + 1;
  for (const { id, element } of viewer.getRenderedItems()) {
    const bounds = element?.getBoundingClientRect();
    if (!bounds || bounds.top > y || bounds.bottom <= y) continue;
    let row = element?.shadowRoot
      ?.elementFromPoint(bounds.left + bounds.width / 2, y)
      ?.closest("[data-line]");
    const next = row?.nextElementSibling;
    if (row && row.getBoundingClientRect().top < y - 1 && next?.hasAttribute("data-line")) {
      row = next;
    }
    const lineNumber = Number(row?.getAttribute("data-line"));
    if (!row || !Number.isInteger(lineNumber)) return null;
    const side =
      row.getAttribute("data-line-type") === "change-deletion" ? "deletions" : "additions";
    return { id, lineNumber, side };
  }
  return null;
}

export function createCodeViewScrollRestore() {
  let scopeKey: string | null = null;
  let settled = true;
  let loadMore: (() => void) | null = null;
  let viewer: Viewer | undefined;
  let handle: ScrollRestoreHandle | null = null;
  let pending: SavedPosition | null = null;
  const flush = () => {
    if (pending === null || !viewer || !handle || viewer.getHeight() === 0) return;
    const { line, scrollTop } = pending;
    if (line !== null && viewer.getTopForItem(line.id) !== undefined) {
      pending = null;
      handle.scrollTo({ type: "line", ...line, align: "start" });
      return;
    }
    const maxScrollTop = viewer.getScrollHeight() - viewer.getHeight();
    if ((maxScrollTop < scrollTop || line !== null) && !settled) {
      loadMore?.();
      return;
    }
    // Pierre lands an unclamped position target one sticky header (32px) above it.
    const position = Math.min(scrollTop + STICKY_HEADER_HEIGHT, maxScrollTop);
    pending = null;
    if (position > 0) handle.scrollTo({ type: "position", position });
  };
  return {
    update(nextScopeKey: string | null, nextSettled: boolean, nextLoadMore: (() => void) | null) {
      scopeKey = nextScopeKey;
      settled = nextSettled;
      loadMore = nextLoadMore;
    },
    attach(next: ScrollRestoreHandle | null) {
      if (next === null && viewer && scopeKey !== null) {
        const saved = positionByScopeKey.get(scopeKey);
        if (saved && viewer.getScrollTop() === saved.scrollTop) {
          const line = topLine(viewer);
          if (line !== null) positionByScopeKey.set(scopeKey, { ...saved, line });
        }
      }
      handle = next;
      const instance = next?.getInstance();
      if (instance && instance !== viewer) {
        viewer = instance;
        pending = scopeKey === null ? null : (positionByScopeKey.get(scopeKey) ?? null);
      }
      flush();
    },
    onScroll(scrollTop: number, source: object) {
      if (source !== viewer || scopeKey === null || (pending !== null && scrollTop === 0)) return;
      pending = null;
      if (scrollTop === 0) positionByScopeKey.delete(scopeKey);
      else positionByScopeKey.set(scopeKey, { scrollTop, line: null });
    },
    discard() {
      pending = null;
      if (scopeKey !== null) positionByScopeKey.delete(scopeKey);
    },
    flush,
  };
}

export function useCodeViewScrollRestore(
  scopeKey: string | null,
  settled: boolean,
  loadMore: (() => void) | null,
) {
  const [restore] = useState(createCodeViewScrollRestore);
  restore.update(scopeKey, settled, loadMore);
  useFlushPendingPosition(restore);
  return restore;
}

export function useFlushPendingPosition(restore: { flush(): void }) {
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- a loaded batch can leave the viewer's rendered items alone, so no ref or post-render call re-checks the pending position
  useEffect(() => restore.flush());
}
