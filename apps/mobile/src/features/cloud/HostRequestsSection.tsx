import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import {
  hostRequestObservedLabel,
  verifiedHostRequestCode,
  type HostRequestDecision,
} from "@cocode/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import type { RelayHostRequest } from "@cocode/contracts/relay";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import * as Dialog from "../../components/ui/Dialog";
import { useNowMinuteMs } from "../../lib/clock";
import { relativeTime } from "../../lib/time";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  decideManagedRelayHostRequestCommand,
  useManagedRelayHostRequests,
} from "./managedRelayState";

export function HostRequestsSection() {
  const now = useNowMinuteMs();
  const requests = useManagedRelayHostRequests();
  const decide = useAtomCommand(decideManagedRelayHostRequestCommand, { reportFailure: false });
  const [pendingId, setPendingId] = useState<string | null>(null);

  const list = requests.data ?? [];
  if (list.length === 0 && !requests.error) return null;

  const run = async (request: RelayHostRequest, decision: HostRequestDecision) => {
    if (!requests.accountId || pendingId) return;
    setPendingId(request.requestId);
    const result = await decide({ accountId: requests.accountId, request, decision });
    setPendingId(null);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    Dialog.alert(
      decision === "approve" ? "Could not add machine" : "Could not reject machine",
      cause instanceof Error
        ? (errorDisplayMessage(cause) ?? cause.message)
        : "Try again in a moment.",
    );
  };

  return (
    <>
      <Text className="min-h-4 border-b border-border px-6 pt-8 pb-4 text-xs font-medium tracking-[0.3px] text-foreground-muted uppercase">
        Machines waiting to join
      </Text>
      {requests.error ? (
        <View className="flex-row items-center gap-3 border-b border-border px-6 py-4">
          <Text className="min-w-0 flex-1 text-sm text-destructive">{requests.error}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={requests.refresh}
            className="min-h-[44px] min-w-[44px] items-center justify-center active:opacity-60"
          >
            <Text className="text-base font-semibold text-foreground">Retry</Text>
          </Pressable>
        </View>
      ) : null}
      {list.map((request) => {
        const code = verifiedHostRequestCode(request);
        const observed = hostRequestObservedLabel(request);
        const { hostName, platform, arch, version } = request.reported;
        const busy = pendingId !== null;
        return (
          <View
            key={request.requestId}
            collapsable={false}
            className="gap-1 border-b border-border px-6 py-4"
          >
            <Text className="text-base text-foreground" numberOfLines={1}>
              {hostName}
            </Text>
            <Text className="text-sm text-foreground-muted">
              Reported: {platform} {arch}, CoCode {version}
            </Text>
            {observed ? (
              <Text className="text-sm text-foreground-muted">Seen from {observed}</Text>
            ) : null}
            <Text className="text-sm text-foreground-muted">
              Requested {relativeTime(request.createdAt, now)}
            </Text>
            {code ? (
              <>
                <Text selectable className="pt-1 font-mono text-base text-foreground">
                  {code}
                </Text>
                <Text className="text-sm text-foreground-muted">
                  {request.status === "pending"
                    ? "Add it only if the machine shows this code."
                    : "Waiting for the machine to connect"}
                </Text>
              </>
            ) : (
              <Text className="pt-1 text-sm text-destructive">
                This request's key does not match. Reject it.
              </Text>
            )}
            <View className="flex-row items-center justify-end gap-6">
              {pendingId === request.requestId ? (
                <AppActivityIndicator colorClassName="accent-foreground-muted" size="small" />
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void run(request, "reject")}
                    className="min-h-[44px] min-w-[44px] items-center justify-center active:opacity-60 disabled:opacity-50"
                  >
                    <Text className="text-base text-foreground-muted">Reject</Text>
                  </Pressable>
                  {request.status === "pending" && code ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => void run(request, "approve")}
                      className="min-h-[44px] min-w-[44px] items-center justify-center active:opacity-60 disabled:opacity-50"
                    >
                      <Text className="text-base font-semibold text-foreground">Add machine</Text>
                    </Pressable>
                  ) : null}
                </>
              )}
            </View>
          </View>
        );
      })}
    </>
  );
}
