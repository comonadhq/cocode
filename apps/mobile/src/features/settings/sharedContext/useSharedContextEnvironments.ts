import { useAtomValue } from "@effect/atom-react";
import { SharedContextFlow } from "@cocode/client-runtime/relay";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
} from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@cocode/contracts/relay";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { useEnvironments } from "../../../state/environments";
import { useProjects } from "../../../state/entities";
import { environmentSession, sessionHasScope } from "../../../state/session";
import { useManagedRelayEnvironments } from "../../cloud/managedRelayState";
import { createEnvironmentSetAtomFamily } from "./environmentAtoms";

const EMPTY_LINKED: ReadonlyArray<RelayClientEnvironmentRecord> = [];

const createScopedEnvironmentsAtom = (scope: AuthEnvironmentScope) =>
  createEnvironmentSetAtomFamily((environmentIds) =>
    Atom.make((get): ReadonlySet<EnvironmentId> => {
      const permitted = new Set<EnvironmentId>();
      for (const environmentId of environmentIds) {
        if (sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), scope)) {
          permitted.add(environmentId);
        }
      }
      return permitted;
    }),
  );

const settingsWriteEnvironmentsAtom = createScopedEnvironmentsAtom(AuthSettingsWriteScope);
const filesystemReadEnvironmentsAtom = createScopedEnvironmentsAtom(AuthFilesystemReadScope);

export function useSharedContextEnvironments() {
  const { environments } = useEnvironments();
  const linked = useManagedRelayEnvironments();
  const projects = useProjects();
  const environmentIds = environments.map((environment) => environment.environmentId);
  const settingsWrite = useAtomValue(settingsWriteEnvironmentsAtom(environmentIds));
  const filesystemRead = useAtomValue(filesystemReadEnvironmentsAtom(environmentIds));
  const linkedRecords = linked.data ?? EMPTY_LINKED;
  const linkedAtByEnvironment = useMemo(() => {
    const map = new Map<EnvironmentId, string>();
    for (const record of linkedRecords) {
      map.set(record.environmentId, record.linkedAt);
    }
    return map;
  }, [linkedRecords]);
  const access = useMemo(
    () =>
      SharedContextFlow.environmentAccess({
        paired: environments,
        settingsWrite,
        filesystemRead,
        linked: linkedRecords,
      }),
    [environments, settingsWrite, filesystemRead, linkedRecords],
  );
  const projectEntries = useMemo(
    () =>
      projects.map((project) => ({
        environmentId: project.environmentId,
        localProjectId: project.id,
        name: project.title,
        path: project.workspaceRoot,
      })),
    [projects],
  );
  return {
    access,
    projects: projectEntries,
    linkedAtByEnvironment,
  };
}
