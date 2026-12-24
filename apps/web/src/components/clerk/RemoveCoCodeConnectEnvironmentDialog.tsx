import { Discovery, PROFILE_LABELS } from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { T, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useRelayEnvironmentDiscovery } from "../../state/environments";
import { useOpenRegisteredEnvironments } from "../settings/profile/useOpenRegisteredEnvironments";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button, InlineButton } from "../ui/button";

export function RemoveCoCodeConnectEnvironmentDialog({
  environmentLabel,
  environmentId,
  onCancel,
  onConfirm,
}: {
  readonly environmentLabel: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const m = useMessages();
  const openRegisteredEnvironments = useOpenRegisteredEnvironments();
  const discovery = useRelayEnvironmentDiscovery();
  const registration = environmentId
    ? Discovery.relayEnvironmentRegistration(discovery, environmentId)
    : "unknown";
  const [shown, setShown] = useState({ label: environmentLabel, registration });
  if (
    environmentLabel !== null &&
    (environmentLabel !== shown.label || registration !== shown.registration)
  ) {
    setShown({ label: environmentLabel, registration });
  }
  const profileTitle = m(PROFILE_LABELS.page.title);
  const profileLink = openRegisteredEnvironments ? (
    <InlineButton
      onClick={() => {
        onCancel();
        openRegisteredEnvironments();
      }}
    >
      {profileTitle}
    </InlineButton>
  ) : (
    profileTitle
  );

  return (
    <AlertDialog
      open={environmentLabel !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Remove <Var>{shown.label}</Var> from this device?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>This forgets its pairing, credentials, and cached threads here.</T>
          </AlertDialogDescription>
          <AlertDialogDescription>
            {shown.registration === "registered" ? (
              <T>
                It stays on your CoCode Connect account and keeps its host space. Deregister it in{" "}
                <Var>{profileLink}</Var> to free it.
              </T>
            ) : shown.registration === "unregistered" ? (
              <T>It's no longer on your CoCode Connect account.</T>
            ) : (
              <T>
                This doesn't change your CoCode Connect account. To deregister it there, use{" "}
                <Var>{profileLink}</Var>.
              </T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" onClick={onConfirm}>
            <T>Remove from this device</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
