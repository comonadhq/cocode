import type { AuthConnectDevice, EnvironmentId } from "@cocode/contracts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import * as DateTime from "effect/DateTime";
import { useState } from "react";

import type { ServerPairingLinkRecord } from "~/environments/primary";
import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { ManagedControl, ManagedNotice } from "../ManagedPolicy";
import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  connectDeviceName,
  describeConnectDeviceClient,
  formatAccessTimestamp,
} from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

export function answerFailedAfterReport(
  failureTitle: string,
  result: AtomCommandResult<boolean, unknown>,
): boolean {
  if (result._tag === "Failure") {
    reportFailure(failureTitle, result);
    return true;
  }
  if (!result.value) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: "Request no longer waiting",
        description: "It expired or was answered elsewhere.",
      }),
    );
  }
  return false;
}

export function ConnectDeviceApprovalSettings({
  environmentId,
  requests,
  devices,
  canWrite,
  managedReason,
  requestRevoke,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<ServerPairingLinkRecord>;
  readonly devices: ReadonlyArray<AuthConnectDevice>;
  readonly canWrite: boolean;
  readonly managedReason: string | undefined;
  readonly requestRevoke: (title: string, revoke: () => Promise<void>) => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const revoke = useAtomCommand(authEnvironment.revokeConnectDevice, { reportFailure: false });
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, action: () => Promise<void>) => {
    setBusyId(id);
    await action();
    setBusyId(null);
  };

  return (
    <SettingsSection id="connect-devices" title="CoCode Connect devices">
      {managedReason === undefined ? null : (
        <div className={ITEM_ROW_CLASSNAME}>
          <ManagedNotice>{managedReason}</ManagedNotice>
        </div>
      )}
      {requests.map((request) => {
        const connectRequest = request.connectDeviceRequest;
        if (!connectRequest) return null;
        const busy = busyId === request.id;
        return (
          <div key={request.id} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Waiting for approval ·{" "}
                  <span className="font-mono tabular-nums">{connectRequest.verificationCode}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {describeConnectDeviceClient(connectRequest)}. Approve only if the device in front
                  of you shows this code.
                </p>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canWrite || busy}
                  onClick={() =>
                    void run(request.id, async () => {
                      answerFailedAfterReport(
                        "Could not deny the device",
                        mapAtomCommandResult(
                          await deny({ environmentId, input: { id: request.id } }),
                          ({ revoked }) => revoked,
                        ),
                      );
                    })
                  }
                >
                  Deny
                </Button>
                <ManagedControl reason={managedReason}>
                  <Button
                    size="xs"
                    disabled={!canWrite || busy || managedReason !== undefined}
                    onClick={() =>
                      void run(request.id, async () => {
                        answerFailedAfterReport(
                          "Could not approve the device",
                          mapAtomCommandResult(
                            await approve({ environmentId, input: { pairingLinkId: request.id } }),
                            ({ approved }) => approved,
                          ),
                        );
                      })
                    }
                  >
                    {busy ? "Saving…" : "Approve"}
                  </Button>
                </ManagedControl>
              </div>
            </div>
          </div>
        );
      })}
      {devices.map((device) => {
        const busy = busyId === device.proofKeyThumbprint;
        return (
          <div key={device.proofKeyThumbprint} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {describeConnectDeviceClient(device)}
                </p>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono tabular-nums">{device.verificationCode}</span>
                  <span aria-hidden> · </span>
                  Trusted since{" "}
                  {formatAccessTimestamp(DateTime.formatIso(device.approvedAt), timestampFormat)}
                </p>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canWrite || busy}
                  onClick={() =>
                    requestRevoke(`Revoke ${connectDeviceName(device)}?`, () =>
                      run(device.proofKeyThumbprint, async () =>
                        reportFailure(
                          "Could not revoke the device",
                          await revoke({
                            environmentId,
                            input: { proofKeyThumbprint: device.proofKeyThumbprint },
                          }),
                        ),
                      ),
                    )
                  }
                >
                  {busy ? "Revoking…" : "Revoke"}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}
