import { resolvePullRequestSearchTarget } from "@cocode/client-runtime/change-request-links";
import { EnvironmentId, ProjectId } from "@cocode/contracts";
import { Keyboard } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { withoutScratchProjectScope } from "./pullRequestList";
import { usePullRequestListControls } from "./usePullRequestListControls";

export function useOpenPullRequestReference() {
  const list = usePullRequestListControls();
  const selectDetail = useSelectWorkspaceDetail();
  return (query: string) => {
    const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
    const configs = appAtomRegistry.get(environmentServerConfigsAtom);
    const scope = withoutScratchProjectScope(list.controlsFor(list.environmentId), projects);
    const environmentId = list.environmentId ?? scope.projectEnvironmentId;
    const target = resolvePullRequestSearchTarget(query, {
      projects: projects.filter((project) => !project.isScratch),
      configLoaded: (id) => configs.has(id),
      environmentId: environmentId ? EnvironmentId.make(environmentId) : undefined,
      projectId: scope.projectId ? ProjectId.make(scope.projectId) : undefined,
    });
    if (target === null) return false;
    Keyboard.dismiss();
    selectDetail({
      name: "PullRequest",
      params: {
        environmentId: target.environmentId,
        projectId: target.projectId,
        repository: target.repository,
        host: target.host,
        number: target.number,
        ...(target.revealUrl === undefined
          ? {}
          : { navigationUrl: target.revealUrl, navigationId: Date.now() }),
      },
    });
    return true;
  };
}
