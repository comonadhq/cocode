import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it, vi } from "vite-plus/test";

import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { createRef } from "react";
import { useThreadFindNavigation } from "./useThreadFindNavigation";
import { render } from "../../../test/render";

import {
  collectFindRuns,
  findRunRange,
  collectThreadFindRanges,
  useThreadFindHighlights,
} from "./threadFindHighlights";

function row(html: string) {
  const container = document.createElement("div");
  container.innerHTML = `<div data-timeline-row-id="row"><div data-thread-find-text>${html}</div></div>`;
  return container;
}

describe("collectThreadFindRanges", () => {
  it("finds matches split across inline token spans, in order", () => {
    const container = row(
      "<pre><code><span>con</span><span>st</span> a = <span>c</span>onst; const</code></pre>",
    );
    const ranges = collectThreadFindRanges(container, "const");
    expect(ranges.map((match) => [match.occurrence, match.range.toString()])).toEqual([
      [0, "const"],
      [1, "const"],
      [2, "const"],
    ]);
  });

  it("highlights the matched text after a CRLF line break in a text node", () => {
    const container = row('<span class="whitespace-pre-wrap"></span>');
    // React sets text directly, so the CRLF reaches the DOM as two code units.
    requirePresent(container.querySelector("span")).textContent = "first\r\nneedle";
    expect(
      collectThreadFindRanges(container, "needle").map((match) => match.range.toString()),
    ).toEqual(["needle"]);
    expect(
      collectThreadFindRanges(container, "first needle").map((match) => match.range.toString()),
    ).toEqual(["first\r\nneedle"]);
  });
});

it("reads collapsed spaces as shown for file find and highlights the original text", () => {
  using page = mountTimeline(
    '<p>The release  checklist <b> is</b>\n  ready.</p><p style="white-space: pre-wrap">a  b</p>',
  );
  const runs = collectFindRuns(page.container, "file");
  expect(runs.map((run) => run.text)).toEqual(["The release checklist is ready.", "a  b"]);
  expect(findRunRange(requirePresent(runs[0]), 4, 26)?.toString()).toBe(
    "release  checklist  is\n  ready",
  );
});

it("[control:sync-markdown-52381] excludes the hidden heading from mounted file matches", () => {
  const container = row('<h2 class="sr-only">Footnotes</h2><p>Footnotes live here.</p>');
  expect(collectFindRuns(container, "file").map((run) => run.text)).toEqual([
    "Footnotes live here.",
  ]);
});

function Highlights(props: Parameters<typeof useThreadFindHighlights>[0]) {
  useThreadFindHighlights(props);
  return null;
}

function mountTimeline(html: string) {
  const container = document.createElement("div");
  container.style.cssText = "height: 200px; width: 300px; overflow: auto";
  container.innerHTML = html;
  document.body.append(container);
  return { container, [Symbol.dispose]: () => container.remove() };
}

const painted = () =>
  [...(CSS.highlights.get("cocode-thread-find") ?? [])].filter(
    (range): range is Range => range instanceof Range,
  );
const paintedIn = (element: Element) =>
  painted().filter((range) => element.contains(range.startContainer)).length;

it("[control:quality-window] paints nearby and active matches in a large row", async () => {
  const count = 200_000;
  const onActiveRange = vi.fn<(range: Range | null) => void>();
  using timeline = mountTimeline(
    `<div data-timeline-row-id="row"><div data-thread-find-text>${"e x".repeat(count)}</div></div>`,
  );
  await using _screen = await render(
    <Highlights
      container={timeline.container}
      query="e"
      activeRowId="row"
      activeOccurrence={count - 1}
      navigationId={0}
      onActiveRange={onActiveRange}
    />,
  );
  const visible = painted();
  expect(visible.length).toBeGreaterThan(0);
  expect(visible.length).toBeLessThan(5_000);
  expect(Math.max(...visible.map((range) => range.startOffset))).toBeLessThan(count);
  expect(CSS.highlights.get("cocode-thread-find-active")?.size).toBe(1);
  expect(onActiveRange.mock.lastCall?.[0]?.startOffset).toBe((count - 1) * 3);

  timeline.container.scrollTop = timeline.container.scrollHeight;
  await vi.waitFor(() =>
    expect(Math.max(...painted().map((range) => range.startOffset))).toBe((count - 2) * 3),
  );
  expect(painted().length).toBeLessThan(5_000);
});

it("paints every match near the viewport when cells lay text out in a different order than the DOM", async () => {
  using timeline = mountTimeline(
    `<div data-timeline-row-id="row"><div data-thread-find-text><table style="width: 100%"><tr>
       <td style="vertical-align: top">${"e x ".repeat(5_000)}</td>
       <td style="vertical-align: top">${"e x ".repeat(5_000)}</td>
     </tr></table></div></div>`,
  );
  const cells = [...timeline.container.querySelectorAll("td")];
  const ranges = collectThreadFindRanges(timeline.container, "e");
  const key = (range: Range) =>
    `${cells.findIndex((cell) => cell.contains(range.startContainer))}:${range.startOffset}`;
  const missing = () => {
    const viewport = timeline.container.getBoundingClientRect();
    const [top, bottom] = [viewport.top - viewport.height, viewport.bottom + viewport.height];
    const shown = new Set(painted().map(key));
    return ranges.filter(({ range }) => {
      const rect = range.getBoundingClientRect();
      return rect.bottom >= top && rect.top <= bottom && !shown.has(key(range));
    }).length;
  };
  await using _screen = await render(
    <Highlights
      container={timeline.container}
      query="e"
      activeRowId={null}
      activeOccurrence={0}
      navigationId={0}
      onActiveRange={() => {}}
    />,
  );
  expect(missing()).toBe(0);

  timeline.container.scrollTop = 1_000;
  await vi.waitFor(() => expect(missing()).toBe(0));
  expect(painted().length).toBeLessThan(ranges.length / 2);
});

it("skips a hidden block's matches without measuring each one", async () => {
  using timeline = mountTimeline(
    `<div data-timeline-row-id="row"><div data-thread-find-text>
       <div style="display: none">${"e x ".repeat(10_000)}</div><p>e</p>
     </div></div>`,
  );
  const visible = timeline.container.querySelector("p");
  if (visible === null) throw new Error("Missing visible fixture paragraph");
  using measure = vi.spyOn(Range.prototype, "getBoundingClientRect");
  await using _screen = await render(
    <Highlights
      container={timeline.container}
      query="e"
      activeRowId={null}
      activeOccurrence={0}
      navigationId={0}
      onActiveRange={() => {}}
    />,
  );
  expect([painted().length, paintedIn(visible)]).toEqual([1, 1]);
  expect(measure.mock.calls.length).toBeLessThan(100);
});

it("registers a row's matches only while it is near the viewport, and again after its text changes", async () => {
  using timeline = mountTimeline(
    `<div data-timeline-row-id="near"><div data-thread-find-text>e e e</div></div>
     <div style="height: 5000px"></div>
     <div data-timeline-row-id="far"><div data-thread-find-text>e e</div></div>`,
  );
  const [near, far] = [...timeline.container.querySelectorAll("[data-thread-find-text]")];
  if (!near || !far) throw new Error("Missing viewport cells");
  const onActiveRange = vi.fn<(range: Range | null) => void>();
  await using _screen = await render(
    <Highlights
      container={timeline.container}
      query="e"
      activeRowId="far"
      activeOccurrence={1}
      navigationId={0}
      onActiveRange={onActiveRange}
    />,
  );
  expect([paintedIn(near), paintedIn(far)]).toEqual([3, 0]);
  expect(CSS.highlights.get("cocode-thread-find-active")?.size).toBe(1);
  expect(far.contains(onActiveRange.mock.lastCall?.[0]?.startContainer ?? null)).toBe(true);

  near.append(" e");
  await vi.waitFor(() => expect(paintedIn(near)).toBe(4));

  timeline.container.scrollTop = timeline.container.scrollHeight;
  await vi.waitFor(() => expect([paintedIn(near), paintedIn(far)]).toEqual([0, 1]));
});

it("paints a row's matches once the hidden wrapper around it is revealed", async () => {
  using timeline = mountTimeline(
    `<div id="wrap" hidden><div data-timeline-row-id="row"><div data-thread-find-text>e e</div></div></div>`,
  );
  const text = timeline.container.querySelector("[data-thread-find-text]");
  const wrap = timeline.container.querySelector("#wrap");
  if (!text || !wrap) throw new Error("Missing hidden viewport fixture");
  await using _screen = await render(
    <Highlights
      container={timeline.container}
      query="e"
      activeRowId={null}
      activeOccurrence={0}
      navigationId={0}
      onActiveRange={() => {}}
    />,
  );
  expect(paintedIn(text)).toBe(0);

  wrap.removeAttribute("hidden");
  await vi.waitFor(() => expect(paintedIn(text)).toBe(2));
});

it("[control:sync-find-52381-dom] omits the hidden footnote heading from thread matches", () => {
  const container = row('<p>Release notes</p><h2 class="sr-only">Footnotes</h2><p>More notes</p>');
  expect(
    collectThreadFindRanges(container, "notes").map(({ occurrence, range }) => [
      occurrence,
      range.toString(),
      range.startContainer.parentElement?.tagName,
    ]),
  ).toEqual([
    [0, "notes", "P"],
    [1, "notes", "P"],
  ]);
});

it("[control:sync-find-51477-dom] preserves the full range of repeated spaces in a search snippet", () => {
  const container = row('<span class="whitespace-pre-wrap">Please deploy  Café today</span>');
  expect(
    collectThreadFindRanges(container, "deploy Café").map(({ range }) => range.toString()),
  ).toEqual(["deploy  Café"]);
});

it("[control:sync-fix-53233] respects a manual collapse until Find navigates again", async () => {
  using timeline = mountTimeline(
    `<div data-timeline-row-id="row"><div hidden="until-found"><div data-thread-find-text>needle needle</div></div></div>`,
  );
  const fold = requirePresent(timeline.container.querySelector("[hidden]"));
  let reveals = 0;
  fold.addEventListener("beforematch", () => {
    reveals++;
    fold.removeAttribute("hidden");
  });
  const onActiveRange = vi.fn<(range: Range | null) => void>();
  const highlights = (navigationId: number, activeOccurrence: number) => (
    <Highlights
      container={timeline.container}
      query="needle"
      activeRowId="row"
      activeOccurrence={activeOccurrence}
      navigationId={navigationId}
      onActiveRange={onActiveRange}
    />
  );
  const shown = (start = 0) =>
    vi.waitFor(() => expect(onActiveRange.mock.lastCall?.[0]?.startOffset).toBe(start));
  const collapseStays = async () => {
    const calls = onActiveRange.mock.calls.length;
    fold.setAttribute("hidden", "until-found");
    await vi.waitFor(() => expect(onActiveRange.mock.calls.length).toBeGreaterThan(calls));
    expect(fold.hasAttribute("hidden")).toBe(true);
  };
  await using screen = await render(highlights(0, 0));
  await shown();
  await collapseStays();

  await screen.rerender(highlights(1, 1));
  await shown(7);
  await screen.rerender(highlights(2, 0));
  await shown();
  await collapseStays();

  await screen.rerender(highlights(3, 0));
  await shown();
  expect(reveals).toBe(3);
});

it("[control:sync-fix-52499] aligns the top of a tall match above the composer", async () => {
  using page = mountTimeline(
    '<div data-timeline-row-id="reply" style="padding-top:24px"><div data-thread-find-text style="font-size:84px">Hit</div></div>',
  );
  const listRef = createRef<LegendListRef>();
  await using _list = await render(
    <LegendList ref={listRef} data={["item"]} renderItem={({ item }) => <div>{item}</div>} />,
  );
  const list = requirePresent(listRef.current);
  using _position = vi.spyOn(list, "scrollToIndex").mockResolvedValue(undefined);
  using scroll = vi.spyOn(list, "scrollToOffset").mockResolvedValue(undefined);
  const range = requirePresent(
    collectThreadFindRanges(page.container, "Hit")[0],
  ).range.getBoundingClientRect();
  const viewport = page.container.getBoundingClientRect();
  const inset = 150;
  expect(range.height).toBeGreaterThan(viewport.height - inset);
  const expected = list.getState().scroll + range.top - viewport.top;
  function Find() {
    useThreadFindNavigation({
      container: page.container,
      query: "Hit",
      match: { entryId: "reply", occurrence: 0, runId: null },
      navigationId: 1,
      rowIndex: 0,
      entries: [{ id: "reply" }],
      listRef,
      contentInsetEndAdjustment: inset,
      listReady: true,
    });
    return null;
  }
  await using _screen = await render(<Find />);
  await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(scroll.mock.calls).toEqual([[{ offset: expected, animated: false }]]);
});
