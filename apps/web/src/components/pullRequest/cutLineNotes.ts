import { cutLineNoteStart } from "@cocode/shared/diffCutLines";

const HIGHLIGHT_NAME = "cocode-cut-line-note";

export const CUT_LINES_CSS = `
::highlight(${HIGHLIGHT_NAME}) {
  color: var(--color-warning-foreground);
  background-color: color-mix(in srgb, var(--color-warning) 18%, transparent);
}
:host([data-cut-lines]) :is([data-expand-button], [data-expand-all-button]) {
  display: none;
}`;

export function markCutLineNotes(fileContainer: HTMLElement): (() => void) | undefined {
  const root = fileContainer.shadowRoot;
  if (root === null || typeof Highlight === "undefined" || !CSS.highlights) return undefined;
  const highlight = CSS.highlights.get(HIGHLIGHT_NAME) ?? new Highlight();
  if (!CSS.highlights.has(HIGHLIGHT_NAME)) {
    CSS.highlights.set(HIGHLIGHT_NAME, highlight);
  }
  const marked: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
    const value = text.nodeValue ?? "";
    const noteStart = cutLineNoteStart(value);
    if (noteStart === null) continue;
    const range = new Range();
    range.setStart(text, noteStart);
    range.setEnd(text, value.length);
    highlight.add(range);
    marked.push(range);
  }
  return () => {
    for (const range of marked) highlight.delete(range);
  };
}
