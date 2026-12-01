import type { AuthConnectDevice, EnvironmentId } from "@cocode/contracts";
import { connectDeviceRows } from "@cocode/client-runtime/connect-devices";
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
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";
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
  const rows = connectDeviceRows({
    pairingLinks: requests,
    devices,
    canWrite,
    managedReason,
  });

  return (
    <SettingsSection id="connect-devices" title="CoCode Connect devices">
      {managedReason === undefined ? null : (
        <div className={ITEM_ROW_CLASSNAME}>
          <ManagedNotice>{managedReason}</ManagedNotice>
        </div>
      )}
      {rows.map((row) => {
        if (row.kind === "waiting") {
          const busy = busyId === row.pairingLinkId;
          return (
            <div key={row.pairingLinkId} className={ITEM_ROW_CLASSNAME}>
              <div className={ITEM_ROW_INNER_CLASSNAME}>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    Waiting for approval ·{" "}
                    <span className="font-mono tabular-nums">{row.verificationCode}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {row.detail}. Approve only if the device in front of you shows this code.
                  </p>
                </div>
                <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={row.deny.kind !== "available" || busy}
                    onClick={() =>
                      void run(row.pairingLinkId, async () => {
                        answerFailedAfterReport(
                          "Could not deny the device",
                          mapAtomCommandResult(
                            await deny({ environmentId, input: { id: row.pairingLinkId } }),
                            ({ revoked }) => revoked,
                          ),
                        );
                      })
                    }
                  >
                    Deny
                  </Button>
                  <ManagedControl
                    reason={row.approve.kind === "managed" ? row.approve.reason : undefined}
                  >
                    <Button
                      size="xs"
                      disabled={row.approve.kind !== "available" || busy}
                      onClick={() =>
                        void run(row.pairingLinkId, async () => {
                          answerFailedAfterReport(
                            "Could not approve the device",
                            mapAtomCommandResult(
                              await approve({
                                environmentId,
                                input: { pairingLinkId: row.pairingLinkId },
                              }),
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
        }

        const busy = busyId === row.proofKeyThumbprint;
        return (
          <div key={row.proofKeyThumbprint} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-foreground">{row.detail}</p>
                  {row.current ? (
                    <span className="text-3xs text-muted-foreground/80 rounded-md border border-border/50 bg-muted/50 px-1 py-0.5">
                      This device
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono tabular-nums">{row.verificationCode}</span>
                  <span aria-hidden> · </span>
                  Trusted since{" "}
                  {formatAccessTimestamp(DateTime.formatIso(row.approvedAt), timestampFormat)}
                </p>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                {row.revoke.kind !== "current-device" ? (
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={row.revoke.kind !== "available" || busy}
                    onClick={() =>
                      requestRevoke(`Revoke ${row.name}?`, () =>
                        run(row.proofKeyThumbprint, async () =>
                          reportFailure(
                            "Could not revoke the device",
                            await revoke({
                              environmentId,
                              input: { proofKeyThumbprint: row.proofKeyThumbprint },
                            }),
                          ),
                        ),
                      )
                    }
                  >
                    {busy ? "Revoking…" : "Revoke"}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}
