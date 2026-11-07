import type { SharedContextFlow, SharedContextPage } from "@cocode/client-runtime/relay";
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
  const access: ReadonlyArray<SharedContextFlow.EnvironmentAccess> = environments.map(
    (environment) => ({
      environmentId: environment.environmentId,
      name: environment.label,
      connected: environment.connection.phase === "connected",
      canWriteSettings: settingsWrite.has(environment.environmentId),
      canReadFiles: filesystemRead.has(environment.environmentId),
    }),
  );
  const page: ReadonlyArray<SharedContextPage.PageEnvironment> = [
    ...access.map((environment): SharedContextPage.PageEnvironment => ({
      environmentId: environment.environmentId,
      name: environment.name,
      access: !environment.connected
        ? "offline"
        : environment.canWriteSettings
          ? "settings-access"
          : "no-settings-access",
    })),
    ...linked
      .filter((record) => !access.some((known) => known.environmentId === record.environmentId))
      .map((record): SharedContextPage.PageEnvironment => ({
        environmentId: record.environmentId,
        name: record.label,
        access: "offline",
      })),
  ];
  return {
    access,
    page,
    projects: projects.map((project) => ({
      environmentId: project.environmentId,
      localProjectId: project.id,
      name: project.title,
      path: project.workspaceRoot,
    })),
  };
}
