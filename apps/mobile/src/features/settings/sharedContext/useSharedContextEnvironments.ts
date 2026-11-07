import { SharedContextFlow } from "@cocode/client-runtime/relay";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@cocode/contracts";
import type { RelayClientEnvironmentRecord } from "@cocode/contracts/relay";

import { useEnvironments } from "../../../state/environments";
import { useProjects } from "../../../state/entities";
import { useEnvironmentsWithScope } from "../../../state/session";

export function useSharedContextEnvironments(linked: ReadonlyArray<RelayClientEnvironmentRecord>) {
  const { environments } = useEnvironments();
  const projects = useProjects();
  const settingsWrite = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const filesystemRead = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  return {
    access: SharedContextFlow.environmentAccess({
      paired: environments,
      settingsWrite,
      filesystemRead,
      linked,
    }),
    projects: projects.map((project) => ({
      environmentId: project.environmentId,
      localProjectId: project.id,
      name: project.title,
      path: project.workspaceRoot,
    })),
  };
}
