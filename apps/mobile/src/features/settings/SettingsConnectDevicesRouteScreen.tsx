import { connectDeviceRows, type ConnectDeviceRow } from "@cocode/client-runtime/connect-devices";
import { connectDeviceApprovalSetting } from "@cocode/client-runtime/state/auth";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@cocode/client-runtime/state/runtime";
import { AuthAccessReadScope, AuthAccessWriteScope } from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { isManagedSettingPath, managedCapabilityDenial } from "@cocode/contracts/managedPolicy";
import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource, msg, T, useGT, useMessages, Var, type M } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { StatusPill } from "../../components/StatusPill";
import { appAtomRegistry } from "../../state/atom-registry";
import { authEnvironment } from "../../state/auth";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  deriveConnectDeviceApprovalSwitchState,
  executeConnectDeviceRevoke,
  planConnectDeviceRevokeAlert,
  type ConnectDeviceMutationResult,
  type LiveConnectDeviceTargetState,
} from "../connection/connectDeviceSettings";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const ACCESS_REFRESH_WAIT_MS = 2_500;

function formatTrustedTimestamp(approvedAt: DateTime.Utc): string {
  return DateTime.toDate(approvedAt).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function toMutationResult(
  result: AtomCommandResult<unknown, unknown>,
  resolve: M = mSource,
): ConnectDeviceMutationResult {
  if (result._tag === "Success") return { ok: true };
  if (isAtomCommandInterrupted(result)) {
    return {
      ok: false,
      interrupted: true,
      message: resolve(msg("The connection dropped before this finished.")),
    };
  }
  const error = squashAtomCommandFailure(result);
  return {
    ok: false,
    message:
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : resolve(msg("Try again.")),
  };
}

function refreshEnvironmentAccessSnapshot(environmentId: EnvironmentId): Promise<void> {
  const accessAtom = authEnvironment.accessChanges({ environmentId, input: null });
  return new Promise((resolve) => {
    let settled = false;
    let sawRefresh = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const unsubscribe = appAtomRegistry.subscribe(accessAtom, (next) => {
      if (!sawRefresh) return;
      if (next._tag === "Failure" || (next._tag === "Success" && !next.waiting)) {
        finish();
      }
    });
    timer = setTimeout(finish, ACCESS_REFRESH_WAIT_MS);
    sawRefresh = true;
    appAtomRegistry.refresh(accessAtom);
  });
}

export function SettingsConnectDevicesRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
}>) {
  return (
    <ConnectDevicesDetail
      key={route.params.environmentId}
      environmentId={route.params.environmentId}
    />
  );
}

function ConnectDevicesDetail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const connections = useRemoteConnections();
  const environment = connections.connectedEnvironments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const connected = environment?.isEnabled === true && environment.connectionState === "connected";
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const access = useEnvironmentQuery(
    connected && canReadAccess
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, {
    reportFailure: false,
  });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revoke = useAtomCommand(authEnvironment.revokeConnectDevice, {
    reportFailure: false,
  });

  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingApproval, setSavingApproval] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const activeEnvironmentRef = useRef<EnvironmentId | null>(environmentId);
  const actionInFlightRef = useRef(false);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- clears the mounted environment ref on unmount so stale native alert callbacks never mutate after navigation
  useEffect(() => {
    activeEnvironmentRef.current = environmentId;
    return () => {
      activeEnvironmentRef.current = null;
    };
  }, [environmentId]);

  const managedPolicy = config?.managedPolicy;
  const connectDenial = managedCapabilityDenial(managedPolicy, "connect");
  const approvalLocked = isManagedSettingPath(managedPolicy, "requireConnectDeviceApproval");
  const approvalSetting = connectDeviceApprovalSetting(config);
  const switchState = deriveConnectDeviceApprovalSwitchState(
    {
      connected,
      approvalSetting,
      canWrite: canWriteAccess,
      managedReason: connectDenial,
      approvalLocked,
      managedOrganization: managedPolicy?.organization,
      busy: savingApproval || busyId !== null,
    },
    m,
  );

  const snapshot = access.data?.type === "snapshot" ? access.data.payload : null;
  const rows = connectDeviceRows({
    pairingLinks: snapshot?.pairingLinks ?? [],
    devices: snapshot?.connectDevices ?? [],
    canWrite: canWriteAccess,
    managedReason: connectDenial,
  });

  const readLiveTargetState = (
    targetEnvironmentId: EnvironmentId,
    proofKeyThumbprint: string,
  ): LiveConnectDeviceTargetState => {
    const livePresentation = appAtomRegistry.get(
      environmentPresentations.presentationAtom(targetEnvironmentId),
    );
    const liveConfig = appAtomRegistry.get(serverEnvironment.configValueAtom(targetEnvironmentId));
    const livePolicy = liveConfig?.managedPolicy;
    const liveAccessResult = appAtomRegistry.get(
      authEnvironment.accessChanges({ environmentId: targetEnvironmentId, input: null }),
    );
    const liveSnapshot =
      AsyncResult.isSuccess(liveAccessResult) && liveAccessResult.value.type === "snapshot"
        ? liveAccessResult.value.payload
        : null;
    const liveDevices = liveSnapshot?.connectDevices;
    const matched = liveDevices?.find((device) => device.proofKeyThumbprint === proofKeyThumbprint);
    return {
      activeEnvironmentId: activeEnvironmentRef.current,
      connected: livePresentation?.connection.phase === "connected",
      canWrite: readEnvironmentScope(targetEnvironmentId, AuthAccessWriteScope),
      approvalSetting: connectDeviceApprovalSetting(liveConfig),
      managedReason: managedCapabilityDenial(livePolicy, "connect"),
      approvalLocked: isManagedSettingPath(livePolicy, "requireConnectDeviceApproval"),
      targetDevice:
        liveDevices === undefined
          ? null
          : { exists: matched !== undefined, current: matched?.current === true },
    };
  };

  const handleToggleApproval = async (enabled: boolean) => {
    if (actionInFlightRef.current) return;
    const targetEnvironmentId = environmentId;
    const liveConfig = appAtomRegistry.get(serverEnvironment.configValueAtom(targetEnvironmentId));
    const livePolicy = liveConfig?.managedPolicy;
    const liveSwitch = deriveConnectDeviceApprovalSwitchState(
      {
        connected:
          appAtomRegistry.get(environmentPresentations.presentationAtom(targetEnvironmentId))
            ?.connection.phase === "connected",
        approvalSetting: connectDeviceApprovalSetting(liveConfig),
        canWrite: readEnvironmentScope(targetEnvironmentId, AuthAccessWriteScope),
        managedReason: managedCapabilityDenial(livePolicy, "connect"),
        approvalLocked: isManagedSettingPath(livePolicy, "requireConnectDeviceApproval"),
        managedOrganization: livePolicy?.organization,
        busy: false,
      },
      m,
    );
    if (!liveSwitch.visible || liveSwitch.disabled) return;

    actionInFlightRef.current = true;
    setSavingApproval(true);
    setError(null);
    setNotice(null);
    const result = toMutationResult(
      await updateSettings({
        environmentId: targetEnvironmentId,
        input: { patch: { requireConnectDeviceApproval: enabled } },
      }),
      m,
    );
    actionInFlightRef.current = false;
    if (activeEnvironmentRef.current !== targetEnvironmentId) return;
    setSavingApproval(false);
    if (!result.ok) {
      setError(gt`Could not update device approval: ${{ message: result.message }}`);
    }
  };

  const handleWaitingAction = async (
    row: Extract<ConnectDeviceRow, { readonly kind: "waiting" }>,
    action: "approve" | "deny",
  ) => {
    if (actionInFlightRef.current) return;
    const targetEnvironmentId = environmentId;
    if (!readEnvironmentScope(targetEnvironmentId, AuthAccessWriteScope)) {
      setError(gt`Your session does not have permission to manage CoCode Connect devices.`);
      return;
    }
    if (action === "approve") {
      const livePolicy = appAtomRegistry.get(
        serverEnvironment.configValueAtom(targetEnvironmentId),
      )?.managedPolicy;
      const liveDenial = managedCapabilityDenial(livePolicy, "connect");
      if (liveDenial !== undefined) {
        setError(liveDenial);
        return;
      }
    }

    actionInFlightRef.current = true;
    setBusyId(row.pairingLinkId);
    setError(null);
    setNotice(null);
    if (action === "approve") {
      const rawResult = await approve({
        environmentId: targetEnvironmentId,
        input: { pairingLinkId: row.pairingLinkId },
      });
      actionInFlightRef.current = false;
      if (activeEnvironmentRef.current !== targetEnvironmentId) return;
      setBusyId(null);
      if (rawResult._tag !== "Success") {
        const mutation = toMutationResult(rawResult, m);
        if (!mutation.ok) {
          setError(gt`Could not approve ${{ name: row.name }}: ${{ message: mutation.message }}`);
        }
        return;
      }
      if (!rawResult.value.approved) {
        setNotice(gt`Request no longer waiting. It expired or was answered elsewhere.`);
      }
      return;
    }

    const rawResult = await deny({
      environmentId: targetEnvironmentId,
      input: { id: row.pairingLinkId },
    });
    actionInFlightRef.current = false;
    if (activeEnvironmentRef.current !== targetEnvironmentId) return;
    setBusyId(null);
    if (rawResult._tag !== "Success") {
      const mutation = toMutationResult(rawResult, m);
      if (!mutation.ok) {
        setError(gt`Could not deny ${{ name: row.name }}: ${{ message: mutation.message }}`);
      }
      return;
    }
    if (!rawResult.value.revoked) {
      setNotice(gt`Request no longer waiting. It expired or was answered elsewhere.`);
    }
  };

  const requestRevoke = (row: Extract<ConnectDeviceRow, { readonly kind: "trusted" }>) => {
    if (actionInFlightRef.current || row.revoke.kind !== "available") return;
    const targetEnvironmentId = environmentId;
    const plan = planConnectDeviceRevokeAlert(
      {
        deviceName: row.name,
        approvalSetting,
        managedReason: connectDenial,
        approvalLocked,
        canWrite: canWriteAccess,
      },
      m,
    );
    Dialog.alert(
      plan.title,
      plan.message,
      plan.buttons.map((button) => ({
        text: button.text,
        style: button.style,
        onPress: () => {
          if (button.choice === "cancel" || actionInFlightRef.current) return;
          void (async () => {
            actionInFlightRef.current = true;
            if (activeEnvironmentRef.current === targetEnvironmentId) {
              setBusyId(row.proofKeyThumbprint);
              setError(null);
              setNotice(null);
            }
            const outcome = await executeConnectDeviceRevoke(
              {
                targetEnvironmentId,
                proofKeyThumbprint: row.proofKeyThumbprint,
                deviceName: row.name,
                choice: button.choice,
                readCurrentState: (id) => readLiveTargetState(id, row.proofKeyThumbprint),
                saveApproval: async (id) =>
                  toMutationResult(
                    await updateSettings({
                      environmentId: id,
                      input: { patch: { requireConnectDeviceApproval: true } },
                    }),
                    m,
                  ),
                revokeDevice: async (id, thumbprint) =>
                  toMutationResult(
                    await revoke({
                      environmentId: id,
                      input: { proofKeyThumbprint: thumbprint },
                    }),
                    m,
                  ),
                refreshTarget: refreshEnvironmentAccessSnapshot,
              },
              m,
            );
            actionInFlightRef.current = false;
            if (activeEnvironmentRef.current !== targetEnvironmentId) return;
            setBusyId(null);
            switch (outcome.kind) {
              case "cancelled":
                return;
              case "completed":
              case "completed-after-refresh":
                setNotice(outcome.notice);
                return;
              case "aborted":
                if (outcome.message !== null) setError(outcome.message);
                return;
              case "approval-save-failed":
              case "partial-revoke-failed":
              case "revoke-failed":
                setError(outcome.message);
                return;
            }
          })();
        },
      })),
    );
  };

  return (
    <SettingsScreen title={gt`Connect devices`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!environment ? (
          <Text className="text-base text-foreground-muted">
            <T>This environment is no longer saved on this device.</T>
          </Text>
        ) : (
          <>
            {switchState.visible ? (
              <SettingsSection title={gt`Approval`}>
                <SettingsSwitchRow
                  label={gt`Require approval for new devices`}
                  subtitle={switchState.description}
                  value={switchState.checked}
                  disabled={switchState.disabled}
                  onValueChange={(next) => void handleToggleApproval(next)}
                />
              </SettingsSection>
            ) : null}

            {error ? (
              <Text selectable className="px-2 text-sm text-danger-foreground">
                {error}
              </Text>
            ) : null}
            {notice ? <Text className="px-2 text-sm text-foreground-muted">{notice}</Text> : null}

            <SettingsSection title={gt`CoCode Connect devices`}>
              {connectDenial !== undefined ? (
                <View className="px-4 py-3">
                  <Text className="text-sm text-foreground-muted">{connectDenial}</Text>
                </View>
              ) : null}

              {!connected ? (
                <View className="px-4 py-4">
                  <Text className="text-sm text-foreground-muted">
                    <T>Connect this environment to view and manage CoCode Connect devices.</T>
                  </Text>
                </View>
              ) : !canReadAccess ? (
                <View className="px-4 py-4">
                  <Text className="text-sm text-foreground-muted">
                    <T>This connection does not have permission to view CoCode Connect devices.</T>
                  </Text>
                </View>
              ) : access.isPending && snapshot === null ? (
                <View className="flex-row items-center gap-3 px-4 py-4">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                  <Text className="text-sm text-foreground-muted">
                    <T>Loading devices…</T>
                  </Text>
                </View>
              ) : access.error !== null && snapshot === null ? (
                <View className="gap-3 px-4 py-4">
                  <Text selectable className="text-sm text-danger-foreground">
                    {access.error}
                  </Text>
                  <Button label={gt`Try again`} size="compact" onPress={access.refresh} />
                </View>
              ) : rows.length === 0 ? (
                <View className="px-4 py-4">
                  <Text className="text-sm text-foreground-muted">
                    <T>No waiting or trusted CoCode Connect devices.</T>
                  </Text>
                </View>
              ) : (
                rows.map((row, index) => {
                  const dividerClassName = index > 0 ? "border-t border-border-subtle" : "";
                  if (row.kind === "waiting") {
                    const rowBusy = busyId === row.pairingLinkId;
                    const anyBusy = busyId !== null || savingApproval;
                    return (
                      <View
                        key={row.pairingLinkId}
                        className={`gap-3 px-4 py-4 ${dividerClassName}`}
                      >
                        <View className="gap-1">
                          <Text className="text-base font-cocode-medium text-foreground">
                            <T>
                              Waiting for approval ·{" "}
                              <Text className="font-mono text-base font-cocode-medium tabular-nums text-foreground">
                                <Var>{row.verificationCode}</Var>
                              </Text>
                            </T>
                          </Text>
                          <Text className="text-sm text-foreground-muted">
                            <T>
                              <Var>{row.detail}</Var>. Approve only if the device in front of you
                              shows this code.
                            </T>
                          </Text>
                          {row.approve.kind === "managed" ? (
                            <Text className="text-sm text-foreground-muted">
                              {row.approve.reason}
                            </Text>
                          ) : null}
                        </View>
                        <View className="flex-row flex-wrap items-center gap-2">
                          <Button
                            label={gt`Deny`}
                            tone="danger"
                            disabled={row.deny.kind !== "available" || anyBusy}
                            loading={rowBusy}
                            onPress={() => void handleWaitingAction(row, "deny")}
                          />
                          <Button
                            label={rowBusy ? gt`Saving…` : gt`Approve`}
                            tone="primary"
                            disabled={row.approve.kind !== "available" || anyBusy}
                            loading={rowBusy}
                            onPress={() => void handleWaitingAction(row, "approve")}
                          />
                        </View>
                      </View>
                    );
                  }

                  const rowBusy = busyId === row.proofKeyThumbprint;
                  const anyBusy = busyId !== null || savingApproval;
                  return (
                    <View
                      key={row.proofKeyThumbprint}
                      className={`gap-3 px-4 py-4 ${dividerClassName}`}
                    >
                      <View className="gap-1">
                        <View className="flex-row flex-wrap items-center gap-2">
                          <Text className="shrink text-base font-cocode-medium text-foreground">
                            {row.detail}
                          </Text>
                          {row.current ? (
                            <StatusPill
                              label={gt`This device`}
                              pillClassName="bg-subtle-strong"
                              textClassName="text-foreground-secondary"
                              size="compact"
                            />
                          ) : null}
                        </View>
                        <Text className="text-sm text-foreground-muted">
                          <T>
                            <Text className="font-mono text-sm tabular-nums text-foreground-muted">
                              <Var>{row.verificationCode}</Var>
                            </Text>
                            {" · "}Trusted since <Var>{formatTrustedTimestamp(row.approvedAt)}</Var>
                          </T>
                        </Text>
                      </View>
                      {row.revoke.kind !== "current-device" ? (
                        <View className="flex-row flex-wrap items-center gap-2">
                          <Button
                            label={rowBusy ? gt`Revoking…` : gt`Revoke`}
                            tone="danger"
                            disabled={row.revoke.kind !== "available" || anyBusy}
                            loading={rowBusy}
                            onPress={() => requestRevoke(row)}
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                })
              )}
            </SettingsSection>
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
