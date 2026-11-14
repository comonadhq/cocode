import { RegistryContext } from "@effect/atom-react";
import {
  SharedContextFlow,
  type ManagedRelaySession,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import * as DateTime from "effect/DateTime";
import { useContext, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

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
  const [actingCalls, setActingCalls] = useState(0);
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
  const reloaded = () =>
    new Promise<void>((resolve) => {
      const landed = (view: SharedContextAccount.SharedContextAccountView) =>
        view.kind !== "ready" || !view.refreshing;
      if (landed(registry.get(sharedContextAccount.viewAtom))) return resolve();
      const stop = registry.subscribe(sharedContextAccount.viewAtom, (view) => {
        if (!landed(view)) return;
        stop();
        resolve();
      });
    });
  const untilReloaded = async (work: () => Promise<void>) => {
    setActingCalls((calls) => calls + 1);
    await work();
    settle();
    await reloaded();
    flushSync(() => setActingCalls((calls) => calls - 1));
    refocus();
  };
  const run = async (intent: SharedContextFlow.Intent, data: SharedContextFlow.FlowData) => {
    if (flow.getSnapshot().pending) return;
    await untilReloaded(() => flow.run(intent, data));
  };
  return {
    flow,
    state,
    acting: actingCalls > 0,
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
    submit: (values: Readonly<Record<string, string>>) => untilReloaded(() => flow.submit(values)),
    async check(targets: ReadonlyArray<SharedContextFlow.CheckTarget>, opener: HTMLElement) {
      remember(opener);
      await flow.checkEnvironments(targets);
      refocus();
    },
  };
}
