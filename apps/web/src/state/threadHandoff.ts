import { offersLinkedEnvironments } from "@cocode/client-runtime/link-request";
import { createThreadHandoffEnvironmentAtoms } from "@cocode/client-runtime/state/peerLinks";
import type { EnvironmentId } from "@cocode/contracts";
import { Atom } from "effect/reactivity";

import { createThreadDialog } from "../components/chat/threadOverlayRetention";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";

export const threadHandoffEnvironment = createThreadHandoffEnvironmentAtoms(connectionAtomRuntime);

/** Whether `environmentId` offers links and this client may move its threads over one. */
export const canMoveThreadsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return false;
    const config = get(environmentPresentations.serverConfigsAtom).get(environmentId);
    return (
      config?.environment.capabilities.threadImport === true &&
      offersLinkedEnvironments(config) &&
      get(threadHandoffEnvironment.start.permissionAtom(environmentId))
    );
  }).pipe(Atom.withLabel(`thread-handoff:available:${environmentId}`)),
);

export function readCanMoveThreads(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canMoveThreadsAtom(environmentId));
}

export const threadHandoffDialog = createThreadDialog("thread-handoff:dialog-thread");
export const openThreadHandoffDialog = threadHandoffDialog.open;

export const canDismissThreadHandoffAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .threadHandoffDismiss === true &&
      get(threadHandoffEnvironment.cancel.permissionAtom(environmentId)),
  ),
);

export const dismissedThreadHandoffsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-handoff:dismissed"),
);
