import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextPage,
  managedRelaySessionAtom,
  type SharedContextAccount,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { useNavigation } from "@react-navigation/native";
import { mSource, msg, useGT, useMessages, type M } from "gt-react-native";
import { useEffect, useMemo } from "react";
import { View } from "react-native";

import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import { ListRow } from "../../../components/ui/ListRow";
import { appAtomRegistry } from "../../../state/atom-registry";
import { readManagedRelayLinkedAtByEnvironment } from "../../cloud/managedRelayState";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { SettingsSection } from "../components/SettingsSection";
import { SharedContextFlowNotice, SharedContextFlowSheet } from "./SharedContextFlowSheet";
import { DetailRow } from "./SharedContextRows";
import {
  MOBILE_LOCK_POLICY,
  overviewOnlyAccountData,
  requestSharedContextFocus,
  sharedContextSessionKey,
  winningCachedCheckForEnvironment,
} from "./screenState";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { useSharedContextFlow } from "./useSharedContextFlow";

const shortDateTime = (at: DateTime.Utc) =>
  DateTime.toDate(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function formatEnvironmentSyncDetail(
  sync: SharedContextPage.EnvironmentSync,
  resolve: M = mSource,
): string | null {
  switch (sync.kind) {
    case "unknown":
      return null;
    case "current":
      return sync.source === "relay"
        ? resolve(msg`In sync with your account as of ${{ time: shortDateTime(sync.asOf) }}.`)
        : resolve(
            msg`In sync with your account. ${{ checked: SharedContextPage.LABELS.checked(shortDateTime(sync.checkedAt)) }}.`,
          );
    case "behind":
      return sync.source === "relay"
        ? resolve(msg`Behind your account as of ${{ time: shortDateTime(sync.asOf) }}.`)
        : resolve(
            msg`Behind your account. ${{ checked: SharedContextPage.LABELS.checked(shortDateTime(sync.checkedAt)) }}.`,
          );
    case "held":
      return resolve(
        msg`Sync held. ${{ checked: SharedContextPage.LABELS.checked(shortDateTime(sync.checkedAt)) }}.`,
      );
    case "unreachable":
      return resolve(
        msg`Cannot reach your CoCode account. ${{ checked: SharedContextPage.LABELS.checked(shortDateTime(sync.checkedAt)) }}.`,
      );
    default: {
      const unhandled: never = sync;
      return unhandled;
    }
  }
}

export function SharedContextEnvironmentSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
}) {
  if (!hasCloudPublicConfig()) return null;
  return <ConfiguredSharedContextEnvironmentSection {...props} />;
}

function ConfiguredSharedContextEnvironmentSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
}) {
  const navigation = useNavigation();
  const view = useAtomValue(sharedContextAccount.accountAtom);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- revalidates stale overview cache on mount
  useEffect(() => {
    sharedContextAccount.revalidate(appAtomRegistry);
  }, []);

  const openManage = () => {
    const session =
      view.kind === "signed-out" ? appAtomRegistry.get(managedRelaySessionAtom) : view.session;
    requestSharedContextFocus({
      view: "devices",
      section: "environments",
      sessionKey: sharedContextSessionKey(session),
    });
    navigation.navigate("SettingsSharedContext");
  };

  const nonReadyState =
    view.kind === "ready" ? null : SharedContextPage.describeView(view, hasCloudPublicConfig());

  return (
    <SettingsSection title={SharedContextPage.VOCABULARY.sharedContext.term}>
      {view.kind === "ready" ? (
        <ReadyEnvironmentControls
          key={view.sessionKey}
          view={view}
          environmentId={props.environmentId}
          environmentLabel={props.environmentLabel}
          connected={props.connected}
        />
      ) : nonReadyState === null ? null : (
        <DetailRow
          live
          title={nonReadyState.title}
          description={
            nonReadyState.kind === "failed" || nonReadyState.kind === "signed-out"
              ? nonReadyState.detail
              : null
          }
        />
      )}
      <View className="border-t border-border-subtle">
        <ListRow icon="brain" label={SharedContextPage.LABELS.manage} onPress={openManage} />
      </View>
    </SettingsSection>
  );
}

function ReadyEnvironmentControls(props: {
  readonly view: Extract<
    SharedContextAccount.SharedContextAccountOverview,
    { readonly kind: "ready" }
  >;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
}) {
  const { view, environmentId, environmentLabel, connected } = props;
  const gt = useGT();
  const m = useMessages();
  const cachedChecks = useAtomValue(sharedContextAccount.checksAtom);
  const { runner, state, checking, busy } = useSharedContextFlow(view.session);
  const sharedEnvironments = useSharedContextEnvironments();
  const data = useMemo(() => overviewOnlyAccountData(view.overview), [view.overview]);

  const access: SharedContextFlow.EnvironmentAccess = sharedEnvironments.access.find(
    (item) => item.environmentId === environmentId,
  ) ?? {
    environmentId,
    name: environmentLabel,
    connected,
    canWriteSettings: false,
    canReadFiles: false,
  };
  const check = winningCachedCheckForEnvironment({
    partition: view.partition,
    checks: cachedChecks,
    overview: view.overview,
    environmentId,
    linkedAtByEnvironment: sharedEnvironments.linkedAtByEnvironment,
  });
  const controls = SharedContextPage.environmentControls({
    account: view,
    environment: access,
    check,
  });

  const binding = view.overview.environments.find((item) => item.environmentId === environmentId);
  const localProject = sharedEnvironments.projects.find(
    (project) => project.environmentId === environmentId,
  );
  const checkTarget: SharedContextFlow.CheckTarget | null =
    binding !== undefined &&
    access.connected &&
    access.canWriteSettings &&
    localProject !== undefined
      ? {
          environmentId,
          name: access.name,
          projectId: localProject.localProjectId,
          accountId: view.overview.accountId,
        }
      : null;

  const isChecking = checking.environments.has(environmentId);
  const rowKey = `env-detail:${environmentId}`;
  const disabled =
    view.pending ||
    view.refreshing ||
    state.pending ||
    SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, busy, rowKey);
  const checkFailedText = check?.outcome.kind === "failed" ? check.outcome.message : null;
  const checkBlocker =
    binding === undefined || checkTarget !== null
      ? null
      : !access.connected
        ? gt`Connect to ${{ name: access.name }} from this device first.`
        : !access.canWriteSettings
          ? gt`Connect to ${{ name: access.name }} with settings access first.`
          : gt`No project on ${{ name: access.name }}.`;

  return (
    <>
      <DetailRow
        title={access.name}
        status={controls.status}
        description={formatEnvironmentSyncDetail(controls.sync, m)}
        notes={[
          checkBlocker,
          checkFailedText,
          isChecking ? SharedContextPage.LABELS.checking : null,
        ]}
      >
        {binding === undefined ? null : (
          <ControlPill
            variant="pill"
            label={gt`Check environment`}
            accessibilityLabel={gt`Check ${{ name: access.name }}`}
            disabled={disabled || isChecking || checkTarget === null}
            onPress={() => {
              if (checkTarget === null) return;
              void runner.checkEnvironments("environment", [checkTarget], {
                partition: view.partition,
                overview: view.overview,
                overviewLoadedAt: view.checkedAt,
                linkedAtByEnvironment: sharedEnvironments.linkedAtByEnvironment,
                getLinkedAtByEnvironment: readManagedRelayLinkedAtByEnvironment,
              });
            }}
          />
        )}
        {controls.clearHeld === null ? null : (
          <Button
            label={controls.clearHeld.intent.label}
            accessibilityLabel={controls.clearHeld.name}
            tone="danger"
            disabled={disabled || !access.connected || !access.canWriteSettings}
            onPress={() => {
              if (controls.clearHeld !== null) {
                void runner.runRow(rowKey, controls.clearHeld.intent, data);
              }
            }}
          />
        )}
      </DetailRow>
      <SharedContextFlowNotice state={state} runner={runner} inset />
      <SharedContextFlowSheet
        state={state}
        runner={runner}
        data={data}
        session={view.session}
        context={{ projects: sharedEnvironments.projects }}
        environments={sharedEnvironments.access}
      />
    </>
  );
}
