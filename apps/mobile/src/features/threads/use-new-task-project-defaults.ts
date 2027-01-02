import { resolveFilesystemReadAccess } from "@cocode/client-runtime/state/filesystem";
import { isScratchProject } from "@cocode/client-runtime/state/projects";
import type { EnvironmentProject } from "@cocode/client-runtime/state/shell";
import { COCODE_PROJECT_FILE_NAME } from "@cocode/contracts/cocodeProjectFile";
import type { ProjectReadFileResult } from "@cocode/contracts/project";
import { DEFAULT_SERVER_SETTINGS } from "@cocode/contracts/settings";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@cocode/shared/projectSettings";
import { parseCoCodeProjectFile } from "@cocode/shared/cocodeProjectFile";

import { useMessages } from "gt-react-native";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";

/**
 * A project's new-task defaults: server settings merged with its cocode.json, from shared atoms. The
 * new-task flow and the home pending-drafts list both read the default workspace mode here, so a
 * draft that never picked one shows what it sends. Without `load`, nothing is requested yet.
 */
export function useNewTaskProjectDefaults(project: EnvironmentProject | null, load = true) {
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const isScratch =
    project !== null && isScratchProject(project, serverConfig?.scratchWorkspaceRoot);
  const hasWorkspace = project !== null && project.workspaceRoot !== "";
  const fileAccessSession = useEnvironmentQuery(
    hasWorkspace && load ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const fileEnvironment = useEnvironmentConnection(project?.environmentId ?? null);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.connection,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    m,
  );
  const fileAccessPending = hasWorkspace && fileAccess.isPending;
  const cocodeProjectFileQuery = useEnvironmentQuery(
    fileAccess.canReadFiles && hasWorkspace
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: COCODE_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const cocodeProjectFileData = cocodeProjectFileQuery.data as ProjectReadFileResult | null;
  const cocodeProjectFile =
    cocodeProjectFileData === null ||
    cocodeProjectFileData.exists === false ||
    cocodeProjectFileData.truncated
      ? null
      : parseCoCodeProjectFile(cocodeProjectFileData.contents);
  const projectSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    project?.id ?? null,
    project,
    cocodeProjectFile,
  );
  const projectHasThreads = useProjectHasThreads(project);
  const defaultWorkspaceMode = isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectId: project?.id ?? null,
        projectSettings,
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads,
      });
  // While cocode.json loads, the environment default is provisional; cocode.json may replace it.
  const defaultWorkspaceModeSettled =
    projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    (!cocodeProjectFileQuery.isPending && !fileAccessPending);
  const retryFailedProjectFile = () => {
    if (cocodeProjectFileQuery.error !== null && !cocodeProjectFileQuery.isPending) {
      cocodeProjectFileQuery.refresh();
    }
  };
  return {
    serverConfig,
    isScratch,
    projectSettings,
    defaultWorkspaceMode,
    defaultWorkspaceModeSettled,
    retryFailedProjectFile,
  };
}
