import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { ActiveNewTaskContext } from "../../../state/active-new-task";
import { useWorkspaceCompose } from "./useWorkspaceCompose";
import type { WorkspaceSearchTab } from "./workspace-tabs-state";

const workspace = vi.hoisted(() => ({
  current: vi.fn<() => { state: { selectedTab: string }; settingsOpen: boolean } | null>(),
  start: vi.fn(),
}));
vi.mock("./WorkspaceTabsContext", () => ({ useWorkspaceTabs: workspace.current }));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ startNewTask: workspace.start }),
}));

function compose(tab: WorkspaceSearchTab | null, active: { pendingKey: string | null } | null) {
  workspace.current.mockReturnValue(
    tab
      ? {
          state: { selectedTab: tab === "settings" ? "threads" : tab },
          settingsOpen: tab === "settings",
        }
      : null,
  );
  const action = vi.fn<(value: ReturnType<typeof useWorkspaceCompose>) => void>();
  function Probe() {
    action(useWorkspaceCompose());
    return null;
  }
  renderToString(
    <ActiveNewTaskContext value={active}>
      <Probe />
    </ActiveNewTaskContext>,
  );
  return action.mock.calls[0]?.[0];
}

it("[control:sync-fix-49806] starts a chat from every workspace tab and disables duplicate drafts until the flow ends", () => {
  workspace.start.mockClear();
  const tabs: readonly WorkspaceSearchTab[] = [
    "threads",
    "issues",
    "pullRequests",
    "usage",
    "workflows",
    "settings",
  ];
  for (const tab of tabs) compose(tab, null)?.onPress();
  expect(workspace.start).toHaveBeenCalledTimes(tabs.length);
  expect(compose("threads", { pendingKey: null })).toBeNull();
  expect(compose("usage", { pendingKey: "pending" })).toBeNull();
  expect(compose(null, null)).toBeNull();
  compose("settings", null)?.onPress();
  expect(workspace.start).toHaveBeenCalledTimes(tabs.length + 1);
});
