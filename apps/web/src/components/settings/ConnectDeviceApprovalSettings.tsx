import { type AccessPairingLink } from "@cocode/client-runtime/environment-access";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import type { AuthConnectDevice } from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { connectDeviceRows } from "@cocode/client-runtime/connect-devices";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import * as DateTime from "effect/DateTime";
import { mSource, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { ManagedControl, ManagedNotice } from "../ManagedPolicy";
import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

function reportFailure(
  title: string,
  result: AtomCommandResult<unknown, unknown>,
  resolve: MessageResolver = mSource,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, resolve) ?? error.message)
          : resolve(msg("An error occurred.")),
    }),
  );
}

export function answerFailedAfterReport(
  failureTitle: string,
  result: AtomCommandResult<boolean, unknown>,
  resolve: MessageResolver = mSource,
): boolean {
  if (result._tag === "Failure") {
    reportFailure(failureTitle, result, resolve);
    return true;
  }
  if (!result.value) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: resolve(msg("Request no longer waiting")),
        description: resolve(msg("It expired or was answered elsewhere.")),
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
  readonly requests: ReadonlyArray<AccessPairingLink>;
  readonly devices: ReadonlyArray<AuthConnectDevice>;
  readonly canWrite: boolean;
  readonly managedReason: string | undefined;
  /** Revokes now, or first asks to turn approval on when it is off. */
  readonly requestRevoke: (title: string, revoke: () => Promise<void>) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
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
    <SettingsSection id="connect-devices" title={gt`CoCode Connect devices`}>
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
                    <T>
                      Waiting for approval ·{" "}
                      <span className="font-mono tabular-nums">
                        <Var>{row.verificationCode}</Var>
                      </span>
                    </T>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      <Var>{row.detail}</Var>. Approve only if the device in front of you shows this
                      code.
                    </T>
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
                          gt`Could not deny the device`,
                          mapAtomCommandResult(
                            await deny({ environmentId, input: { id: row.pairingLinkId } }),
                            ({ revoked }) => revoked,
                          ),
                          resolve,
                        );
                      })
                    }
                  >
                    <T>Deny</T>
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
                            gt`Could not approve the device`,
                            mapAtomCommandResult(
                              await approve({
                                environmentId,
                                input: { pairingLinkId: row.pairingLinkId },
                              }),
                              ({ approved }) => approved,
                            ),
                            resolve,
                          );
                        })
                      }
                    >
                      {busy ? gt`Saving…` : gt`Approve`}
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
                      <T>This device</T>
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono tabular-nums">{row.verificationCode}</span>
                  <span aria-hidden> · </span>
                  <T>
                    Trusted since{" "}
                    <Var>
                      {formatAccessTimestamp(DateTime.formatIso(row.approvedAt), timestampFormat)}
                    </Var>
                  </T>
                </p>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                {row.revoke.kind !== "current-device" ? (
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={row.revoke.kind !== "available" || busy}
                    onClick={() =>
                      requestRevoke(gt`Revoke ${{ name: row.name }}?`, () =>
                        run(row.proofKeyThumbprint, async () =>
                          reportFailure(
                            gt`Could not revoke the device`,
                            await revoke({
                              environmentId,
                              input: { proofKeyThumbprint: row.proofKeyThumbprint },
                            }),
                            resolve,
                          ),
                        ),
                      )
                    }
                  >
                    {busy ? gt`Revoking…` : gt`Revoke`}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
      {rows.length === 0 ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <p className="text-xs text-muted-foreground/60">
            <T>No device has connected through CoCode Connect yet.</T>
          </p>
        </div>
      ) : null}
    </SettingsSection>
  );
}
