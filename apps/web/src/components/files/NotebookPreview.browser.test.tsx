import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import NotebookPreview from "./NotebookPreview";

it("keeps an output's reserved height until its document reports its natural height [control:int-notebook-reserve]", async () => {
  const container = document.createElement("div");
  using cleanup = new DisposableStack();
  const firstMount = new Promise<{ reserved: number; mounted: number }>((resolve) => {
    let reserved: number | undefined;
    const observer = new MutationObserver(() => {
      const row = container.querySelector<HTMLElement>('[data-notebook-output="0-0"]');
      if (!row) return;
      if (!row.querySelector("iframe")) {
        reserved = row.getBoundingClientRect().height;
      } else if (reserved !== undefined) {
        resolve({ reserved, mounted: row.getBoundingClientRect().height });
      }
    });
    cleanup.defer(() => observer.disconnect());
    observer.observe(container, { childList: true, subtree: true });
  });
  await using _screen = await render(
    <div style={{ display: "flex", height: 400, width: 600 }}>
      <NotebookPreview
        notebook={{
          type: "notebook",
          language: "python",
          cells: [
            {
              kind: "code",
              source: "",
              outputs: [{ kind: "html", text: "<div>Saved output</div>" }],
            },
          ],
        }}
      />
    </div>,
    { container },
  );
  const heights = await firstMount;
  expect(heights.mounted).toBeGreaterThanOrEqual(heights.reserved);
  const frame = container.querySelector("iframe");
  if (!frame) throw new Error("Saved output did not mount");
  await vi.waitFor(() => {
    const body = frame.contentDocument?.body;
    expect(body?.textContent).toBe("Saved output");
    if (!body) throw new Error("Saved output document did not load");
    expect(frame.clientHeight).toBe(Math.ceil(body.getBoundingClientRect().height));
    expect(frame.clientHeight).toBeLessThan(heights.reserved);
  });
});
