import { useActiveNewTask } from "../../../state/active-new-task";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";

export function useWorkspaceCompose() {
  const workspace = useWorkspaceTabs();
  const activeTask = useActiveNewTask();
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  if (!workspace || activeTask !== null) return null;
  return { label: "New chat", onPress: startNewTask };
}
