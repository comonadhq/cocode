import { useAtomValue } from "@effect/atom-react";
import type { ExposureTarget } from "@cocode/contracts/sharedContext";
import { SharedContextPanel, type SharedContextAccount } from "@cocode/client-runtime/relay";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { useState } from "react";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

export function SharedContextDestinationControl(props: {
  readonly target: ExposureTarget;
  readonly label: string;
}) {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  return view.kind === "ready" ? (
    <Destination key={view.sessionKey} {...props} view={view} />
  ) : (
    <p className="text-sm text-muted-foreground">
      Manage shared context in Settings to enable account sharing.
    </p>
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
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const enabled = view.data.overview.controls.exposures.some(
    (exposure) =>
      SharedContextPanel.exposureKey(exposure.target) === SharedContextPanel.exposureKey(target) &&
      exposure.enabled,
  );
  async function save() {
    const result = await submit({
      session: view.session,
      command: { _tag: "set-exposure", target, enabled: !enabled },
    });
    setConfirm(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setMessage(
        error instanceof Error ? error.message : "Shared context could not be changed. Try again.",
      );
    } else setMessage(SharedContextPanel.receiptMessage(result.value));
  }
  return (
    <div className="space-y-2">
      <p className="text-sm">
        Shared context is {enabled ? "on" : "off"} for {label}.
      </p>
      {confirm ? (
        <>
          <p className="text-sm">Allow this destination to receive eligible shared context?</p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={view.pending || view.refreshing}
              onClick={() => void save()}
            >
              Allow shared context
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={view.pending || view.refreshing}
          onClick={() => (enabled ? void save() : setConfirm(true))}
        >
          {enabled ? "Turn sharing off" : "Allow shared context"}
        </Button>
      )}
      {message === null ? null : (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
