import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextPage,
  SharedContextPanel,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { ExposureTarget } from "@cocode/contracts/sharedContext";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { requestConfirmDialog } from "../../confirmDialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useSharedContextEnvironments } from "./sharedContext/useSharedContextEnvironments";

function PageLink() {
  return (
    <Link
      to="/settings/shared-context"
      className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
    >
      {SharedContextPage.LABELS.manage}
    </Link>
  );
}

export function SharedContextDestinationControl(props: {
  readonly target: ExposureTarget;
  readonly label: string;
}) {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  if (view.kind === "ready") return <Destination key={view.sessionKey} {...props} view={view} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground">
        {SharedContextPage.describeView(view, hasCloudPublicConfig()).title}
      </p>
      <PageLink />
    </div>
  );
}

function Destination({
  target,
  label,
  view,
}: {
  readonly target: ExposureTarget;
  readonly label: string;
  readonly view: Extract<SharedContextAccount.SharedContextAccountView, { readonly kind: "ready" }>;
}) {
  const submit = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const environments = useSharedContextEnvironments();
  const [busy, setBusy] = useState(false);
  const row = SharedContextPage.chooseDestinations({
    candidates: [{ target, title: label, localProjectId: null }],
    environments,
    exposures: view.data.overview.controls.exposures,
    links: view.data.overview.links,
    query: "",
    cap: 1,
  }).groups[0]?.options[0];
  if (row === undefined) return null;
  const intent = row.sharing.intent;
  async function toggle() {
    if (intent.kind !== "control") return;
    const confirmation = intent.confirmation;
    if (confirmation !== undefined) {
      const confirmed = (await requestConfirmDialog(confirmation)) ?? window.confirm(confirmation);
      if (!confirmed) return;
    }
    setBusy(true);
    const result = await submit({ session: view.session, command: intent.command });
    setBusy(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: error instanceof Error ? error.message : intent.label,
      });
      return;
    }
    toastManager.add({
      type: result.value.outcome._tag === "rejected" ? "error" : "success",
      title: SharedContextPanel.receiptMessage(result.value),
    });
  }
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm">{row.status.label}</p>
        <PageLink />
      </div>
      <Switch
        checked={row.sharing.checked}
        aria-label={row.sharing.name}
        disabled={busy || view.pending}
        onCheckedChange={() => void toggle()}
      />
    </div>
  );
}
