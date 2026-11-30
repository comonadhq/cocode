import { useAtomValue } from "@effect/atom-react";
import type { ManagedRelaySession } from "@cocode/client-runtime/relay";
import * as DateTime from "effect/DateTime";
import { useState, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../../../state/atom-registry";
import { useAtomCommand } from "../../../state/use-atom-command";
import { sharedContextAccount, sharedContextLocal } from "../../cloud/sharedContextState";
import { createMobileFlowRunner } from "./screenState";

export function useSharedContextFlow(session: ManagedRelaySession) {
  const status = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const removeHeld = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });
  const [runner] = useState(() =>
    createMobileFlowRunner({
      registry: appAtomRegistry,
      manager: sharedContextAccount,
      session,
      now: DateTime.nowUnsafe,
      status: (environmentId, input) => status({ environmentId, input }),
      removeHeld: (environmentId, accountId) => removeHeld({ environmentId, input: { accountId } }),
      enqueue: (environmentId, input) => enqueue({ environmentId, input }),
    }),
  );
  const state = useSyncExternalStore(runner.flow.subscribe, runner.flow.getSnapshot);
  const checking = useSyncExternalStore(runner.subscribeChecking, runner.getCheckingSnapshot);
  const busy = useAtomValue(sharedContextAccount.busyAtom);
  return { runner, flow: runner.flow, state, checking, busy };
}
