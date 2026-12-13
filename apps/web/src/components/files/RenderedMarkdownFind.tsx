import {
  countThreadSearchOccurrences,
  findThreadSearchOccurrences,
} from "@cocode/shared/threadSearch";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useSyncExternalStore, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { MarkdownFindContext } from "~/components/chat/markdownFindContext";
import { formatThreadFindCount } from "~/components/chat/threadFind";
import {
  collectFindRuns,
  type FindRun,
  findRunRange,
  revealFolded,
} from "~/components/chat/threadFindHighlights";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { registerCommands } from "~/shortcuts/dispatcher";
import { cn } from "~/lib/utils";
import {
  EMPTY_FIND_SEARCH,
  findCountAt,
  type FindMatch,
  type FindSearch,
  stepFindMatch,
  withActiveFindMatch,
} from "./RenderedMarkdownFind.logic";

const ROW_SELECTOR = "[data-markdown-find-row]";
const SLICE_MS = 8;
const REVEAL_MARGIN_PX = 24;
const MAX_PAINTED_PER_ROW = 2000;
const MAX_SCANNED_FOR_VIEW = 64;

interface RowMatches {
  readonly runs: readonly FindRun[];
  readonly offsets: Int32Array;
  readonly lengths: Int32Array;
  readonly runStarts: Int32Array;
  readonly painted: readonly Range[];
}

function matchRange(
  matches: Pick<RowMatches, "runs" | "offsets" | "lengths" | "runStarts">,
  index: number,
): Range | null {
  const { runStarts } = matches;
  let low = 0;
  let high = matches.runs.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if ((runStarts[mid] ?? Infinity) <= index) low = mid;
    else high = mid - 1;
  }
  const run = matches.runs[low];
  const offset = matches.offsets[index];
  const length = matches.lengths[index];
  return run && offset !== undefined && length !== undefined
    ? findRunRange(run, offset, length)
    : null;
}

function indexRowMatches(row: Element, query: string): RowMatches {
  const runs = collectFindRuns(row, "file");
  const found = runs.map((run) => findThreadSearchOccurrences(run.text, query));
  const runStarts = new Int32Array(runs.length);
  let total = 0;
  for (const [index, { offsets }] of found.entries()) {
    runStarts[index] = total;
    total += offsets.length;
  }
  const offsets = new Int32Array(total);
  const lengths = new Int32Array(total);
  for (const [index, matches] of found.entries()) {
    offsets.set(matches.offsets, runStarts[index]);
    lengths.set(matches.lengths, runStarts[index]);
  }
  const painted: Range[] = [];
  if (offsets.length <= MAX_PAINTED_PER_ROW) {
    for (let index = 0; index < offsets.length; index++) {
      const range = matchRange({ runs, offsets, lengths, runStarts }, index);
      if (range) painted.push(range);
    }
  }
  return { runs, offsets, lengths, runStarts, painted };
}

function firstMatchBelow(matches: RowMatches, top: number): number {
  const count = matches.offsets.length;
  const firstShown = (index: number, end: number): [number, DOMRect | null] => {
    for (; index < end; index++) {
      const rect = matchRange(matches, index)?.getBoundingClientRect();
      if (rect?.height) return [index, rect];
    }
    return [end, null];
  };
  if (count <= MAX_SCANNED_FOR_VIEW) {
    for (let index = 0; index < count; index++) {
      const rect = matchRange(matches, index)?.getBoundingClientRect();
      if (rect?.height && rect.bottom > top) return index;
    }
    return count;
  }
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const [probe, rect] = firstShown(mid, high);
    if (!rect || rect.bottom > top) high = mid;
    else low = probe + 1;
  }
  return firstShown(low, count)[0];
}

function fileFindHighlights(surface: HTMLElement) {
  const view = surface.ownerDocument.defaultView;
  if (!view?.CSS.highlights || !view.Highlight) return null;
  const get = (name: string) => {
    const existing = view.CSS.highlights.get(name);
    if (existing) return existing;
    const highlight = new view.Highlight();
    view.CSS.highlights.set(name, highlight);
    return highlight;
  };
  const all = get("cocode-file-find");
  const active = get("cocode-file-find-active");
  active.priority = 1;
  return { all, active };
}

function scrollRangeIntoView(range: Range, surface: HTMLElement) {
  for (
    let element = range.startContainer.parentElement;
    element && element !== surface;
    element = element.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(element);
    const scrollsY = /auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight;
    const scrollsX = /auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth;
    if (!scrollsY && !scrollsX) continue;
    const match = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    if (
      scrollsY &&
      (match.top < box.top + REVEAL_MARGIN_PX || match.bottom > box.bottom - REVEAL_MARGIN_PX)
    ) {
      element.scrollTop += match.top - box.top - box.height / 3;
    }
    if (scrollsX && (match.left < box.left || match.right > box.right)) {
      element.scrollLeft += match.left - box.left - box.width / 3;
    }
  }
}

interface FindProps {
  readonly fileKey: string;
  readonly content: unknown;
  readonly rowCount: number;
  readonly rowText?: ((row: number) => string) | undefined;
  readonly showRow?: ((row: number) => Promise<void> | void) | undefined;
  readonly loading?: boolean;
  readonly children: ReactNode;
}

function createFileSearch(
  { fileKey, content, rowCount, loading, rowText, showRow }: FindProps,
  surface: HTMLElement | null,
  query: string,
  previous: FindMatch | null = null,
) {
  let search: FindSearch = { ...EMPTY_FIND_SEARCH, active: previous };
  let navigate: ((direction: 1 | -1) => void) | undefined;

  const subscribe = (notify: () => void) => {
    if (!surface || !query || loading) return () => {};
    const view = surface.ownerDocument.defaultView ?? window;
    const highlights = fileFindHighlights(surface);
    let cancelled = false;
    let pendingReveal = previous === null;
    let jumping = false;
    const rows = new Map<HTMLElement, RowMatches>();
    const reported = new Map<number, number>();
    let active: {
      readonly row: HTMLElement;
      readonly index: number;
      readonly range: Range;
    } | null = null;
    let requestedRow: number | null = null;
    let frame: number | null = null;
    const rowIndex = (row: HTMLElement) => Number(row.dataset.markdownFindRow);
    const clearActive = () => {
      if (active) highlights?.active.delete(active.range);
      active = null;
    };
    const drop = (row: HTMLElement) => {
      for (const range of rows.get(row)?.painted ?? []) highlights?.all.delete(range);
      if (active?.row === row) clearActive();
      rows.delete(row);
    };
    const sync = () => {
      const match = search.active;
      const row = match
        ? surface.querySelector<HTMLElement>(`[data-markdown-find-row="${match.row}"]`)
        : null;
      const matches = row ? rows.get(row) : undefined;
      const index = Math.min(match?.occurrence ?? 0, (matches?.offsets.length ?? 0) - 1);
      if (!row || !matches || index < 0) clearActive();
      else if (active?.row !== row || active.index !== index) {
        clearActive();
        const range = matchRange(matches, index);
        if (range) {
          active = { row, index, range };
          highlights?.active.add(range);
        }
      }
      if (!match || !pendingReveal || jumping) return;
      if (!row) {
        if (requestedRow === match.row) return;
        requestedRow = match.row;
        jumping = true;
        void Promise.resolve(showRow?.(match.row)).then(() => {
          jumping = false;
          if (!cancelled) sync();
        });
        return;
      }
      requestedRow = null;
      if (!active || revealFolded(active.range, surface)) return;
      pendingReveal = false;
      scrollRangeIntoView(active.range, surface);
    };
    const firstInView = (): FindMatch => {
      const top = surface.getBoundingClientRect().top;
      let last = -1;
      for (const row of [...rows.keys()].sort((a, b) => rowIndex(a) - rowIndex(b))) {
        last = rowIndex(row);
        if (row.getBoundingClientRect().bottom <= top) continue;
        const matches = rows.get(row);
        if (!matches) continue;
        const occurrence = firstMatchBelow(matches, top);
        if (occurrence < matches.offsets.length) return { row: last, occurrence };
      }
      return { row: last + 1, occurrence: 0 };
    };
    const repaint = () => {
      frame = null;
      const mounted = new Set(surface.querySelectorAll<HTMLElement>(ROW_SELECTOR));
      for (const row of rows.keys()) if (!mounted.has(row)) drop(row);
      let changed = false;
      for (const row of mounted) {
        let matches = rows.get(row);
        if (!matches) {
          matches = indexRowMatches(row, query);
          rows.set(row, matches);
          for (const range of matches.painted) highlights?.all.add(range);
        }
        const count = matches.offsets.length;
        const index = rowIndex(row);
        if (reported.get(index) === count) continue;
        reported.set(index, count);
        changed = true;
      }

      if (changed) {
        search = withActiveFindMatch(
          { ...search, measured: new Map(reported) },
          search.active ?? firstInView(),
          rowCount,
          !rowText || search.indexed !== null,
        );
        notify();
      }
      sync();
    };
    const observer = new view.MutationObserver((records) => {
      let changed = false;
      for (const record of records) {
        const target =
          record.target instanceof view.Element ? record.target : record.target.parentElement;
        const row = target?.closest<HTMLElement>(ROW_SELECTOR);
        if (row) drop(row);
        if (row || record.type === "childList") changed = true;
      }
      if (changed && frame === null) frame = view.requestAnimationFrame(repaint);
    });
    observer.observe(surface, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden", "data-wrap"],
    });

    navigate = (direction) => {
      pendingReveal = true;
      search = { ...search, active: stepFindMatch(search, direction, rowCount) };
      sync();
      notify();
    };
    repaint();
    if (rowText) {
      void (async () => {
        const counts: number[] = [];
        let sliceEnd = performance.now() + SLICE_MS;
        for (let row = 0; row < rowCount; row++) {
          if (performance.now() > sliceEnd) {
            await new Promise((resolve) => setTimeout(resolve));
            if (cancelled) return;
            sliceEnd = performance.now() + SLICE_MS;
          }
          counts.push(reported.get(row) ?? countThreadSearchOccurrences(rowText(row), query));
        }
        search = withActiveFindMatch(
          { ...search, indexed: counts },
          search.active ?? firstInView(),
          rowCount,
          true,
        );
        sync();
        notify();
      })();
    }
    return () => {
      cancelled = true;
      navigate = undefined;
      observer.disconnect();
      if (frame !== null) view.cancelAnimationFrame(frame);
      for (const row of rows.keys()) drop(row);
    };
  };
  return {
    fileKey,
    content,
    rowCount,
    loading,
    surface,
    query,
    subscribe,
    snapshot: () => search,
    step: (direction: 1 | -1) => navigate?.(direction),
  };
}

const closedSearch = {
  subscribe: () => () => {},
  snapshot: () => EMPTY_FIND_SEARCH,
};

export function RenderedMarkdownFind(props: FindProps) {
  const { fileKey, content, loading, rowCount } = props;
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [session, setSession] = useState<ReturnType<typeof createFileSearch> | null>(null);
  const { subscribe, snapshot } = session ?? closedSearch;
  const search = useSyncExternalStore(subscribe, snapshot);
  if (session) {
    if (fileKey !== session.fileKey) setSession(null);
    else if (
      content !== session.content ||
      loading !== session.loading ||
      rowCount !== session.rowCount ||
      surface !== session.surface
    ) {
      setSession(createFileSearch(props, surface, session.query, search.active));
    }
  }
  const query = session?.query ?? "";
  const searching = query.length > 0 && !loading;
  const findBarRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocus = useRef<Element | null>(null);

  const closeFind = () => {
    setSession(null);
    const previous = previousFocus.current;
    const view = surface?.ownerDocument.defaultView;
    previousFocus.current = null;
    const target =
      previous instanceof (view?.HTMLElement ?? HTMLElement) && previous.isConnected
        ? previous
        : surface?.querySelector<HTMLElement>("[tabindex]");
    target?.focus({ preventScroll: true });
  };

  const registerFind = (panel: HTMLDivElement | null) => {
    if (!panel) return;
    const document = panel.ownerDocument;
    return registerCommands(
      {
        "preview.find": (event) => {
          if (panel.getClientRects().length === 0) return false;
          event.preventDefault();
          event.stopPropagation();
          if (!findBarRef.current?.contains(document.activeElement))
            previousFocus.current = document.activeElement;
          setSession((current) => current ?? createFileSearch(props, surface, ""));
          inputRef.current?.focus({ preventScroll: true });
          inputRef.current?.select();
        },
      },
      {
        capture: true,
        ...(document.defaultView ? { view: document.defaultView } : {}),
        context: () => ({ previewFocus: true }),
        when: () => {
          const focused = document.activeElement;
          const host = panel.closest('[role="dialog"], [data-preview-panel-mode]');
          return (
            host?.contains(focused) === true &&
            focused?.closest("[data-file-browser-panel]") == null
          );
        },
      },
    );
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!session || event.key !== "Escape" || event.defaultPrevented) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      !(event.target instanceof (event.currentTarget.ownerDocument.defaultView?.Node ?? Node)) ||
      !event.currentTarget.contains(event.target)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    closeFind();
  };

  const counting = loading || (props.rowText !== undefined && search.indexed === null);
  let total = 0;
  let activeIndex = 0;
  if (searching) {
    for (let row = 0; row < rowCount; row++) {
      const count = findCountAt(search, row);
      if (search.active && row < search.active.row) activeIndex += count;
      total += count;
    }
    activeIndex += search.active?.occurrence ?? 0;
  }
  const cannotStep = !query || counting || total === 0;
  const label = "Find in file";

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={handleKeyDown}
      ref={registerFind}
    >
      {session ? (
        <div ref={findBarRef} className="flex shrink-0 justify-end px-3 pt-2">
          <InputGroup
            variant="popover"
            size="lg"
            role="search"
            aria-label={label}
            className="w-full max-w-80"
          >
            <InputGroupInput
              ref={inputRef}
              autoFocus
              size="sm"
              type="text"
              role="searchbox"
              aria-label={label}
              placeholder={label}
              maxLength={200}
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(event) => {
                setSession(createFileSearch(props, surface, event.target.value));
              }}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229
                ) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (!cannotStep) session.step(event.shiftKey ? -1 : 1);
              }}
            />
            <InputGroupAddon align="inline-end" inset="pill">
              {query ? (
                <span
                  role="status"
                  className={cn(
                    "min-w-10 text-center text-xs tabular-nums",
                    cannotStep && !counting ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {counting ? "Searching…" : formatThreadFindCount(activeIndex, total)}
                </span>
              ) : null}
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Previous match"
                disabled={cannotStep}
                onClick={() => session.step(-1)}
              >
                <ChevronUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Next match"
                disabled={cannotStep}
                onClick={() => session.step(1)}
              >
                <ChevronDownIcon />
              </Button>
              <Button size="icon-xs" variant="ghost" aria-label="Close find" onClick={closeFind}>
                <XIcon />
              </Button>
            </InputGroupAddon>
          </InputGroup>
        </div>
      ) : null}
      <div
        ref={setSurface}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-file-find-highlights={searching ? "" : undefined}
      >
        <MarkdownFindContext value={searching}>{props.children}</MarkdownFindContext>
      </div>
    </div>
  );
}
