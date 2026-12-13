interface Point {
  readonly node: Node;
  readonly offset: number;
}

interface SelectionOffsets {
  readonly anchor: number;
  readonly focus: number;
}

interface MountedRows {
  readonly rows: ReadonlyArray<HTMLElement>;
  readonly first: HTMLElement;
  readonly firstLine: number;
  readonly start: number;
  readonly end: number;
}

interface TextBoundary {
  readonly offset: number;
  readonly inRow: boolean;
}

interface Source {
  readonly name: string;
  readonly text: string;
  readonly cacheKey?: string | undefined;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (const ending of text.matchAll(/\r\n|\r|\n/g)) {
    starts.push(ending.index + ending[0].length);
  }
  return starts;
}

function sameRange(left: StaticRange | null, right: StaticRange | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.startContainer === right.startContainer &&
      left.startOffset === right.startOffset &&
      left.endContainer === right.endContainer &&
      left.endOffset === right.endOffset)
  );
}

function rowOf(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>("[data-line]") ?? null;
}

export class SourceSelection {
  #source: Source | undefined;
  #lineStarts: number[] | undefined;
  #offsets: SelectionOffsets | undefined;
  #press: "none" | "new" | "extend" = "none";
  #parked: { readonly range: StaticRange | null; readonly clippedByRender: boolean } | undefined;

  #use(source: Source) {
    const previous = this.#source;
    if (
      previous?.name === source.name &&
      previous.text === source.text &&
      previous.cacheKey === source.cacheKey
    )
      return;
    this.#source = source;
    this.#lineStarts = undefined;
    this.#offsets = undefined;
    this.#press = "none";
    this.#parked = undefined;
  }

  get #text() {
    return this.#source?.text ?? "";
  }

  get #starts() {
    return (this.#lineStarts ??= lineStarts(this.#text));
  }

  #lineEnd(line: number): number {
    const next = this.#starts[line + 1];
    if (next === undefined) return this.#text.length;
    return this.#text.startsWith("\r\n", next - 2) ? next - 2 : next - 1;
  }

  #lineAt(offset: number): number {
    let low = 0;
    let high = this.#starts.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      if ((this.#starts[middle] ?? this.#text.length) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  #mounted(root: ShadowRoot): MountedRows | undefined {
    const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-line]"));
    const [first] = rows;
    const last = rows.at(-1);
    if (first === undefined || last === undefined) return undefined;
    const firstLine = Number(first.dataset.line) - 1;
    const start = this.#starts[firstLine];
    if (start === undefined) return undefined;
    return { rows, first, firstLine, start, end: this.#lineEnd(Number(last.dataset.line) - 1) };
  }

  #offsetOf(point: Point, side: "start" | "end", mounted: MountedRows): TextBoundary {
    const range = point.node.ownerDocument?.createRange() ?? document.createRange();
    const row = rowOf(point.node);
    if (row !== null) {
      const line = Number(row.dataset.line) - 1;
      range.setStart(row, 0);
      range.setEnd(point.node, point.offset);
      const start = this.#starts[line] ?? this.#text.length;
      return {
        inRow: true,
        offset: Math.min(start + range.toString().length, this.#lineEnd(line)),
      };
    }
    range.setStart(point.node, point.offset);
    if (side === "start") {
      const near = mounted.rows.find((candidate) => range.comparePoint(candidate, 0) >= 0);
      return { inRow: false, offset: this.#starts[Number(near?.dataset.line) - 1] ?? mounted.end };
    }
    const near = mounted.rows.findLast(
      (candidate) => range.comparePoint(candidate, candidate.childNodes.length) <= 0,
    );
    return {
      inRow: false,
      offset: near ? this.#lineEnd(Number(near.dataset.line) - 1) : mounted.start,
    };
  }

  #pointAt(offset: number, mounted: MountedRows): Point {
    const clamped = Math.max(mounted.start, Math.min(offset, mounted.end));
    const line = this.#lineAt(clamped);
    const row = mounted.rows[line - mounted.firstLine];
    if (row === undefined) return { node: mounted.first, offset: 0 };
    let column = clamped - (this.#starts[line] ?? clamped);
    const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const length = node.nodeValue?.length ?? 0;
      if (column <= length) return { node, offset: column };
      column -= length;
    }
    return { node: row, offset: row.childNodes.length };
  }

  #read(root: ShadowRoot, afterRender: boolean): MountedRows | undefined {
    const selection = root.ownerDocument.getSelection();
    if (selection === null || typeof selection.getComposedRanges !== "function") {
      this.#offsets = undefined;
      return undefined;
    }
    const range = selection.getComposedRanges({ shadowRoots: [root] })[0] ?? null;
    const parked = this.#parked;
    if (parked?.clippedByRender) {
      if ((afterRender || this.#press === "none") && sameRange(range, parked.range))
        return this.#mounted(root);
      this.#parked = undefined;
    }
    if (
      range !== null &&
      (!root.contains(range.startContainer) || !root.contains(range.endContainer))
    ) {
      this.#offsets = undefined;
      return undefined;
    }
    if (range === null && !afterRender && this.#parked?.range !== null) {
      this.#offsets = undefined;
      return undefined;
    }
    const mounted = this.#mounted(root);
    if (mounted === undefined) return undefined;
    if (!afterRender && this.#parked !== undefined && sameRange(range, this.#parked.range))
      return mounted;
    if (range === null) return mounted;
    const start = this.#offsetOf(
      { node: range.startContainer, offset: range.startOffset },
      "start",
      mounted,
    );
    const end = this.#offsetOf(
      { node: range.endContainer, offset: range.endOffset },
      "end",
      mounted,
    );
    // Select All has boundaries outside the rows, even when the virtualizer only mounts part of the file.
    if (
      !afterRender &&
      !start.inRow &&
      !end.inRow &&
      start.offset === mounted.start &&
      end.offset === mounted.end
    ) {
      this.#offsets = { anchor: 0, focus: this.#text.length };
      return mounted;
    }
    const keeps = ({ inRow, offset }: TextBoundary, previous: number | undefined) =>
      previous !== undefined &&
      (inRow
        ? (offset === mounted.start && previous < mounted.start) ||
          (offset === mounted.end && previous > mounted.end)
        : afterRender);
    const backward = selection.direction === "backward";
    const anchor = backward ? end : start;
    const focus = backward ? start : end;
    const previousAnchor = this.#offsets?.anchor;
    const previousFocus = this.#offsets?.focus;
    const keepsAnchor = keeps(anchor, previousAnchor);
    const keepsFocus = keeps(focus, previousFocus);
    if (
      start.offset === end.offset &&
      start.inRow &&
      end.inRow &&
      (this.#press === "new" || !(keepsAnchor && keepsFocus))
    ) {
      this.#offsets = { anchor: start.offset, focus: start.offset };
      return mounted;
    }
    this.#offsets = {
      anchor: keepsAnchor ? (previousAnchor ?? anchor.offset) : anchor.offset,
      focus: keepsFocus ? (previousFocus ?? focus.offset) : focus.offset,
    };
    return mounted;
  }

  #draw(root: ShadowRoot, mounted: MountedRows | undefined) {
    this.#parked = undefined;
    if (mounted === undefined || this.#offsets === undefined) return;
    const selection = root.ownerDocument.getSelection();
    if (selection === null) return;
    const anchor = this.#pointAt(this.#offsets.anchor, mounted);
    const focus = this.#pointAt(this.#offsets.focus, mounted);
    const range = selection.getComposedRanges({ shadowRoots: [root] })[0] ?? null;
    if (this.#press !== "none" && anchor.node === focus.node && anchor.offset === focus.offset) {
      // Collapsing the browser's selection while the button is down stops Chromium's drag.
      this.#parked = { range, clippedByRender: false };
      return;
    }
    const lowest = Math.min(this.#offsets.anchor, this.#offsets.focus);
    const highest = Math.max(this.#offsets.anchor, this.#offsets.focus);
    const clippedByRender = lowest < mounted.start || highest > mounted.end;
    const backward = this.#offsets.anchor > this.#offsets.focus;
    const [start, end] = backward ? [focus, anchor] : [anchor, focus];
    if (
      range?.startContainer === start.node &&
      range.startOffset === start.offset &&
      range.endContainer === end.node &&
      range.endOffset === end.offset &&
      backward === (selection.direction === "backward")
    ) {
      if (clippedByRender) this.#parked = { range, clippedByRender };
      return;
    }
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    if (clippedByRender) {
      this.#parked = {
        range: selection.getComposedRanges({ shadowRoots: [root] })[0] ?? null,
        clippedByRender,
      };
    }
  }

  sync(root: ShadowRoot, source: Source) {
    this.#use(source);
    this.#read(root, false);
  }

  render(root: ShadowRoot, source: Source) {
    this.#use(source);
    if (this.#offsets !== undefined) this.#draw(root, this.#read(root, true));
  }

  press(extending: boolean) {
    this.#press = extending ? "extend" : "new";
    if (!extending) this.#parked = undefined;
  }

  release(root: ShadowRoot, source: Source) {
    this.#use(source);
    if (this.#press === "none") return;
    const mounted = this.#read(root, false);
    this.#press = "none";
    if (this.#offsets?.anchor === 0 && this.#offsets.focus === this.#text.length) {
      const range = root.ownerDocument
        .getSelection()
        ?.getComposedRanges({ shadowRoots: [root] })[0];
      if (range && !rowOf(range.startContainer) && !rowOf(range.endContainer)) return;
    }
    this.#draw(root, mounted);
  }

  selectedLineRange(
    root: ShadowRoot,
    source: Source,
  ): { readonly startLine: number; readonly endLine: number } | null {
    this.sync(root, source);
    if (!this.#offsets) return null;
    const start = Math.min(this.#offsets.anchor, this.#offsets.focus);
    const end = Math.max(this.#offsets.anchor, this.#offsets.focus);
    if (start === end) return null;
    const startLineIndex = this.#lineAt(start);
    let endLineIndex = this.#lineAt(end);
    if (endLineIndex > startLineIndex && end === this.#starts[endLineIndex]) {
      endLineIndex -= 1;
    }
    return {
      startLine: startLineIndex + 1,
      endLine: Math.max(startLineIndex, endLineIndex) + 1,
    };
  }

  clear() {
    this.#offsets = undefined;
    this.#parked = undefined;
    this.#press = "none";
  }

  copy(root: ShadowRoot, source: Source): string | undefined {
    this.#use(source);
    const mounted = this.#read(root, false);
    if (mounted === undefined || this.#offsets === undefined) return undefined;
    const start = Math.min(this.#offsets.anchor, this.#offsets.focus);
    const end = Math.max(this.#offsets.anchor, this.#offsets.focus);
    if (start === end) return undefined;
    const wholeFile = start === 0 && end === this.#text.length;
    if (!wholeFile && start >= mounted.start && end <= mounted.end) return undefined;
    return this.#text.slice(start, end);
  }
}
