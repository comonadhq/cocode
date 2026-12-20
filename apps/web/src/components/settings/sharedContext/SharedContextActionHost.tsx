import { SharedContextPage } from "@cocode/client-runtime/relay";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useContext, useEffect, useRef } from "react";

import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { toastManager } from "../../ui/toast";
import { SharedContextFlowDialog } from "./SharedContextFlowDialog";
import {
  clearSharedContextAction,
  sharedContextActionAtom,
  type PendingSharedContextAction,
} from "./sharedContextActionState";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { overviewFlowData, useSharedContextFlow } from "./useSharedContextFlow";

export function SharedContextActionHost() {
  const router = useRouter();
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Clears any abandoned Shared context focus handoff whenever navigation resolves to another route (SCO-S2-FOCUS-HANDOFF).
  useEffect(
    () =>
      router.subscribe("onResolved", ({ toLocation }) => {
        if (toLocation.pathname !== "/settings/shared-context") {
          SharedContextPage.clearFocus();
        }
      }),
    [router],
  );
  const pending = useAtomValue(sharedContextActionAtom);
  if (pending === null) return null;
  return <ActiveSharedContextAction key={pending.requestId} pending={pending} />;
}

function ActiveSharedContextAction({ pending }: { readonly pending: PendingSharedContextAction }) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const account = useAtomValue(sharedContextAccount.accountAtom);
  const environments = useSharedContextEnvironments();
  const shared = useSharedContextFlow(pending.session);
  const startedRef = useRef(false);
  const step = shared.state.step;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Starts the requested one-shot shared context flow once overview is ready and clears the host when the flow settles or the session changes.
  useEffect(() => {
    if (account.kind === "signed-out" || account.session !== pending.session) {
      clearSharedContextAction(pending.requestId, registry);
      return;
    }
    if (account.kind === "loading") return;
    if (account.kind !== "ready") {
      if (!startedRef.current) {
        startedRef.current = true;
        toastManager.add({
          type: "error",
          title: account.kind === "disabled" ? gt`Shared context is turned off.` : account.message,
        });
      }
      clearSharedContextAction(pending.requestId, registry);
      return;
    }
    if (!startedRef.current) {
      if (shared.busy.inFlight !== null) return;
      startedRef.current = true;
      shared.act(pending.intent, null, overviewFlowData(account.overview), pending.rowKey);
      return;
    }
    if (
      !shared.state.pending &&
      shared.state.step === null &&
      shared.busy.inFlight === null &&
      !shared.busy.reloading.has(pending.rowKey)
    ) {
      clearSharedContextAction(pending.requestId, registry);
    }
  }, [account, gt, pending, registry, shared]);

  if (account.kind !== "ready" || step === null) return null;
  const data = overviewFlowData(account.overview);
  return (
    <SharedContextFlowDialog
      step={step}
      notice={shared.state.notice}
      pending={shared.state.pending}
      origin={shared.origin}
      session={pending.session}
      importContext={{ projects: [] }}
      links={account.overview.links}
      environments={environments}
      onRun={(intent) => void shared.run(intent, data)}
      onSubmit={(values) => void shared.submit(values)}
      onClose={() => {
        shared.flow.close();
        clearSharedContextAction(pending.requestId, registry);
      }}
    />
  );
}
