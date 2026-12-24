import type { ManagedRelaySession, SharedContextFlow } from "@cocode/client-runtime/relay";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { appAtomRegistry } from "../../../rpc/atomRegistry";

export interface PendingSharedContextAction {
  readonly requestId: number;
  readonly session: ManagedRelaySession;
  readonly intent: SharedContextFlow.Intent;
  readonly rowKey: string;
}

let nextActionRequestId = 0;

export const sharedContextActionAtom = Atom.make<PendingSharedContextAction | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("shared-context:pending-action"),
);

export function requestSharedContextAction(
  input: Omit<PendingSharedContextAction, "requestId">,
  registry: AtomRegistry.AtomRegistry = appAtomRegistry,
): void {
  nextActionRequestId += 1;
  registry.set(sharedContextActionAtom, {
    ...input,
    requestId: nextActionRequestId,
  });
}

export function clearSharedContextAction(
  requestId?: number,
  registry: AtomRegistry.AtomRegistry = appAtomRegistry,
): void {
  const current = registry.get(sharedContextActionAtom);
  if (current === null) return;
  if (requestId !== undefined && current.requestId !== requestId) return;
  registry.set(sharedContextActionAtom, null);
}
