import { dispatchPreviewAction } from "../preview/previewActionBus";
import { useDiffPanelStore } from "../../diffPanelStore";
import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ThreadId, TurnItemId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  resetPreviewStateForTests,
  setActivePreviewTab,
} from "../../previewStateStore";
import { useDeviceState } from "../../state/device";
import {
  selectActiveRightPanelSurface,
  selectActiveRightPanel,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useRightPanelActions } from "./useRightPanelActions";

const ref = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("thread"));

function Panel({
  open,
  available,
  report,
}: {
  open: boolean;
  available: boolean;
  report: () => void;
}) {
  const actions = useRightPanelActions({
    activeThreadRef: ref,
    activeProject: null,
    activeRightPanelSurface: null,
    activePreviewState: readThreadPreviewState(ref),
    deviceState: useDeviceState(null).state,
    deviceStateLoaded: false,
    pullRequestPanelTarget: null,
    threadPanelPresentation: "inline",
    isServerThread: true,
    embedded: false,
    diffAvailable: available,
    browserAvailable: true,
    canOperatePreview: true,
    diffOpen: open,
    previewPanelOpen: false,
    rightPanelOpen: open,
    canMaximizeRightPanel: false,
    rightPanelMaximized: false,
    supportsPullRequests: false,
    pullRequestsSurfaceAvailable: false,
    subagentsSurfaceAvailable: false,
    gitCwd: null,
    activeProjectCwd: null,
    onDiffPanelOpen: report,
  });
  return (
    <>
      <button onClick={() => actions.shortcuts["diff.toggle"]()}>Toggle diff</button>
      <button type="button" onClick={() => actions.copyRightPanelFilePathStable("src/demo.ts")}>
        Copy path
      </button>
    </>
  );
}

function activePanel() {
  return selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, ref);
}

it("[control:sync-fix-52359] ignores a diff shortcut without a repository or a retained diff", async () => {
  useRightPanelStore.setState({ byThreadKey: {} });
  const report = vi.fn();
  await using screen = await render(<Panel available={false} open={false} report={report} />);
  const toggle = screen.getByRole("button", { name: "Toggle diff" });
  await toggle.click();
  expect(activePanel()).toBeNull();
  expect(report).not.toHaveBeenCalled();
  await screen.rerender(<Panel available open={false} report={report} />);
  await toggle.click();
  expect(activePanel()).toBe("diff");
  expect(report).toHaveBeenCalledOnce();
});

it("[control:sync-fix-52915] closes a stale Git diff and reopens only a retained tool diff", async () => {
  useRightPanelStore.setState({ byThreadKey: {} });
  useDiffPanelStore.setState({ byThreadKey: {} });
  useRightPanelStore.getState().open(ref, "diff");
  const report = vi.fn();
  await using screen = await render(<Panel available={false} open report={report} />);
  const toggle = screen.getByRole("button", { name: "Toggle diff" });
  await toggle.click();
  expect(activePanel()).toBeNull();
  await screen.rerender(<Panel available={false} open={false} report={report} />);
  await toggle.click();
  expect(activePanel()).toBeNull();
  expect(report).not.toHaveBeenCalled();
  useDiffPanelStore.getState().selectToolCall(ref, {
    threadId: ref.threadId,
    itemId: TurnItemId.make("tool"),
    revision: "v1",
  });
  await toggle.click();
  expect(activePanel()).toBe("diff");
  expect(report).toHaveBeenCalledOnce();
});

it("[control:sync-fix-53257-panel] reopens the selected tab when a hidden session has focus", async () => {
  useRightPanelStore.setState({ byThreadKey: {} });
  resetPreviewStateForTests();
  using _cleanup = { [Symbol.dispose]: resetPreviewStateForTests };
  for (const tabId of ["visible", "other", "agent"]) {
    applyPreviewServerSnapshot(ref, {
      threadId: ref.threadId,
      tabId,
      runtime: "server",
      reveal: tabId !== "agent",
      navStatus: { _tag: "Loading", url: "https://example.org/", title: "" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  }
  useRightPanelStore.getState().openBrowser(ref, "visible");
  useRightPanelStore.getState().close(ref);
  setActivePreviewTab(ref, "agent");
  await using _screen = await render(<Panel open={false} available={false} report={vi.fn()} />);
  dispatchPreviewAction("toggle-panel");
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref),
  ).toMatchObject({ kind: "preview", resourceId: "visible" });
});
it("[control:sync-fix-52314] copies the selected file path without the async clipboard and returns focus", async () => {
  await using screen = await render(<Panel available open report={vi.fn()} />);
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

  const button = screen.getByRole("button", { name: "Copy path" });
  await button.click();
  expect(copied).toEqual(["src/demo.ts"]);
  expect(document.activeElement).toBe(button.element());
});
