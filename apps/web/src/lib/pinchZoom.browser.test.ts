import { expect, it } from "vite-plus/test";
import "../index.css";
import { render } from "../../test/render";

it("[control:sync-fix-52630] releases scroll containment only while the document is pinch zoomed", async () => {
  await using screen = await render(null);
  const root = document.createElement("div");
  root.id = "root";
  const pane = document.createElement("div");
  pane.className = "overscroll-contain";
  root.append(pane);
  screen.container.append(root);
  const read = () => getComputedStyle(pane).overscrollBehavior;
  const before = read();
  document.documentElement.toggleAttribute("data-pinch-zoomed", true);
  const zoomed = read();
  document.documentElement.toggleAttribute("data-pinch-zoomed", false);
  expect([before, zoomed, read()]).toEqual(["contain", "auto", "contain"]);
});
