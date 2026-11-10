import { RegistryContext } from "@effect/atom-react";
import { SharedContextFlow, type ManagedRelaySession } from "@cocode/client-runtime/relay";
import * as DateTime from "effect/DateTime";
import { useContext, useRef, useState, useSyncExternalStore } from "react";

import { sharedContextAccount, sharedContextLocal } from "../../../cloud/sharedContextState";
import { useAtomCommand } from "../../../state/use-atom-command";
import { toastManager } from "../../ui/toast";
import { type Origin, returnFocus } from "./SharedContextFlowDialog";

export function useSharedContextFlow(session: ManagedRelaySession) {
  const registry = useContext(RegistryContext);
  const control = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const status = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const removeHeld = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });
  const [flow] = useState(() =>
    SharedContextFlow.createFlow({
      isCurrent: () => {
        const current = registry.get(sharedContextAccount.viewAtom);
        return current.kind !== "signed-out" && current.session === session;
      },
      now: DateTime.nowUnsafe,
      control: (command) => control({ session, command }),
      query: (request) => query({ session, query: request }),
      status: (environmentId, input) => status({ environmentId, input }),
      removeHeld: (environmentId, accountId) => removeHeld({ environmentId, input: { accountId } }),
      enqueue: (environmentId, input) => enqueue({ environmentId, input }),
    }),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot);
  const origin = useRef<Origin | null>(null);
  const refocus = () => {
    if (document.activeElement === null || document.activeElement === document.body)
      returnFocus(origin.current);
  };
  const settle = () => {
    const next = flow.getSnapshot();
    if (next.step !== null) return;
    if (next.notice !== null) toastManager.add({ type: next.notice.tone, title: next.notice.text });
    refocus();
  };
  const remember = (opener: HTMLElement | null) => {
    origin.current = { opener, section: opener?.closest("section") ?? null };
  };
  const run = async (intent: SharedContextFlow.Intent, data: SharedContextFlow.FlowData) => {
    if (flow.getSnapshot().pending) return;
    await flow.run(intent, data);
    settle();
  };
  return {
    flow,
    state,
    origin,
    remember,
    run,
    act(
      intent: SharedContextFlow.Intent,
      opener: HTMLElement | null,
      data: SharedContextFlow.FlowData,
    ) {
      if (flow.getSnapshot().pending) return;
      remember(opener);
      void run(intent, data);
    },
    async submit(values: Readonly<Record<string, string>>) {
      await flow.submit(values);
      settle();
    },
    async check(targets: ReadonlyArray<SharedContextFlow.CheckTarget>, opener: HTMLElement) {
      remember(opener);
      await flow.checkEnvironments(targets);
      refocus();
    },
  };
}
