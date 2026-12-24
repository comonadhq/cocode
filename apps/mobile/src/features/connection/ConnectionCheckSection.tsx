import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { mSource, msg, T, useGT, useMessages, type M } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  type ConnectionCheckResult,
  type ConnectionCheckStatus,
  checkEnvironments,
  checkRelay,
  checkSignIn,
} from "./connectionCheck";
import { ConnectionStatusDot, type ConnectionStatusDotState } from "./ConnectionStatusDot";

const DOT_STATE: Record<ConnectionCheckStatus, ConnectionStatusDotState> = {
  ok: "connected",
  failed: "error",
  skipped: "available",
};

function summary(results: ReadonlyArray<ConnectionCheckResult>, resolve: M = mSource): string {
  const failed = results.filter((result) => result.status === "failed").length;
  return failed === 0
    ? resolve(msg("Everything is reachable."))
    : resolve(msg`${{ failed }} of ${{ total: results.length }} checks failed.`);
}

const SETTLE_TIMEOUT_MS = 6_000;
const SETTLE_POLL_MS = 500;

function isSettling(environment: ConnectedEnvironmentSummary): boolean {
  return (
    environment.isEnabled &&
    (environment.connectionState === "connecting" || environment.connectionState === "reconnecting")
  );
}

async function collectResults(
  currentEnvironments: () => ReadonlyArray<ConnectedEnvironmentSummary>,
  resolve: M = mSource,
): Promise<ReadonlyArray<ConnectionCheckResult>> {
  const config = resolveCloudPublicConfig();
  const services = Promise.all([
    checkSignIn(
      {
        supabaseUrl: config.supabase.url,
        supabasePublishableKey: config.supabase.publishableKey,
      },
      resolve,
    ),
    checkRelay({ relayUrl: config.relay.url }, resolve),
  ]);
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  await new Promise((resolveTimer) => setTimeout(resolveTimer, SETTLE_POLL_MS));
  while (Date.now() < deadline && currentEnvironments().some(isSettling)) {
    await new Promise((resolveTimer) => setTimeout(resolveTimer, SETTLE_POLL_MS));
  }
  return [...(await services), ...checkEnvironments(currentEnvironments(), resolve)];
}

export function ConnectionCheckSection(props: {
  readonly environments: ReadonlyArray<ConnectedEnvironmentSummary>;
  readonly onReconnect: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ReadonlyArray<ConnectionCheckResult> | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  // Reconnects land through props while the check runs; read the latest state, not a snapshot.
  const environmentsRef = useRef(props.environments);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- keeps the latest environments for the running check, which reads them after each await
  useEffect(() => {
    environmentsRef.current = props.environments;
  }, [props.environments]);

  const handleCheck = useCallback(() => {
    setRunning(true);
    for (const environment of props.environments) {
      if (environment.isEnabled && environment.connectionState !== "connected") {
        props.onReconnect(environment.environmentId);
      }
    }
    void collectResults(() => environmentsRef.current, m)
      .then((next) => {
        setResults(next);
        setCheckedAt(new Date());
      })
      .finally(() => setRunning(false));
  }, [m, props]);

  return (
    <SettingsSection title={gt`Connection check`}>
      <View className="gap-3 bg-grouped-card px-4 py-3.5">
        <Text className="text-sm text-foreground-muted">
          <T>Tests the sign-in service, the CoCode Connect relay and each paired server.</T>
        </Text>
        {results ? (
          <View accessibilityLiveRegion="polite" className="gap-2.5">
            <Text className="text-sm font-cocode-bold text-foreground">
              {summary(results, m)}
              {checkedAt ? (
                <Text className="text-xs text-foreground-muted">
                  {` · ${checkedAt.toLocaleTimeString()}`}
                </Text>
              ) : null}
            </Text>
            {results.map((result) => (
              <View
                key={result.id}
                accessible
                accessibilityLabel={`${result.label}: ${result.status}. ${result.detail}`}
                className="flex-row items-start gap-2"
              >
                <View style={{ paddingTop: 6 }}>
                  <ConnectionStatusDot state={DOT_STATE[result.status]} pulse={false} size={8} />
                </View>
                <View className="min-w-0 flex-1">
                  <Text className="text-sm text-foreground">{result.label}</Text>
                  <Text
                    className={
                      result.status === "failed"
                        ? "text-xs text-danger-foreground"
                        : "text-xs text-foreground-muted"
                    }
                    selectable
                  >
                    {result.detail}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}
        <Button
          disabled={running}
          fullWidth
          label={results ? gt`Check again` : gt`Check connection`}
          loading={running}
          onPress={handleCheck}
          tone="secondary"
        />
      </View>
    </SettingsSection>
  );
}
