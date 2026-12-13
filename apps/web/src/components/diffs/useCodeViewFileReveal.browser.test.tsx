import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { useCodeViewFileReveal } from "./useCodeViewFileReveal";

it("[control:sync-fix-51347] positions a loaded offscreen file without waiting for it to paint", async () => {
  const scrollTo = vi.fn();
  const instance = {};
  let collapsed = true;
  const viewer = { getInstance: () => instance, getItem: () => ({ collapsed }), scrollTo };
  function Viewer() {
    const reveal = useCodeViewFileReveal();
    return (
      <button
        onClick={() => {
          reveal.attach(viewer);
          reveal.request("offscreen");
        }}
      >
        Reveal
      </button>
    );
  }
  await using screen = await render(<Viewer />);
  await screen.getByRole("button", { name: "Reveal" }).click();
  expect(scrollTo).not.toHaveBeenCalled();
  collapsed = false;
  await act(() => screen.rerender(<Viewer />));
  await act(() => screen.rerender(<Viewer />));
  expect(scrollTo.mock.calls).toEqual([[{ type: "item", id: "offscreen", align: "start" }]]);
});
