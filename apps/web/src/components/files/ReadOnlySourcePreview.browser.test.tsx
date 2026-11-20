import type { ReactNode } from "react";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";

import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";

vi.mock(import("~/components/DiffWorkerPoolProvider"), () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

import ReadOnlySourcePreview from "./ReadOnlySourcePreview";

const LINE_COUNT = 301;
const text = `${Array.from({ length: LINE_COUNT }, (_, index) => `line ${index + 1}`).join("\n")}\n`;

// The browser ignores a copy event's data unless the event is cancelled, and copies the selection itself.
function copiedText(target: Element) {
  const clipboardData = new DataTransfer();
  const handled = !target.dispatchEvent(
    new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true, composed: true }),
  );
  return handled ? clipboardData.getData("text/plain") : null;
}

async function renderPreview(contents: string, height = 400) {
  await getSyntaxHighlighterPromise("text");
  await using resources = new AsyncDisposableStack();
  const screen = resources.use(
    await render(
      <div className="flex flex-col" style={{ height }}>
        <ReadOnlySourcePreview name="notes.txt" text={contents} wordWrap={false} />
      </div>,
    ),
  );
  const root = requirePresent(screen.container.querySelector("diffs-container")?.shadowRoot);
  const scroller = requirePresent(
    screen.container.querySelector<HTMLElement>(".file-preview-virtualizer"),
  );
  const rows = () => Array.from(root.querySelectorAll<HTMLElement>("[data-line]"));
  await vi.waitFor(() => expect(rows()[0]?.textContent).toBe("line 1"));
  const firstRow = () => requirePresent(rows()[0]);
  const rowText = (line: number) =>
    requirePresent(
      rows()
        .find((row) => row.dataset.line === String(line))
        ?.querySelector("span")?.firstChild,
    );
  const setScroll = async (position: number) => {
    scroller.scrollTop = position;
    await vi.waitFor(() => {
      if (position === 0) expect(firstRow().textContent).toBe("line 1");
      else expect(firstRow().textContent).not.toBe("line 1");
    });
  };
  const mounted = resources.move();
  return {
    root,
    scroller,
    rows,
    firstRow,
    rowText,
    setScroll,
    [Symbol.asyncDispose]: () => mounted.disposeAsync(),
  };
}

describe("ReadOnlySourcePreview", () => {
  it("copies the whole file after Select All, wherever the preview is scrolled", async () => {
    await getSyntaxHighlighterPromise("text");
    await using screen = await render(
      <div className="flex h-[400px] flex-col">
        <ReadOnlySourcePreview name="notes.txt" text={text} wordWrap={false} />
      </div>,
    );
    const root = screen.container.querySelector("diffs-container")!.shadowRoot!;
    const rows = () => root.querySelectorAll("[data-line]");
    await vi.waitFor(() => expect(rows()[0]?.textContent).toBe("line 1"));
    // Only rows near the viewport are mounted, so the browser's own copy would stop there.
    expect(rows().length).toBeLessThan(LINE_COUNT);

    await userEvent.click(rows()[0]!);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    expect(copiedText(rows()[0]!)).toBe(text);

    const scroller = screen.container.querySelector(".file-preview-virtualizer")!;
    scroller.scrollTop = scroller.scrollHeight;
    await vi.waitFor(() => expect(rows()[0]?.textContent).not.toBe("line 1"));
    expect(copiedText(rows()[0]!)).toBe(text);

    document.getSelection()!.removeAllRanges();
    await userEvent.click(rows()[rows().length - 1]!);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    expect(copiedText(rows()[0]!)).toBe(text);

    const pre = root.querySelector("pre")!;
    const firstText = rows()[0]!.querySelector("span")!.firstChild!;
    const lastText = rows()[rows().length - 1]!.querySelector("span")!.firstChild!;
    document.getSelection()!.setBaseAndExtent(pre, 0, lastText, 4);
    expect(copiedText(rows()[0]!)).toBeNull();
    document.getSelection()!.setBaseAndExtent(firstText, 4, pre, pre.childNodes.length);
    expect(copiedText(rows()[0]!)).toBeNull();
  });

  it.each(["\r", "\r\n"])(
    "[control:quality-preview-selection] copies virtualized partial selections with line ending %j",
    async (ending) => {
      const contents = text.replaceAll("\n", ending);
      await using preview = await renderPreview(contents);
      const selection = requirePresent(document.getSelection());
      selection.setBaseAndExtent(preview.rowText(20), 4, preview.rowText(5), 2);
      const expected = contents.slice(
        contents.indexOf(`line 5${ending}`) + 2,
        contents.indexOf(`line 20${ending}`) + 4,
      );

      await preview.setScroll(preview.scroller.scrollHeight);
      expect(copiedText(preview.firstRow())).toBe(expected);

      await preview.setScroll(0);
      const restored = requirePresent(
        selection.getComposedRanges({ shadowRoots: [preview.root] })[0],
      );
      expect(restored.startContainer).toBe(preview.rowText(5));
      expect(restored.startOffset).toBe(2);
      expect(restored.endContainer).toBe(preview.rowText(20));
      expect(restored.endOffset).toBe(4);
      expect(selection.direction).toBe("backward");

      await preview.setScroll(preview.scroller.scrollHeight);
      const newAnchor = preview.firstRow();
      newAnchor.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
      selection.collapse(requirePresent(newAnchor.querySelector("span")?.firstChild), 0);
      expect(copiedText(newAnchor)).toBeNull();
    },
  );

  it("extends a selection with Shift+click after its anchor unmounts", async () => {
    await using preview = await renderPreview(text);
    const selection = requirePresent(document.getSelection());
    selection.collapse(preview.rowText(3), 0);
    await preview.setScroll(preview.scroller.scrollHeight);

    const lastRow = requirePresent(preview.rows().at(-1));
    await userEvent.click(requirePresent(lastRow.querySelector("span")), {
      position: { x: 1, y: 5 },
      modifiers: ["Shift"],
    });
    expect(copiedText(preview.firstRow())).toBe(
      text.slice(text.indexOf("line 3\n"), text.indexOf(`line ${lastRow.dataset.line}\n`)),
    );
  });

  it("restores and copies a partial selection whose rows stay mounted while scrolled away", async () => {
    // Short enough that rows of the selection stay mounted with the preview scrolled to the bottom.
    await using preview = await renderPreview(text.split("\n").slice(0, 163).join("\n"), 800);
    const selection = requirePresent(document.getSelection());
    selection.setBaseAndExtent(preview.rowText(5), 0, preview.rowText(20), "line 20".length);
    const selected = Array.from({ length: 16 }, (_, index) => `line ${index + 5}`).join("\n");

    await preview.setScroll(preview.scroller.scrollHeight);
    await preview.setScroll(0);

    expect(selection.toString()).toBe(selected);
    expect(copiedText(preview.firstRow()) ?? selection.toString()).toBe(selected);
  });

  it("extends a native drag as the preview autoscrolls", async () => {
    await using preview = await renderPreview(text);
    const start = requirePresent(preview.rows()[4]?.querySelector("span")).getBoundingClientRect();
    const edge = preview.scroller.getBoundingClientRect().bottom;
    const frame = window.frameElement?.getBoundingClientRect();
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: x + (frame?.left ?? 0),
        y: y + (frame?.top ?? 0),
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    await mouse("mousePressed", start.left + 1, start.top + 5);
    try {
      await mouse("mouseMoved", start.left + 30, edge - 5);
      await mouse("mouseMoved", start.left + 30, edge + 60);
      await vi.waitFor(() => expect(preview.firstRow().textContent).not.toBe("line 1"));
    } finally {
      await mouse("mouseReleased", start.left + 30, edge + 60);
    }

    const copied = requirePresent(copiedText(preview.firstRow()));
    const from = text.indexOf("line 5\n");
    expect(copied).toBe(text.slice(from, from + copied.length));
    const lastSelectedLine = 4 + copied.split("\n").length;
    expect(lastSelectedLine).toBeGreaterThan(50);
    expect(lastSelectedLine).toBeLessThan(Number(preview.rows().at(-1)?.dataset.line));
  });
});
