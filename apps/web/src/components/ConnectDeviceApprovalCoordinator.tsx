import { useNavigate } from "@tanstack/react-router";
import { connectDeviceApprovalSetting } from "@cocode/client-runtime/state/auth";
import { mapAtomCommandResult } from "@cocode/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  type EnvironmentId,
  managedCapabilityDenial,
} from "@cocode/contracts";
import { unseenConnectDevices } from "@cocode/client-runtime/connect-device-notices";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { authEnvironment } from "../state/auth";
import { useEnvironments } from "../state/environments";
import { useManagedPolicy } from "../state/managedPolicy";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { describeConnectDeviceClient } from "@cocode/client-runtime/connect-devices";
import { answerFailedAfterReport } from "./settings/ConnectDeviceApprovalSettings";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/**
 * Asks whoever can approve to look at CoCode Connect devices waiting on an environment, and tells
 * them about devices that got in without approval.
 */
export function ConnectDeviceApprovalCoordinator() {
  const { environments } = useEnvironments();
  return environments.map((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig ? (
      <EnvironmentConnectDevices
        key={environment.environmentId}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
        approvalRequired={connectDeviceApprovalSetting(environment.serverConfig) === true}
      />
    ) : null,
  );
}

function EnvironmentConnectDevices({
  approvalRequired,
  ...props
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly approvalRequired: boolean;
}) {
  const canApprove = useEnvironmentScope(props.environmentId, AuthAccessWriteScope);
  if (!canApprove) return null;
  return (
    <>
      {approvalRequired ? <ConnectDeviceRequestToasts {...props} /> : null}
      <NewConnectDeviceToast {...props} announce={!approvalRequired} />
    </>
  );
}

const CONNECT_DEVICES_SEEN_KEY = "cocode:connect-devices-seen-through";
const ConnectDevicesSeenThrough = Schema.Record(Schema.String, Schema.Number);

/** Devices approved by hand are already known, so only `announce` hosts that skip approval. */
function NewConnectDeviceToast({
  environmentId,
  environmentLabel,
  announce,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly announce: boolean;
}) {
  const navigate = useNavigate();
  const access = useEnvironmentQuery(authEnvironment.accessChanges({ environmentId, input: null }));
  // Older servers omit the list.
  const devices =
    access.data?.type === "snapshot" ? (access.data.payload.connectDevices ?? null) : null;
  const shown = useRef<{ toastId: string; renderedKey: string } | null>(null);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- opens, updates and closes an imperative toastManager toast to match devices this client has not announced
  useEffect(() => {
    if (devices === null) return;
    const seenThrough = readLocalStorageValue(
      CONNECT_DEVICES_SEEN_KEY,
      {},
      ConnectDevicesSeenThrough,
    )[environmentId];
    const { unseen, newest } = unseenConnectDevices(devices, seenThrough);
    const markSeen = () =>
      writeLocalStorageValue(
        CONNECT_DEVICES_SEEN_KEY,
        (current) => ({
          ...current,
          [environmentId]: Math.max(current[environmentId] ?? 0, newest),
        }),
        {},
        ConnectDevicesSeenThrough,
      );
    const close = () => {
      if (shown.current) toastManager.close(shown.current.toastId);
      shown.current = null;
    };
    if (!announce || unseen.length === 0) {
      close();
      if (seenThrough !== newest) markSeen();
      return;
    }
    const renderedKey = unseen.map((device) => device.proofKeyThumbprint).join(",");
    if (shown.current?.renderedKey === renderedKey) return;
    const [first] = unseen;
    const options = stackedThreadToast({
      type: "warning",
      title: `New device signed in to ${environmentLabel}`,
      description:
        unseen.length === 1 && first
          ? `${describeConnectDeviceClient(first)} connected through CoCode Connect. Not you? Review it.`
          : `${unseen.length} ${unseen.length === 1 ? "device" : "devices"} connected through CoCode Connect. Not you? Review them.`,
      timeout: 0,
      actionProps: {
        children: "Review",
        onClick: () => {
          markSeen();
          close();
          void navigate({ to: "/settings/access", search: { machine: environmentId } });
        },
      },
      data: {
        hideCopyButton: true,
        onClose: () => {
          markSeen();
          // A dismissed toast is gone, so the next unseen device needs a new one.
          if (shown.current?.renderedKey === renderedKey) shown.current = null;
        },
      },
    });
    if (shown.current) {
      toastManager.update(shown.current.toastId, options);
      shown.current = { toastId: shown.current.toastId, renderedKey };
    } else {
      shown.current = { toastId: toastManager.add(options), renderedKey };
    }
  });

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- closes this environment's imperative toast when it goes away
  useEffect(
    () => () => {
      if (shown.current) toastManager.close(shown.current.toastId);
    },
    [],
  );

  return null;
}

function ConnectDeviceRequestToasts({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const navigate = useNavigate();
  const access = useEnvironmentQuery(authEnvironment.accessChanges({ environmentId, input: null }));
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const connectDenial = managedCapabilityDenial(useManagedPolicy(environmentId), "connect");
  const toasts = useRef(new Map<string, { toastId: string; renderedKey: string }>());
  const [, setRetryGeneration] = useState(0);
  const offerAgainIfFailed = async (id: string, failed: Promise<boolean>) => {
    if (!(await failed)) return;
    toasts.current.delete(id);
    setRetryGeneration((generation) => generation + 1);
  };

  const requests =
    access.data?.type === "snapshot"
      ? access.data.payload.pairingLinks.flatMap((link) =>
          link.connectDeviceRequest
            ? [{ id: link.id, request: link.connectDeviceRequest, expiresAt: link.expiresAt }]
            : [],
        )
      : null;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Opens, updates and closes imperative toasts to match the waiting requests.
  useEffect(() => {
    if (requests === null) return;
    const now = Date.now();
    const live = requests.flatMap((entry) => {
      const remainingMs = DateTime.toEpochMillis(entry.expiresAt) - now;
      return remainingMs > 0 ? [{ ...entry, remainingMs }] : [];
    });
    const liveIds = new Set(live.map(({ id }) => id));
    for (const [id, tracked] of toasts.current) {
      if (liveIds.has(id)) continue;
      toastManager.close(tracked.toastId);
      toasts.current.delete(id);
    }
    for (const { id, request, remainingMs } of live) {
      const device = describeConnectDeviceClient(request);
      const renderedKey = `${request.verificationCode}:${device}:${connectDenial ?? ""}`;
      const tracked = toasts.current.get(id);
      if (tracked?.renderedKey === renderedKey) continue;
      const close = () => {
        const current = toasts.current.get(id);
        if (current) toastManager.close(current.toastId);
      };
      const options = stackedThreadToast({
        type: "info",
        title: `A device wants to connect to ${environmentLabel}`,
        description:
          connectDenial === undefined
            ? `${device}. Approve only if it shows code ${request.verificationCode}.`
            : `${device}. ${connectDenial}`,
        timeout: remainingMs,
        ...(connectDenial === undefined
          ? {
              actionProps: {
                children: "Approve",
                onClick: () => {
                  close();
                  void offerAgainIfFailed(
                    id,
                    approve({ environmentId, input: { pairingLinkId: id } }).then((result) =>
                      answerFailedAfterReport(
                        "Could not approve the device",
                        mapAtomCommandResult(result, ({ approved }) => approved),
                      ),
                    ),
                  );
                },
              },
            }
          : {}),
        data: {
          hideCopyButton: true,
          secondaryActionProps: {
            children: "Deny",
            onClick: () => {
              close();
              void offerAgainIfFailed(
                id,
                deny({ environmentId, input: { id } }).then((result) =>
                  answerFailedAfterReport(
                    "Could not deny the device",
                    mapAtomCommandResult(result, ({ revoked }) => revoked),
                  ),
                ),
              );
            },
          },
          additionalActions: [
            {
              id: "review",
              props: {
                children: "Review",
                onClick: () => void navigate({ to: "/settings/access" }),
              },
            },
          ],
        },
      });
      if (tracked) {
        toastManager.update(tracked.toastId, options);
        toasts.current.set(id, { toastId: tracked.toastId, renderedKey });
      } else {
        toasts.current.set(id, { toastId: toastManager.add(options), renderedKey });
      }
    }
  });

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Closes this environment's toasts when it stops needing approval.
  useEffect(() => {
    const tracked = toasts.current;
    return () => {
      for (const { toastId } of tracked.values()) toastManager.close(toastId);
      tracked.clear();
    };
  }, []);

  return null;
}
