import { useAtomValue } from "@effect/atom-react";
import type { ManagedRelaySession } from "@cocode/client-runtime/relay";
import type { ControlReceipt, DirectAccountControlCommand } from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import { useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../../lib/useStableCallback";
import { appAtomRegistry } from "../../../state/atom-registry";
import { useAtomCommand } from "../../../state/use-atom-command";
import { sharedContextAccount, sharedContextLocal } from "../../cloud/sharedContextState";
import { createMobileFlowRunner } from "./screenState";

export interface UseSharedContextFlowOptions {
  readonly onReceipt?: (command: DirectAccountControlCommand, receipt: ControlReceipt) => void;
}

export function useSharedContextFlow(
  session: ManagedRelaySession,
  options?: UseSharedContextFlowOptions,
) {
  const status = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const removeHeld = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });
  const onReceipt = useStableCallback(
    (command: DirectAccountControlCommand, receipt: ControlReceipt) => {
      options?.onReceipt?.(command, receipt);
    },
  );
  const [runner] = useState(() =>
    createMobileFlowRunner({
      registry: appAtomRegistry,
      manager: sharedContextAccount,
      session,
      now: DateTime.nowUnsafe,
      status: (environmentId, input) => status({ environmentId, input }),
      removeHeld: (environmentId, accountId) => removeHeld({ environmentId, input: { accountId } }),
      enqueue: (environmentId, input) => enqueue({ environmentId, input }),
      onReceipt,
    }),
  );
  const state = useSyncExternalStore(runner.flow.subscribe, runner.flow.getSnapshot);
  const checking = useSyncExternalStore(runner.subscribeChecking, runner.getCheckingSnapshot);
  const busy = useAtomValue(sharedContextAccount.busyAtom);
  return { runner, flow: runner.flow, state, checking, busy };
}
