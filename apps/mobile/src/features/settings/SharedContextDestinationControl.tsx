import { useAtomValue } from "@effect/atom-react";
import type { ExposureTarget } from "@cocode/contracts/sharedContext";
import { SharedContextPanel, type SharedContextAccount } from "@cocode/client-runtime/relay";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { useState } from "react";
import { View } from "react-native";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

export function SharedContextDestinationControl(props: {
  readonly target: ExposureTarget;
  readonly label: string;
}) {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  return view.kind === "ready" ? (
    <Destination key={view.sessionKey} {...props} view={view} />
  ) : (
    <AppText>Manage shared context in Settings to enable account sharing.</AppText>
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
    <View className="gap-3 p-4">
      <AppText>
        Shared context is {enabled ? "on" : "off"} for {label}.
      </AppText>
      {confirm ? (
        <>
          <AppText>Allow this destination to receive eligible shared context?</AppText>
          <Button
            label="Allow shared context"
            disabled={view.pending || view.refreshing}
            onPress={() => void save()}
          />
          <Button label="Cancel" tone="text" onPress={() => setConfirm(false)} />
        </>
      ) : (
        <Button
          label={enabled ? "Turn sharing off" : "Allow shared context"}
          disabled={view.pending || view.refreshing}
          onPress={() => (enabled ? void save() : setConfirm(true))}
        />
      )}
      {message === null ? null : <AppText accessibilityRole="alert">{message}</AppText>}
    </View>
  );
}
