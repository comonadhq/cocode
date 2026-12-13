import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { createThreadWindow } from "../../test/threadWindow";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";
import { useMediaQuery } from "./useMediaQuery";

function PanelLayout({ name }: { name: string }) {
  const sheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  return <output aria-label={name}>{sheet ? "sheet" : "inline"}</output>;
}

it("[control:sync-popout-51939-a4914d] follows the width of each thread window when the right panel changes layout", async () => {
  using stack = new DisposableStack();
  const left = createThreadWindow(stack);
  const right = createThreadWindow(stack);
  left.frame.width = "980";
  right.frame.width = "981";
  await using screen = await render(
    <>
      <OwnerWindowContext value={left.view}>
        <PanelLayout name="First thread" />
      </OwnerWindowContext>
      <OwnerWindowContext value={right.view}>
        <PanelLayout name="Second thread" />
      </OwnerWindowContext>
    </>,
  );
  const first = screen.getByLabelText("First thread");
  const second = screen.getByLabelText("Second thread");
  await expect.element(first).toHaveTextContent("sheet");
  await expect.element(second).toHaveTextContent("inline");
  left.frame.width = "1200";
  await expect.element(first).toHaveTextContent("inline");
  right.frame.width = "750";
  await expect.element(second).toHaveTextContent("sheet");
  await expect.element(first).toHaveTextContent("inline");
});
