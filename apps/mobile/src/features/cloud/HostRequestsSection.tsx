import { errorDisplayMessage, resolveMarkedText } from "@cocode/client-runtime/errors";
import {
  type HostRequestDecision,
  PROFILE_LABELS,
  requestFacts,
  verifiedHostRequestCode,
} from "@cocode/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import type { RelayHostRequest } from "@cocode/contracts/relay";
import { useMessages } from "gt-react-native";
import { type ComponentRef, useEffect, useEffectEvent, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useNowMinuteMs } from "../../lib/clock";
import { moveAccessibilityFocus } from "../../lib/moveAccessibilityFocus";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { DetailRow } from "../settings/sharedContext/SharedContextRows";
import {
  decideManagedRelayHostRequestCommand,
  useManagedRelayHostRequests,
} from "./managedRelayState";

const LABELS = PROFILE_LABELS.requests;

interface Decision {
  readonly requestId: string;
  readonly decision: HostRequestDecision;
}

/** Machines asking to join this account through `cocode connect --for`. Hidden when there are none. */
export function HostRequestsSection(props: {
  readonly visible: boolean;
  readonly offline: boolean;
  readonly onEmptied: () => void;
}) {
  const m = useMessages();
  const now = useNowMinuteMs(props.visible);
  const requests = useManagedRelayHostRequests({ poll: props.visible });
  const decide = useAtomCommand(decideManagedRelayHostRequestCommand, { reportFailure: false });
  const section = useRef<ComponentRef<typeof View>>(null);
  const [pending, setPending] = useState<Decision | null>(null);
  const [decided, setDecided] = useState<ReadonlyArray<Decision>>([]);
  const [retrying, setRetrying] = useState(false);
  if (retrying && !requests.isPending) setRetrying(false);

  const rejectedIds = decided.flatMap(({ requestId, decision }) =>
    decision === "reject" ? [requestId] : [],
  );
  const list = (requests.data ?? []).filter(({ requestId }) => !rejectedIds.includes(requestId));
  const problem = props.offline
    ? null
    : requests.i18nError === undefined
      ? requests.error
      : resolveMarkedText(requests.i18nError, m);
  const isEmpty = list.length === 0 && problem === null;

  const followDecision = useEffectEvent((decision: HostRequestDecision) => {
    if (!props.visible) return;
    if (decision === "approve") AccessibilityInfo.announceForAccessibility(m(LABELS.approved));
    else if (isEmpty) props.onEmptied();
    else moveAccessibilityFocus(section);
  });
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- VoiceOver loses its focus with the row or button that a decision removes, so this runs after they left the screen
  useEffect(() => {
    const last = decided.at(-1);
    if (last !== undefined) followDecision(last.decision);
  }, [decided]);

  if (isEmpty) return null;

  const run = async (request: RelayHostRequest, decision: HostRequestDecision) => {
    if (!requests.accountId || pending) return;
    const { requestId } = request;
    setPending({ requestId, decision });
    const result = await decide({ accountId: requests.accountId, request, decision });
    setPending(null);
    if (result._tag === "Success") {
      setDecided((current) => [...current, { requestId, decision }]);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    Dialog.alert(
      m(decision === "approve" ? LABELS.addFailed : LABELS.rejectFailed),
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(PROFILE_LABELS.page.tryLater),
    );
  };

  return (
    <View ref={section} collapsable={false}>
      <SettingsSection separated title={m(LABELS.title)}>
        {problem === null ? null : (
          <DetailRow live={props.visible} title={problem}>
            <Button
              label={m(PROFILE_LABELS.page.retry)}
              loading={retrying}
              onPress={() => {
                setRetrying(true);
                requests.refresh();
              }}
            />
          </DetailRow>
        )}
        {list.map((request) => {
          const code = verifiedHostRequestCode(request);
          const { hostName } = request.reported;
          const action = (decision: HostRequestDecision) => ({
            accessibilityHint: hostName,
            loading: pending?.requestId === request.requestId && pending.decision === decision,
            disabled: props.offline || pending !== null,
            onPress: () => void run(request, decision),
          });
          return (
            <View key={request.requestId} collapsable={false} className="gap-1 p-4">
              <Text textRole="body">{hostName}</Text>
              {requestFacts(request, now, m).map((fact) => (
                <Text key={fact} textRole="footnote" className="text-foreground-muted">
                  {fact}
                </Text>
              ))}
              {code === null ? (
                <Text textRole="footnote" className="mt-2 text-danger-foreground">
                  {m(LABELS.keyMismatch)}
                </Text>
              ) : (
                <>
                  <Text selectable textRole="body" className="mt-2 font-mono">
                    {code}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {m(request.status === "pending" ? LABELS.compareCode : LABELS.approved)}
                  </Text>
                </>
              )}
              <View className="mt-3 flex-row flex-wrap justify-end gap-2">
                <Button label={m(LABELS.reject)} {...action("reject")} />
                {request.status === "pending" && code !== null ? (
                  <Button tone="primary" label={m(LABELS.add)} {...action("approve")} />
                ) : null}
              </View>
            </View>
          );
        })}
      </SettingsSection>
    </View>
  );
}
