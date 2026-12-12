import type { EnvironmentId } from "@cocode/contracts";
import { useEnvironment } from "../../state/environments";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";

export function ComposerAddProviderDialog(props: {
  environmentId: EnvironmentId;
  onClose: () => void;
}) {
  const environment = useEnvironment(props.environmentId);
  return (
    <AddProviderInstanceDialog
      open
      environmentId={props.environmentId}
      environmentLabel={environment?.label ?? ""}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    />
  );
}
