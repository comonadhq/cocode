import type { EnvironmentId, ThreadGroup } from "@cocode/contracts";

import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../state/entities";

export function draftSendGroup(
  group: ThreadGroup | undefined,
  environmentId: EnvironmentId,
): ThreadGroup | undefined {
  if (!group || !readEnvironmentThreadGroupsEnabled(environmentId)) return undefined;
  return readThreadShells().find((thread) => thread.group?.id === group.id)?.group ?? group;
}
