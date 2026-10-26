import type { EnvironmentId } from "@cocode/contracts";
import { useCallback, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  type ConnectionCheckResult,
  type ConnectionCheckStatus,
  runConnectionCheck,
} from "./connectionCheck";
import { ConnectionStatusDot, type ConnectionStatusDotState } from "./ConnectionStatusDot";

const DOT_STATE: Record<ConnectionCheckStatus, ConnectionStatusDotState> = {
  ok: "connected",
  failed: "error",
  skipped: "available",
};

function summary(results: ReadonlyArray<ConnectionCheckResult>): string {
  const failed = results.filter((result) => result.status === "failed").length;
  return failed === 0
    ? "Everything is reachable."
    : `${failed} of ${results.length} checks failed.`;
}

export function ConnectionCheckSection(props: {
  readonly environments: ReadonlyArray<ConnectedEnvironmentSummary>;
  readonly onReconnect: (environmentId: EnvironmentId) => void;
}) {
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ReadonlyArray<ConnectionCheckResult> | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  const handleCheck = useCallback(async () => {
    setRunning(true);
    try {
      for (const environment of props.environments) {
        if (environment.isEnabled && environment.connectionState !== "connected") {
          props.onReconnect(environment.environmentId);
        }
      }
      const config = resolveCloudPublicConfig();
      setResults(
        await runConnectionCheck({
          supabaseUrl: config.supabase.url,
          supabasePublishableKey: config.supabase.publishableKey,
          relayUrl: config.relay.url,
          environments: props.environments,
        }),
      );
      setCheckedAt(new Date());
    } finally {
      setRunning(false);
    }
  }, [props]);

  return (
    <SettingsSection title="Connection check">
      <View className="gap-3 bg-grouped-card px-4 py-3.5">
        <Text className="text-sm text-foreground-muted">
          Tests the sign-in service, the CoCode Connect relay and each paired server.
        </Text>
        {results ? (
          <View accessibilityLiveRegion="polite" className="gap-2.5">
            <Text className="text-sm font-cocode-bold text-foreground">
              {summary(results)}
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
          label={results ? "Check again" : "Check connection"}
          loading={running}
          onPress={() => void handleCheck()}
          tone="secondary"
        />
      </View>
    </SettingsSection>
  );
}
