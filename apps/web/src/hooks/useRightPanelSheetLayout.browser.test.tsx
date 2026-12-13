import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { OwnerWindowContext } from "../lib/ownerWindow";
import { act, render } from "../../test/render";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";
import { useRightPanelSheetLayout } from "./useRightPanelSheetLayout";

function Layout() {
  return <output>{useRightPanelSheetLayout() ? "sheet" : "inline"}</output>;
}

it("[control:sync-fix-52021] keeps the sheet layout while an element is fullscreen and the viewport grows", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(900, 700);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const frame = document.createElement("iframe");
  frame.width = "1400";
  document.body.append(frame);
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const other = frame.contentWindow;
  if (!other) throw new Error("Missing second window");
  let fullscreenElement: Element | null = null;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => fullscreenElement,
  });
  using _fullscreen = {
    [Symbol.dispose]: () => {
      Reflect.deleteProperty(document, "fullscreenElement");
    },
  };
  const windows = () => (
    <>
      <Layout />
      <OwnerWindowContext value={other}>
        <Layout />
      </OwnerWindowContext>
    </>
  );
  await using screen = await render(windows());
  const output = screen.getByRole("status").first();
  const second = screen.getByRole("status").last();
  await expect.element(second).toHaveTextContent("inline");
  await expect.element(output).toHaveTextContent("sheet");

  await act(() => {
    fullscreenElement = document.body;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  const query = window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const queryChanged = new Promise((resolve) =>
    query.addEventListener("change", resolve, { once: true }),
  );
  await page.viewport(1400, 900);
  await act(() => queryChanged);
  await screen.rerender(windows());
  await expect.element(second).toHaveTextContent("inline");
  expect(output.element().textContent).toBe("sheet");

  await act(() => {
    fullscreenElement = null;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  await expect.element(output).toHaveTextContent("inline");
});
