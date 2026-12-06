import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@cocode/client-runtime/environment";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { missingWorkspacePath } from "@cocode/contracts";

import { useProject } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";

export function useCanMoveThreadWorkspace(thread: EnvironmentThreadShell | null) {
  const environmentId = thread?.environmentId ?? null;
  const permitted = useAtomValue(
    projectEnvironment.moveThreadWorkspace.permissionAtom(environmentId),
  );
  return useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      permitted &&
      thread?.archivedAt === null &&
      thread.lineage.relationshipToParent !== "subagent" &&
      environmentId !== null &&
      configs.get(environmentId)?.environment.capabilities.threadWorkspaceMoves === true,
  );
}

export function useMissingWorkspace(thread: EnvironmentThreadShell | null | undefined) {
  const project = useProject(
    thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  const cwd = thread?.worktreePath ?? project?.workspaceRoot;
  const missingPath = missingWorkspacePath(thread?.runtime?.lastError);
  const recovery = useEnvironmentQuery(
    thread && cwd && missingPath === cwd
      ? filesystemEnvironment.workspaceRecovery({
          environmentId: thread.environmentId,
          input: {
            path: cwd,
            failureKey: thread.latestRun?.runId ?? thread.id,
          },
        })
      : null,
  );
  if (
    !thread ||
    !cwd ||
    missingPath !== cwd ||
    recovery.error !== null ||
    recovery.data?.entries[0]?.kind === "directory"
  )
    return null;
  return {
    path: cwd,
    changeProject: thread.worktreePath === null && project?.isScratch !== true,
    checking: recovery.isPending,
    check: recovery.refresh,
  };
}
