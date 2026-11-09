import {
  SharedContextFlow,
  managedRelaySessionAtom,
  type ManagedRelaySession,
} from "@cocode/client-runtime/relay";
import * as DateTime from "effect/DateTime";
import { useState, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../../../state/atom-registry";
import { useAtomCommand } from "../../../state/use-atom-command";
import { sharedContextAccount, sharedContextLocal } from "../../cloud/sharedContextState";

export function useSharedContextFlow(session: ManagedRelaySession) {
  const control = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const status = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const removeHeld = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });
  const [flow] = useState(() =>
    SharedContextFlow.createFlow({
      isCurrent: () => appAtomRegistry.get(managedRelaySessionAtom) === session,
      now: DateTime.nowUnsafe,
      control: (command) => control({ session, command }),
      query: (request) => query({ session, query: request }),
      status: (environmentId, input) => status({ environmentId, input }),
      removeHeld: (environmentId, accountId) => removeHeld({ environmentId, input: { accountId } }),
      enqueue: (environmentId, input) => enqueue({ environmentId, input }),
    }),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot);
  return { flow, state };
}
