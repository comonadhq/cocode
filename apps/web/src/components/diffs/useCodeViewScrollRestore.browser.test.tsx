import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { createCodeViewScrollRestore } from "./useCodeViewScrollRestore";

it("[control:sync-fix-50688-line] restores the visible line when earlier review threads change height", async () => {
  await using screen = await render(
    <div data-testid="file" style={{ width: 200, height: 180, paddingTop: 32 }} />,
  );
  const element = screen.getByTestId("file").element();
  if (!(element instanceof HTMLElement)) throw new Error("Missing file element");
  const shadow = element.attachShadow({ mode: "open" });
  const line = document.createElement("div");
  line.style.height = "24px";
  line.setAttribute("data-line", "18");
  line.setAttribute("data-line-type", "change-addition");
  shadow.appendChild(line);
  expect(line.getBoundingClientRect().top - element.getBoundingClientRect().top).toBe(32);
  const viewer = {
    getHeight: () => 180,
    getScrollHeight: () => 2000,
    getContainerElement: () => element,
    getScrollTop: () => 644,
    getTopForItem: () => 120,
    getRenderedItems: () => [{ id: "notes.txt", element }],
  };
  const first = createCodeViewScrollRestore();
  first.update("notes", true, null);
  first.attach({ getInstance: () => viewer, scrollTo: vi.fn() });
  first.onScroll(644, viewer);
  first.attach(null);
  const second = createCodeViewScrollRestore();
  const scrollTo = vi.fn();
  second.update("notes", true, null);
  second.attach({ getInstance: () => ({ ...viewer, getScrollHeight: () => 2160 }), scrollTo });
  expect(scrollTo.mock.calls).toEqual([
    [{ type: "line", id: "notes.txt", lineNumber: 18, side: "additions", align: "start" }],
  ]);
});
