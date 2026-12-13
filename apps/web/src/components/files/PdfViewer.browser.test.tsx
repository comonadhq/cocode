import { expectPreviewPaging } from "../../../test/previewKeys";
import { createRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import "~/index.css";

// Vite serves the worker module through its transform with an inline source map (6.8 MB for
// a 1.3 MB file), which dominated this test under CPU contention. A blob of the raw file is the
// same code without the dev-server cost.
vi.mock(import("pdfjs-dist/build/pdf.worker.min.mjs?url"), async () => {
  const { default: source } = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
  return {
    default: URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
  };
});

const findGate = vi.hoisted(() => ({ page: 0, open: () => {}, opened: Promise.resolve() }));
vi.mock(import("./pdfDocument"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    openPdf: (bytes) => {
      const task = actual.openPdf(bytes);
      const promise = task.promise.then((document) => {
        const getPage = document.getPage.bind(document);
        document.getPage = async (number) => {
          const page = await getPage(number);
          const getTextContent = page.getTextContent.bind(page);
          page.getTextContent = async (params) => {
            if (number === findGate.page) await findGate.opened;
            return getTextContent(params);
          };
          return page;
        };
        return document;
      });
      return Object.defineProperty(task, "promise", { value: promise });
    },
  };
});

import PdfViewer, { type PdfViewState } from "./PdfViewer";
import type { SharedPdfWorker } from "./pdfDocument";

// Page 1 is a short banner whose title is drawn in two runs with a font change, so pdf.js
// splits it into two text spans. Page 2 is a letter page rotated a quarter turn.
function testPdf(
  pages: { box: string; rotate: number; text: string; annots?: string }[] = [
    {
      box: "0 0 612 140",
      rotate: 0,
      text: "BT /F1 24 Tf 30 70 Td (Quarter) Tj /F2 24 Tf (ly outlook) Tj ET",
    },
    { box: "0 0 612 792", rotate: 90, text: "BT /F1 24 Tf 30 700 Td (Budget and risks) Tj ET" },
  ],
) {
  const fonts = 3 + pages.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}] >>`,
    ...pages.flatMap(({ box, rotate, text, annots = "" }, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Rotate ${rotate}${annots && ` /Annots [${annots}]`} /Resources << /Font << /F1 ${fonts} 0 R /F2 ${fonts + 1} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    ]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let source = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([source], { type: "application/pdf" });
}

it("[control:sync-fix-50526] keeps PDF paging and finds split and rotated text after fitting the width", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Planning PDF" />, {
      container,
    });
    // The milestone is pdf.js booting its worker and parsing the document, not a frame count.
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    // Fit width follows the measured viewport, which settles once the scrollbar appears.
    await vi.waitFor(() => {
      const canvas = region.querySelector('canvas[aria-label="Page 1"]')!;
      expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
      expect(region.scrollWidth).toBe(region.clientWidth);
    });

    const find = screen.getByRole("searchbox", { name: "Find in PDF" });
    await expect.element(find).not.toBeInTheDocument();
    expectPreviewPaging(region);
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(find).toHaveFocus();
    await find.fill("quarterly outlook");
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    await vi.waitFor(() =>
      expect(
        Array.from(region.querySelectorAll(".pdf-find-match"), (span) => span.textContent),
      ).toEqual(["Quarter", "ly outlook"]),
    );

    await find.fill("budget");
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    const rotated = await vi.waitFor(() => {
      const span = Array.from(region.querySelectorAll("[data-pdf-text-layer] span")).find(
        (node) => node.textContent === "Budget and risks",
      );
      expect(span).toBeDefined();
      return span!;
    });
    // The rotated page's text runs top to bottom inside the page, so a selection lands on it.
    const textBounds = rotated.getBoundingClientRect();
    const pageBounds = rotated.closest("[data-pdf-text-layer]")!.getBoundingClientRect();
    expect(textBounds.height).toBeGreaterThan(textBounds.width);
    expect(textBounds.width).toBeGreaterThan(0);
    expect(textBounds.left).toBeGreaterThanOrEqual(pageBounds.left - 1);
    expect(textBounds.top).toBeGreaterThanOrEqual(pageBounds.top - 1);
    expect(textBounds.right).toBeLessThanOrEqual(pageBounds.right + 1);
    expect(textBounds.bottom).toBeLessThanOrEqual(pageBounds.bottom + 1);
    expect(getComputedStyle(rotated).userSelect).toBe("text");
    const range = document.createRange();
    range.selectNodeContents(rotated);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("Budget and risks");
    selection.removeAllRanges();

    await userEvent.keyboard("{Escape}");
    await expect.element(find).not.toBeInTheDocument();
    await expect.element(screen.getByRole("region", { name: "Planning PDF" })).toHaveFocus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(find).toHaveFocus();
    await expect.element(find).toHaveValue("");
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("offers to load a large remote PDF and reports an unavailable PDF separately", async () => {
  const url = "https://files.example.test/planning.pdf";
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
    async () =>
      new Response(testPdf(), {
        headers: { "content-length": String(51 * 1024 * 1024) },
      }),
  );
  const originalFetch = globalThis.fetch;
  using _fetch = stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    input === url ? fetch(input, init) : originalFetch(input, init),
  );
  await using screen = await render(
    <PdfViewer src={url} title="Remote PDF" actions={<button type="button">Save file</button>} />,
  );
  const saveFile = screen.getByRole("button", { name: "Save file", exact: true });
  await expect
    .element(screen.getByText("This file is too large to preview.", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("51.0 MB", { exact: true })).toBeVisible();
  await expect.element(saveFile).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Next page" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Zoom in" })).not.toBeInTheDocument();
  const region = screen.getByRole("region", { name: "Remote PDF" });
  (region.element() as HTMLElement).focus();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  await expect
    .element(screen.getByRole("searchbox", { name: "Find in PDF" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Load anyway" }).click();
  await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
  await expect.element(saveFile).toBeVisible();

  await screen.rerender(<PdfViewer key="local" src={url} title="Local PDF" isLocalFile />);
  await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(3);

  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await screen.rerender(<PdfViewer key="missing" src={url} title="Missing PDF" />);
  await expect
    .element(screen.getByText("This file is unavailable.", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Load anyway" })).not.toBeInTheDocument();

  fetch
    .mockResolvedValueOnce(new Response(null, { status: 413 }))
    .mockResolvedValueOnce(
      new Response(null, { headers: { "content-length": String(75 * 1024 * 1024) } }),
    );
  await screen.rerender(<PdfViewer key="probe" src={url} title="PDF with no size header" />);
  await expect.element(screen.getByText("75.0 MB", { exact: true })).toBeVisible();
  expect(fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: "HEAD" }));
});

it("starts a new pdf.js worker when Try again follows a load timeout", async () => {
  const url = URL.createObjectURL(testPdf());
  const silent = URL.createObjectURL(new Blob([""], { type: "text/javascript" }));
  const workers: Worker[] = [];
  try {
    using _worker = stubGlobal(
      "Worker",
      class extends Worker {
        constructor(...[source, options]: ConstructorParameters<typeof Worker>) {
          super(workers.length === 0 ? silent : source, options);
          workers.push(this);
        }
      },
    );
    using timers = fakeTimers();
    await using screen = await render(
      <PdfViewer src={url} title="Planning PDF" sharedWorker={createRef<SharedPdfWorker>()} />,
    );
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    await act(() => vi.advanceTimersByTime(30_000));
    await expect
      .element(screen.getByText("This PDF took too long to load. Try again."))
      .toBeVisible();
    timers[Symbol.dispose]();
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    expect(workers).toHaveLength(2);
  } finally {
    for (const worker of workers) worker.terminate();
    URL.revokeObjectURL(url);
    URL.revokeObjectURL(silent);
  }
});

it("follows a link to another page and exposes a web link", async () => {
  const url = URL.createObjectURL(
    testPdf([
      {
        box: "0 0 612 792",
        rotate: 0,
        text: "BT /F1 24 Tf 30 700 Td (See p. 2) Tj 0 -60 Td (Website) Tj ET",
        annots: [
          "<< /Type /Annot /Subtype /Link /Rect [30 690 200 730] /Border [0 0 0] /Dest [5 0 R /XYZ 0 792 0] >>",
          "<< /Type /Annot /Subtype /Link /Rect [30 630 200 670] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>",
        ].join(" "),
      },
      { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Target) Tj ET" },
    ]),
  );
  try {
    await using screen = await render(
      <div className="flex h-[300px] w-[320px]">
        <PdfViewer src={url} title="Linked PDF" />
      </div>,
    );
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    const region = screen.getByRole("region", { name: "Linked PDF" }).element();
    const web = await vi.waitFor(() => {
      const link = region.querySelector<HTMLAnchorElement>('a[href="https://example.com/"]');
      expect(link).not.toBeNull();
      return link!;
    });
    expect(getComputedStyle(web).cursor).toBe("pointer");
    const internal = await vi.waitFor(() => {
      const link = Array.from(region.querySelectorAll<HTMLAnchorElement>("a")).find(
        (anchor) => anchor !== web,
      );
      expect(link).toBeDefined();
      return link!;
    });
    internal.click();
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
  } finally {
    URL.revokeObjectURL(url);
  }
});
it.each(["wheel", "gesture"])(
  "[control:sync-fix-54041] zooms a PDF around the pointer during %s pinches across parent updates",
  async (kind) => {
    const url = URL.createObjectURL(
      testPdf([
        { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (One) Tj ET" },
        { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Two) Tj ET" },
      ]),
    );
    using _revoke = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    function Host() {
      const [view, setView] = useState<PdfViewState>({ page: 0, offset: 0, zoom: null, left: 0 });
      return <PdfViewer src={url} title="Pinch PDF" initialView={view} onViewChange={setView} />;
    }
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<Host />, { container });
    await expect.element(screen.getByText("1 / 2 pages")).toBeVisible();
    const region = screen.getByRole("region").element();
    const canvas = () => {
      const page = region.querySelector('canvas[aria-label="Page 1"]');
      if (!page) throw new Error("Missing first page");
      return page;
    };
    await vi.waitFor(() =>
      expect(canvas().getBoundingClientRect().width).toBe(region.clientWidth - 32),
    );
    const start = canvas().getBoundingClientRect();
    const clientX = start.left + start.width / 2;
    const clientY = start.top + start.height * 0.6;
    const options = { bubbles: true, cancelable: true, clientX, clientY };
    const dispatch = (event: Event) => {
      canvas().dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(dispatch(new WheelEvent("wheel", { ...options, deltaY: -12 }))).toBe(false);
    if (kind === "gesture")
      expect(
        dispatch(Object.assign(new Event("gesturestart", options), { clientX, clientY, scale: 1 })),
      ).toBe(true);
    for (let step = 1; step <= 3; step++) {
      const width = canvas().getBoundingClientRect().width;
      const pinch =
        kind === "wheel"
          ? new WheelEvent("wheel", { ...options, deltaY: -25, ctrlKey: true })
          : Object.assign(new Event("gesturechange", options), {
              clientX,
              clientY,
              scale: 1.2 ** step,
            });
      expect(dispatch(pinch)).toBe(true);
      await vi.waitFor(() => expect(canvas().getBoundingClientRect().width).toBeGreaterThan(width));
    }
    const rect = canvas().getBoundingClientRect();
    expect(Math.abs(rect.top + rect.height * 0.6 - clientY)).toBeLessThan(3);
    expect(Math.abs(rect.left + rect.width / 2 - clientX)).toBeLessThan(3);
    await expect
      .element(screen.getByRole("button", { name: "Fit width" }))
      .not.toHaveTextContent("Fit width");
  },
);
