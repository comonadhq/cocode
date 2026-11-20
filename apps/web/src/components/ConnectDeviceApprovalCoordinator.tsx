import { useNavigate } from "@tanstack/react-router";
import { connectDeviceApprovalSetting } from "@cocode/client-runtime/state/auth";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  type EnvironmentId,
  managedCapabilityDenial,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef, useState } from "react";

import { authEnvironment } from "../state/auth";
import { useEnvironments } from "../state/environments";
import { useManagedPolicy } from "../state/managedPolicy";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { describeConnectDeviceClient } from "./settings/ConnectionsSettings.logic";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

export function ConnectDeviceApprovalCoordinator() {
  const { environments } = useEnvironments();
  return environments.map((environment) =>
    environment.connection.phase === "connected" &&
    connectDeviceApprovalSetting(environment.serverConfig) === true ? (
      <EnvironmentConnectDeviceRequests
        key={environment.environmentId}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
      />
    ) : null,
  );
}

function EnvironmentConnectDeviceRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const canApprove = useEnvironmentScope(props.environmentId, AuthAccessWriteScope);
  return canApprove ? <ConnectDeviceRequestToasts {...props} /> : null;
}

async function failedAfterReport(
  title: string,
  action: () => Promise<AtomCommandResult<unknown, unknown>>,
): Promise<boolean> {
  const result = await action();
  if (result._tag !== "Failure") return false;
  if (!isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  }
  return true;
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
                    failedAfterReport("Could not approve the device", () =>
                      approve({ environmentId, input: { pairingLinkId: id } }),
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
                failedAfterReport("Could not deny the device", () =>
                  deny({ environmentId, input: { id } }),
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
