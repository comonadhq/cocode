import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../test/render";
import { commitBrowserViewportChange } from "./browserViewportActions";
import { useBrowserViewportResize } from "./useBrowserViewportResize";
vi.mock("./browserViewportActions", () => ({ commitBrowserViewportChange: vi.fn() }));
const target = {
  threadRef: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") },
  tabId: "tab",
  runtimeTabId: "runtime",
};
function Resizer({ width }: { width: number }) {
  const { effectiveViewport, handleResizeKeyDown } = useBrowserViewportResize({
    target,
    viewport: { _tag: "freeform", width, height: 400 },
    zoomFactor: 1,
    containerSize: { width: 1000, height: 800 },
    deviceToolbarVisible: false,
    aspectRatio: null,
  });
  return (
    <button type="button" onKeyDown={(event) => handleResizeKeyDown("east", event)}>
      {effectiveViewport._tag === "freeform" ? effectiveViewport.width : "fill"}
    </button>
  );
}
it("[control:sync-fix-51342] commits a second arrow edit across the earlier acknowledgement but cancels it on external changes", async () => {
  const first = Promise.withResolvers<void>();
  const commit = vi
    .mocked(commitBrowserViewportChange)
    .mockReset()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(undefined);
  await using screen = await render(<Resizer width={500} />);
  using _timers = fakeTimers();
  const button = screen.getByRole("button").element();
  const arrow = () =>
    act(() => {
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
  const flush = () => act(() => vi.advanceTimersByTime(150));
  await arrow();
  await flush();
  expect(commit).toHaveBeenCalledWith(target, { _tag: "freeform", width: 510, height: 400 });
  await arrow();
  await screen.rerender(<Resizer width={510} />);
  await act(async () => {
    first.resolve();
    await first.promise;
  });
  expect(button.textContent).toBe("520");
  await flush();
  expect(commit).toHaveBeenNthCalledWith(2, target, { _tag: "freeform", width: 520, height: 400 });
  await arrow();
  await screen.rerender(<Resizer width={640} />);
  await flush();
  expect(commit).toHaveBeenCalledTimes(2);
  expect(button.textContent).toBe("640");
});
