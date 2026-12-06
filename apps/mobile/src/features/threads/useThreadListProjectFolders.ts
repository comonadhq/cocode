import { pickableProjectGroups } from "@cocode/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@cocode/contracts";
import { useMemo, useState } from "react";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentsWithScope } from "../../state/session";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import {
  resolveProjectFolderNewThreadProject,
  sortHomeProjectScopes,
  type HomeProjectScope,
} from "../home/homeThreadList";
import type { ThreadListV2ProjectFolders } from "./threadListV2";

const EMPTY_PROJECT_SCOPES: ReadonlyMap<string, HomeProjectScope> = new Map();
const EMPTY_ENVIRONMENTS: ReadonlyArray<WorkspaceEnvironment> = [];

export function useThreadListProjectFolders(input: {
  readonly enabled: boolean;
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environments: ReadonlyArray<
    Pick<WorkspaceEnvironment, "environmentId" | "connectionState">
  >;
  readonly filterScope: HomeProjectScope | null;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
}) {
  const {
    enabled,
    projectScopes,
    threads,
    environments,
    filterScope,
    collapsedKeys,
    selectedThreadKey,
  } = input;
  const [showAllKeys, setShowAllKeys] = useState<ReadonlySet<string>>(() => new Set());
  const scopeByKey = useMemo(() => {
    if (!enabled) return EMPTY_PROJECT_SCOPES;
    const scopes = filterScope === null ? projectScopes : [filterScope];
    return new Map(scopes.map((scope) => [scope.key, scope] as const));
  }, [enabled, projectScopes, filterScope]);
  const groups = useMemo(() => {
    if (!enabled) return null;
    if (filterScope !== null) {
      return [
        { key: filterScope.key, memberProjectRefs: filterScope.projectRefs, keepEmpty: true },
      ];
    }
    const sorted = sortHomeProjectScopes({
      scopes: projectScopes,
      threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    });
    return [...pickableProjectGroups(sorted), ...sorted.filter((scope) => scope.archived)].map(
      (scope) => ({
        key: scope.key,
        memberProjectRefs: scope.projectRefs,
        keepEmpty: scope.pinned && !scope.archived,
      }),
    );
  }, [enabled, projectScopes, threads, filterScope]);
  const projectFolders = useMemo(
    (): ThreadListV2ProjectFolders | null =>
      groups === null ? null : { groups, collapsedKeys, showAllKeys },
    [groups, collapsedKeys, showAllKeys],
  );
  const connected = useMemo(
    () =>
      enabled
        ? environments.filter((environment) => environment.connectionState === "connected")
        : EMPTY_ENVIRONMENTS,
    [enabled, environments],
  );
  const permittedEnvironmentIds = useEnvironmentsWithScope(
    connected,
    AuthOrchestrationOperateScope,
  );
  const selectedThread =
    !enabled || selectedThreadKey === null
      ? undefined
      : threads.find(
          (thread) => scopedThreadKey(thread.environmentId, thread.id) === selectedThreadKey,
        );
  const preferredProjectKey =
    selectedThread === undefined
      ? null
      : scopedProjectKey(selectedThread.environmentId, selectedThread.projectId);
  return {
    projectFolders,
    scopeByKey,
    preferredProjectKey,
    permittedEnvironmentIds,
    toggleShowAll: (folderKey: string) =>
      setShowAllKeys((current) => {
        const next = new Set(current);
        if (!next.delete(folderKey)) next.add(folderKey);
        return next;
      }),
    resolveNewThreadProject: (scope: HomeProjectScope) =>
      resolveProjectFolderNewThreadProject({ scope, preferredProjectKey, permittedEnvironmentIds }),
  };
}
