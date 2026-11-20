import { connectDeviceApprovalSetting } from "@cocode/client-runtime/state/auth";
import {
  AuthAccessWriteScope,
  type AuthPairingLink,
  type EnvironmentId,
  managedCapabilityDenial,
} from "@cocode/contracts";
import { useEffect, useEffectEvent } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { authEnvironment } from "../../state/auth";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type ConnectDeviceApprovalPrompt,
  connectDeviceApprovalPrompts,
  createApprovalPromptQueue,
} from "./connectDeviceApproval";

export function ConnectDeviceApprovalCoordinator() {
  const { environments } = useEnvironments();
  const requiring = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      connectDeviceApprovalSetting(environment.serverConfig) === true,
  );
  const managed = useEnvironmentsWithScope(requiring, AuthAccessWriteScope);
  return (
    <>
      {requiring
        .filter((environment) => managed.has(environment.environmentId))
        .map((environment) => (
          <EnvironmentApprovalWatcher
            key={environment.environmentId}
            environmentId={environment.environmentId}
            environmentLabel={environment.label}
            managedReason={managedCapabilityDenial(
              environment.serverConfig?.managedPolicy,
              "connect",
            )}
          />
        ))}
    </>
  );
}

type ApprovalAnswer = "done" | "failed" | "expiredOrAnswered";

interface QueuedApprovalPrompt extends ConnectDeviceApprovalPrompt {
  readonly environmentId: EnvironmentId;
  readonly approve: () => Promise<ApprovalAnswer>;
  readonly deny: () => Promise<ApprovalAnswer>;
}

const watchedEnvironments = new Set<EnvironmentId>();

const approvalPrompts = createApprovalPromptQueue<QueuedApprovalPrompt>((prompt, answer) => {
  const respond = (action: () => Promise<ApprovalAnswer>, failure: string) => () =>
    void action().then((outcome) => {
      if (outcome === "done" || !watchedEnvironments.has(prompt.environmentId)) {
        return answer("done");
      }
      if (outcome === "expiredOrAnswered") {
        return Dialog.alert(
          "Request no longer waiting",
          "It expired or was answered elsewhere.",
          [{ text: "OK", onPress: () => answer("done") }],
          { onDismiss: () => answer("done") },
        );
      }
      Dialog.alert(
        failure,
        "The request is still waiting. Try again.",
        [
          {
            text: "OK",
            onPress: () => answer(watchedEnvironments.has(prompt.environmentId) ? "retry" : "done"),
          },
        ],
        { onDismiss: () => answer("later") },
      );
    });
  Dialog.alert(
    prompt.title,
    prompt.message,
    [
      { text: "Deny", onPress: respond(prompt.deny, "Could not deny the device") },
      prompt.approvable
        ? { text: "Approve", onPress: respond(prompt.approve, "Could not approve the device") }
        : { text: "OK", onPress: () => answer("done") },
    ],
    { cancelable: false, onDismiss: () => answer("later") },
  );
});

function EnvironmentApprovalWatcher(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly managedReason: string | undefined;
}) {
  const access = useEnvironmentQuery(
    authEnvironment.accessChanges({ environmentId: props.environmentId, input: null }),
  );
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const pairingLinks =
    access.data?.type === "snapshot" ? access.data.payload.pairingLinks : undefined;

  const offerPrompts = useEffectEvent((links: ReadonlyArray<AuthPairingLink>) => {
    const prompts = connectDeviceApprovalPrompts({
      environmentLabel: props.environmentLabel,
      pairingLinks: links,
      shownIds: approvalPrompts.known,
      managedReason: props.managedReason,
    });
    approvalPrompts.offer(
      prompts.map((prompt) => ({
        ...prompt,
        environmentId: props.environmentId,
        approve: () =>
          approve({
            environmentId: props.environmentId,
            input: { pairingLinkId: prompt.pairingLinkId },
          }).then((result) =>
            result._tag !== "Success"
              ? "failed"
              : result.value.approved
                ? "done"
                : "expiredOrAnswered",
          ),
        deny: () =>
          deny({ environmentId: props.environmentId, input: { id: prompt.pairingLinkId } }).then(
            (result) =>
              result._tag !== "Success"
                ? "failed"
                : result.value.revoked
                  ? "done"
                  : "expiredOrAnswered",
          ),
      })),
    );
  });
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Registers this host with the module-level prompt queue and drops its prompts when it goes away.
  useEffect(() => {
    const environmentId = props.environmentId;
    watchedEnvironments.add(environmentId);
    return () => {
      watchedEnvironments.delete(environmentId);
      approvalPrompts.drop((prompt) => prompt.environmentId === environmentId);
    };
  }, [props.environmentId]);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- A new request on the access stream opens a native alert.
  useEffect(() => {
    if (pairingLinks !== undefined) offerPrompts(pairingLinks);
  }, [pairingLinks]);

  return null;
}
