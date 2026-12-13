import { createElement } from "react";
import { expect, it, vi } from "vite-plus/test";
import JSZip from "jszip";
import "~/index.css";
import { act, render } from "../../../../test/render";
import Spreadsheet from "./Spreadsheet";

async function sampleSheet() {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Example</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1:Z60" r:id="rId1"/></hyperlinks></worksheet>',
  );
  archive.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>',
  );
  const bytes = await archive.generateAsync({ type: "arraybuffer" });
  const container = document.createElement("div");
  Object.assign(container.style, { display: "flex", width: "500px", height: "300px" });
  return { bytes, container };
}
it("[control:sync-fix-53063] only a plain click inside the cells follows a hyperlink", async () => {
  const { bytes, container } = await sampleSheet();
  await using screen = await render(
    createElement(Spreadsheet, {
      bytes,
      view: { digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } },
      onDetails: vi.fn(),
      onError: vi.fn(),
    }),
    { container },
  );
  const summary = screen.getByRole("grid", { name: "Summary" });
  await expect.element(summary).toBeVisible();
  const root = summary.element();
  const canvas = root.querySelector("canvas")!;
  await vi.waitFor(() => {
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeGreaterThan(0);
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeLessThan(255);
  });
  // Synthetic pointer events have no browser pointer to capture.
  using _capture = vi.spyOn(root, "setPointerCapture").mockImplementation(() => {});
  using _release = vi.spyOn(root, "releasePointerCapture").mockImplementation(() => {});
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  const rect = canvas.getBoundingClientRect();
  const click = (clientX: number, clientY: number, shiftKey = false) =>
    act(() => {
      const init = { bubbles: true, pointerId: 1, button: 0, clientX, clientY, shiftKey };
      root.dispatchEvent(new PointerEvent("pointerdown", init));
      root.dispatchEvent(new PointerEvent("pointerup", init));
    });

  await click(rect.left + 76, rect.top + 30, true);
  expect(open).not.toHaveBeenCalled();

  await click(rect.left + root.clientWidth - 5, rect.top + 30);
  expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");

  await click(rect.left + root.clientWidth + 3, rect.top + 30);
  await click(rect.left + 76, rect.top + root.clientHeight + 3);
  expect(open).toHaveBeenCalledTimes(1);
});
it("[control:sync-fix-52431] copies selected spreadsheet cells with Ctrl+C without the async clipboard", async () => {
  const { bytes, container } = await sampleSheet();
  await using screen = await render(
    createElement(Spreadsheet, {
      bytes,
      view: { digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } },
      onDetails: vi.fn(),
      onError: vi.fn(),
    }),
    { container },
  );
  const summary = screen.getByRole("grid", { name: "Summary" });
  await expect.element(summary).toBeVisible();
  const root = summary.element();
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  using _restore = {
    [Symbol.dispose]() {
      if (previous) Object.defineProperty(navigator, "clipboard", previous);
      else Reflect.deleteProperty(navigator, "clipboard");
    },
  };
  const copied: string[] = [];
  using _copy = vi.spyOn(document, "execCommand").mockImplementation((command) => {
    const input = document.activeElement;
    if (command !== "copy" || !(input instanceof HTMLTextAreaElement)) return false;
    copied.push(input.value.slice(input.selectionStart, input.selectionEnd));
    return true;
  });

  const key = new KeyboardEvent("keydown", {
    ctrlKey: true,
    key: "c",
    bubbles: true,
    cancelable: true,
  });
  root.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(copied).toEqual(["Example"]));
});
