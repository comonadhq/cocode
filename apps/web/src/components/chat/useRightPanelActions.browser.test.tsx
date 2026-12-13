import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { readThreadPreviewState } from "../../previewStateStore";
import { useDeviceState } from "../../state/device";
import { selectActiveRightPanel, useRightPanelStore } from "../../rightPanelStore";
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
  return <button onClick={() => actions.shortcuts["diff.toggle"]()}>Toggle diff</button>;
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
