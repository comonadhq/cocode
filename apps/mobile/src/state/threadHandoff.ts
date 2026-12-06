import { useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@cocode/client-runtime/link-request";
import { createThreadHandoffEnvironmentAtoms } from "@cocode/client-runtime/state/peerLinks";
import type { EnvironmentId } from "@cocode/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";

export const threadHandoffEnvironment = createThreadHandoffEnvironmentAtoms(connectionAtomRuntime);

/** Whether `environmentId` offers links and this app may move its threads over one. */
export function useCanMoveThreads(environmentId: EnvironmentId | null): boolean {
  const permitted = useAtomValue(threadHandoffEnvironment.start.permissionAtom(environmentId));
  return useAtomValue(environmentServerConfigsAtom, (configs) => {
    const config = environmentId === null ? undefined : configs.get(environmentId);
    return (
      permitted &&
      config?.environment.capabilities.threadImport === true &&
      offersLinkedEnvironments(config)
    );
  });
}
