import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import {
  hostRequestObservedLabel,
  type Listing,
  PROFILE_LABELS,
  requestFacts,
  staleListText,
  verifiedHostRequestCode,
  type HostRequestDecision,
  managedRelaySessionAtom,
} from "@cocode/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import type { RelayHostRequest } from "@cocode/contracts/relay";
import { MonitorSmartphoneIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useEffectEvent, useId, useState, useSyncExternalStore } from "react";

import {
  decideManagedRelayHostRequestCommand,
  useManagedRelayHostRequests,
  useHostRequestNotice,
} from "../../cloud/managedRelayState";
import { relayFailureReason } from "../../cloud/relayFailureReason";
import { useClientSettings, useClientSettingsHydrated } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useAtomCommand } from "../../state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import {
  LoadFailureRow,
  ProblemRow,
  ProfileRow,
  useFailedUntilAnswered,
} from "../settings/profile/ProfileRow";
import { SettingsSection } from "../settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

function useHostRequestDecision(accountId: string | null) {
  const m = useMessages();
  const decide = useAtomCommand(decideManagedRelayHostRequestCommand, { reportFailure: false });
  const [busy, setBusy] = useState(false);

  const run = async (request: RelayHostRequest, decision: HostRequestDecision) => {
    if (!accountId || busy) return;
    setBusy(true);
    const result = await decide({ accountId, request, decision });
    setBusy(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: m(
        decision === "approve"
          ? PROFILE_LABELS.requests.addFailed
          : PROFILE_LABELS.requests.rejectFailed,
      ),
      description:
        relayFailureReason(cause, m) ??
        thrownErrorMessage(cause, m) ??
        m(PROFILE_LABELS.page.tryLater),
    });
  };

  return { busy, run };
}

function HostRequestDetails({ request }: { readonly request: RelayHostRequest }) {
  const observed = hostRequestObservedLabel(request);
  const { platform, arch } = request.reported;
  return (
    <>
      <p>
        <T>
          Reported: <Var>{platform}</Var> <Var>{arch}</Var>, CoCode{" "}
          <Var>{request.reported.version}</Var>
        </T>
      </p>
      {observed ? (
        <p>
          <T>
            Seen from <Var>{observed}</Var>
          </T>
        </p>
      ) : null}
    </>
  );
}

export function DesktopHostRequestNotice() {
  const enabled = useClientSettings((settings) => settings.hostRequestNotificationsEnabled);
  const hydrated = useClientSettingsHydrated();
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId;
  return hydrated && enabled && accountId ? (
    <HostRequestWatcher key={accountId} accountId={accountId} />
  ) : null;
}

function HostRequestWatcher({ accountId }: { readonly accountId: string }) {
  const { notice, review, mute } = useHostRequestNotice(accountId);
  const { busy, run } = useHostRequestDecision(accountId);
  const gt = useGT();
  const toast = notice?.kind === "toast" ? notice.request : null;
  const hostName = toast?.reported.hostName;
  const requestId = toast?.requestId;
  const onReview = useEffectEvent(() => review(toast));
  const onDismiss = useEffectEvent(mute);
  const title = gt`Add machine to CoCode Connect?`;
  const reviewLabel = gt({
    context: "verb, review a machine's request to join CoCode Connect",
  })`Review`;
  const nameLabel = gt`Reported name`;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- keep one toast until the request is reviewed, dismissed or withdrawn
  useEffect(() => {
    if (!requestId) return;
    let active = true;
    const id = toastManager.add({
      type: "info",
      title,
      description: (
        <span className="block truncate">
          {nameLabel} · <bdi>{hostName}</bdi>
        </span>
      ),
      timeout: 0,
      actionProps: {
        children: reviewLabel,
        "aria-haspopup": "dialog",
        className: "static! after:absolute after:inset-0",
        onClick: () => {
          if (active) onReview();
        },
      },
      onClose: () => {
        if (active) onDismiss();
      },
    });
    return () => {
      active = false;
      toastManager.close(id);
    };
  }, [requestId, hostName, title, reviewLabel, nameLabel]);

  if (notice?.kind !== "review") return null;
  const { request, code } = notice;
  return (
    <DialogWindow onWindowClosed={() => review(null)}>
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) mute();
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription render={<div />}>
              {code ? (
                <>
                  <p
                    className="font-mono text-2xl font-semibold tracking-wider text-foreground"
                    dir="ltr"
                  >
                    {code}
                  </p>
                  <p className="mt-1 text-foreground">
                    <T>Add it only if the machine shows this code.</T>
                  </p>
                </>
              ) : (
                <p className="mt-4 text-destructive-foreground" role="alert">
                  <T>This request's key does not match. Reject it.</T>
                </p>
              )}
              <p className="mt-4">
                {gt`Reported name`} · <bdi>{request.reported.hostName}</bdi>
              </p>
              <HostRequestDetails request={request} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="ghost" disabled={busy} onClick={mute}>
              <T>Not now</T>
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void run(request, "reject")}>
              <T>Reject</T>
            </Button>
            {code ? (
              <Button disabled={busy} onClick={() => void run(request, "approve")}>
                <T>Add machine</T>
              </Button>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </DialogWindow>
  );
}

/** Machines asking to join this account through `cocode connect --for`. Hidden when there are none. */
export function CoCodeConnectHostRequests({
  requests,
  offline,
}: {
  readonly requests: Listing<RelayHostRequest>;
  readonly offline: boolean;
}) {
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const isVisible = useSyncExternalStore(
    subscribeDocumentActivity,
    () => getDocumentActivity().visible,
  );
  const { accountId, refresh } = useManagedRelayHostRequests({ poll: isVisible });
  const { busy, run } = useHostRequestDecision(accountId);
  const refreshKind = requests.kind === "loaded" ? requests.refresh.kind : "idle";
  const isStale = useFailedUntilAnswered(refreshKind);
  const rows = requests.kind === "loaded" ? requests.rows : [];
  if (requests.kind !== "failed" && rows.length === 0) return null;
  const title = m(PROFILE_LABELS.requests.title);
  return (
    <SettingsSection id="cocode-connect-host-requests" aria-label={title} title={title}>
      {requests.kind === "failed" ? (
        <LoadFailureRow
          failure={requests.failure}
          busy={requests.retrying}
          disabled={offline}
          onRetry={refresh}
        />
      ) : null}
      {requests.kind === "loaded" && isStale ? (
        <ProblemRow
          title={staleListText(requests.loadedAt, nowMs, m)}
          busy={refreshKind === "running"}
          disabled={offline}
          onRetry={refresh}
        />
      ) : null}
      {rows.map((request) => (
        <HostRequestRow
          key={request.requestId}
          request={request}
          facts={requestFacts(request, nowMs, m)}
          busy={busy}
          offline={offline}
          onDecide={(decision) => void run(request, decision)}
        />
      ))}
    </SettingsSection>
  );
}

function HostRequestRow({
  request,
  facts,
  busy,
  offline,
  onDecide,
}: {
  readonly request: RelayHostRequest;
  readonly facts: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly offline: boolean;
  readonly onDecide: (decision: HostRequestDecision) => void;
}) {
  const m = useMessages();
  const titleId = useId();
  const labels = PROFILE_LABELS.requests;
  const code = verifiedHostRequestCode(request);
  const isPending = request.status === "pending";
  return (
    <ProfileRow
      icon={<MonitorSmartphoneIcon />}
      title={request.reported.hostName}
      titleId={titleId}
      side={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            aria-describedby={titleId}
            disabled={offline}
            aria-disabled={busy || undefined}
            onClick={() => onDecide("reject")}
          >
            {m(labels.reject)}
          </Button>
          {isPending && code ? (
            <Button
              size="xs"
              aria-describedby={titleId}
              disabled={offline}
              aria-disabled={busy || undefined}
              onClick={() => onDecide("approve")}
            >
              {m(labels.add)}
            </Button>
          ) : null}
        </div>
      }
    >
      <div>
        {facts.map((fact) => (
          <p key={fact}>{fact}</p>
        ))}
      </div>
      {code ? (
        <>
          <p dir="ltr" className="font-mono text-sm font-medium text-foreground">
            {code}
          </p>
          <p role="status">{m(isPending ? labels.compareCode : labels.approved)}</p>
        </>
      ) : (
        <p role="alert" className="text-destructive-foreground">
          {m(labels.keyMismatch)}
        </p>
      )}
    </ProfileRow>
  );
}
