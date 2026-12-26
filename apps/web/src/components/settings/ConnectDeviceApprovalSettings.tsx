import { type AccessPairingLink } from "@cocode/client-runtime/environment-access";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { connectDeviceRows } from "@cocode/client-runtime/connect-devices";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { mSource, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { ManagedControl, ManagedNotice } from "../ManagedPolicy";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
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
  canWrite,
  managedReason,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<AccessPairingLink>;
  readonly canWrite: boolean;
  readonly managedReason: string | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, action: () => Promise<void>) => {
    setBusyId(id);
    await action();
    setBusyId(null);
  };
  const rows = connectDeviceRows({
    pairingLinks: requests,
    devices: [],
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
        if (row.kind !== "waiting") return null;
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
      })}
    </SettingsSection>
  );
}
