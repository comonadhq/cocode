import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import { connectDeviceApprovalSetting } from "@cocode/client-runtime/state/auth";
import { isProviderCheckPending } from "@cocode/client-runtime/state/provider-instance-display";
import {
  serverUpdateFailureText,
  writeAgentMcpServerOff,
  splitMoreInfoLink,
} from "@cocode/client-runtime/state/server";
import { T, useGT, useMessages, Var } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { ENVIRONMENT_NAME_MAX_LENGTH } from "@cocode/contracts/environment";
import { isManagedSettingPath } from "@cocode/contracts/managedPolicy";
import type { ServerProvider } from "@cocode/contracts/server";
import { disabledAgentMcpServers } from "@cocode/shared/agentTools";
import { settlePromise, squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { managedUpdatesDenial } from "@cocode/client-runtime/contract-labels";
import { sessionPermissionsUnavailableMessage } from "@cocode/shared/authScopeOptions";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useRef, useState } from "react";
import { View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession, useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAuth } from "../cloud/supabaseAuth";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { ConnectionEnvironmentRow } from "../connection/ConnectionEnvironmentRow";
import { EnvironmentRoutesSection } from "./EnvironmentRoutesSection";
import { OutdatedServerUpdateSection } from "./OutdatedServerUpdateSection";
import { SharedContextEnvironmentSection } from "./sharedContext/SharedContextEnvironmentSection";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  canMaintainEnvironment,
  canUpdateEnvironmentProvider,
  supportsEnvironmentUpdate,
} from "./environment-maintenance";
import { environmentReleaseCheckAtom, releaseCheckValue } from "./environmentUpdateCheck";

export function SettingsEnvironmentDetailRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
}>) {
  return (
    <EnvironmentDetail
      key={route.params.environmentId}
      environmentId={route.params.environmentId}
    />
  );
}

function EnvironmentDetail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const { getToken } = useAuth();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const connections = useRemoteConnections();
  const environment = connections.connectedEnvironments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const session = useAtomValue(environmentSession.sessionStateValueAtom(environmentId));
  const sessionResult = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const updateState = useAtomValue(serverEnvironment.updateStateAtom(environmentId));
  const outdated =
    useAtomValue(environmentPresentations.presentationAtom(environmentId))?.entry
      .serverUpdateRequired === true;
  const updateServer = useAtomCommand(serverEnvironment.updateServer);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const [connectionExpanded, setConnectionExpanded] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [updatingProviders, setUpdatingProviders] = useState<
    ReadonlySet<ServerProvider["instanceId"]>
  >(() => new Set());
  const updatingProvidersRef = useRef(new Set<ServerProvider["instanceId"]>());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [releaseCheck, checkRelease] = useAtom(environmentReleaseCheckAtom(environmentId), {
    mode: "promiseExit",
  });
  const release = releaseCheckValue(releaseCheck);

  const connected = environment?.isEnabled === true && environment.connectionState === "connected";
  const allowed =
    !AsyncResult.isFailure(sessionResult) && canMaintainEnvironment(session, connected);
  const running = updateState.status === "running";
  const providerBusy =
    config?.providers.some(
      (provider) =>
        provider.updateState?.status === "running" || provider.updateState?.status === "queued",
    ) ?? false;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // Provider updates run concurrently on the server; only environment-wide actions wait for them.
  const providerUpdateBlocked = !connected || pending !== null || running;
  const busy = providerUpdateBlocked || providerBusy || updatingProviders.size > 0;
  const disabled = !allowed || busy;
  const version = config?.environment.serverVersion;
  const checkedRelease = release?.fromVersion === version ? release : null;
  const capabilities = config?.environment.capabilities;
  const managedPolicy = config?.managedPolicy;
  const canRename =
    connected &&
    canWriteSettings &&
    capabilities?.environmentName === true &&
    (managedPolicy === undefined || !isManagedSettingPath(managedPolicy, "environmentName"));
  const supportUrl = managedPolicy?.supportUrl;
  // The server refuses checks and installs; say so instead of offering them.
  const updatesDenial = managedUpdatesDenial(managedPolicy, messages);
  const connectDeviceApproval = connectDeviceApprovalSetting(config);
  const serversOff =
    canManageProviders && config?.environment.capabilities.agentMcpServerSwitch
      ? disabledAgentMcpServers(config.settings)
      : [];
  const mcpDisabledLockedReason =
    managedPolicy && isManagedSettingPath(managedPolicy, "disabledAgentMcpServers")
      ? gt`Managed by ${{ organization: managedPolicy.organization }}.`
      : undefined;
  const parsedError = error ? splitMoreInfoLink(error) : null;
  const updateFailure =
    updateState.status === "failed"
      ? splitMoreInfoLink(serverUpdateFailureText(updateState, messages))
      : null;

  const errorUrl = parsedError?.moreInfoUrl;
  const updateUrl = updateFailure?.moreInfoUrl;

  async function run(label: string, action: () => Promise<void>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(label);
    setError(null);
    setNotice(null);
    const result = await settlePromise(action);
    pendingRef.current = false;
    setPending(null);
    reportFailure(result);
  }

  function reportFailure(result: Awaited<ReturnType<typeof settlePromise>>) {
    if (AsyncResult.isFailure(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(
        cause instanceof Error
          ? (errorDisplayMessage(cause, messages) ?? cause.message)
          : gt`The action could not be completed. Try again.`,
      );
    }
  }

  function requestRename() {
    if (!canRename || busy || !config) return;
    Dialog.prompt({
      title: gt`Rename environment`,
      message: gt`Clear the name to use the machine name.`,
      initialValue: config.environment.label,
      confirmText: gt`Save`,
      onConfirm: (input) => {
        const name = input.trim();
        if (name.length > ENVIRONMENT_NAME_MAX_LENGTH) {
          Dialog.alert(
            gt`Name is too long`,
            gt`Use ${{ limit: ENVIRONMENT_NAME_MAX_LENGTH }} characters or fewer.`,
          );
          return;
        }
        if (name === config.environment.label) return;
        void run("rename", async () => {
          const result = await updateSettings({
            environmentId,
            input: { patch: { environmentName: name } },
          });
          if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
        });
      },
    });
  }

  function requestServerUpdate() {
    const targetVersion = checkedRelease?.targetVersion;
    if (disabled || !targetVersion || !capabilities || !supportsEnvironmentUpdate(capabilities))
      return;
    Dialog.alert(
      environment
        ? gt`Update ${{ environment: environment.environmentLabel }}?`
        : gt`Update environment?`,
      capabilities.serverSelfUpdate === "desktop-managed"
        ? gt`Install ${{ product: "CoCode" }} ${{ version: targetVersion }}. The desktop app will close and relaunch. Running threads may be interrupted.`
        : gt`Install ${{ product: "CoCode" }} ${{ version: targetVersion }}. The server will restart and reconnect. Running threads may be interrupted.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt({ context: "verb, install an update" })`Update`,
          onPress: () =>
            void run("server", async () => {
              if (
                AsyncResult.isFailure(
                  appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId)),
                ) ||
                !canMaintainEnvironment(
                  appAtomRegistry.get(environmentSession.sessionStateValueAtom(environmentId)),
                  connected,
                )
              )
                return;
              const result = await updateServer({
                environmentId,
                input: { targetVersion },
              });
              if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
              setNotice(gt`Updated to ${{ version: result.value.targetVersion }}.`);
            }),
        },
      ],
    );
  }

  function requestProviderUpdate(provider: ServerProvider) {
    const instanceId = provider.instanceId;
    if (
      providerUpdateBlocked ||
      pendingRef.current ||
      updatingProvidersRef.current.has(instanceId) ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
      !canUpdateEnvironmentProvider(provider)
    )
      return;
    updatingProvidersRef.current.add(instanceId);
    setUpdatingProviders((previous) => new Set(previous).add(instanceId));
    setError(null);
    setNotice(null);
    void settlePromise(async () => {
      const result = await updateProvider({
        environmentId,
        input: { provider: provider.driver, instanceId },
      });
      if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
    }).then((result) => {
      updatingProvidersRef.current.delete(instanceId);
      setUpdatingProviders((previous) => {
        const next = new Set(previous);
        next.delete(instanceId);
        return next;
      });
      reportFailure(result);
    });
  }

  return (
    <SettingsScreen title={environment?.environmentLabel ?? gt`Environment`}>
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
            <SettingsSection title={gt`Connection`}>
              <ConnectionEnvironmentRow
                environment={environment}
                expanded={connectionExpanded}
                onToggle={() => setConnectionExpanded((value) => !value)}
                onReconnect={connections.onReconnectEnvironment}
                onRemove={connections.onRemoveEnvironmentPress}
                onSetEnabled={connections.onSetEnvironmentEnabled}
                onSetPinned={connections.onSetEnvironmentPinned}
                onUpdate={connections.onUpdateEnvironment}
              />
              <SettingsSwitchRow
                icon="pin"
                label={gt({ context: "verb, keep the environment at the top" })`Pin`}
                subtitle={gt`Pinned environments come first in environment pickers.`}
                value={environment.isPinned}
                onValueChange={(pinned) =>
                  void connections.onSetEnvironmentPinned(environmentId, pinned)
                }
              />
              <SettingsActionRow
                icon="pencil"
                label={gt`Rename environment`}
                disabled={!canRename || busy}
                loading={pending === "rename"}
                onPress={requestRename}
              />
            </SettingsSection>
            <EnvironmentRoutesSection
              environmentId={environmentId}
              connected={connected}
              onAddRoute={() =>
                navigation.navigate("SettingsEnvironmentNew", { routeFor: environmentId })
              }
            />
            <SettingsSection>
              <ListRow
                icon="person.2"
                label={gt`Sharing & access`}
                description={gt`Clients and pairing links`}
                onPress={() => navigation.navigate("SettingsAccess", { scope: environmentId })}
              />
            </SettingsSection>
            <SharedContextEnvironmentSection
              environmentId={environmentId}
              environmentLabel={environment.environmentLabel}
              connected={connected}
            />
            {outdated ? (
              <OutdatedServerUpdateSection
                environmentId={environmentId}
                label={environment.environmentLabel}
              />
            ) : !connected ? (
              <Text className="px-2 text-sm text-foreground-muted">
                <T>Connect this environment to manage it.</T>
              </Text>
            ) : !allowed ? (
              <Text className="px-2 text-sm text-foreground-muted">
                {AsyncResult.isFailure(sessionResult) || session === null || !session.authenticated
                  ? sessionPermissionsUnavailableMessage(
                      {
                        connected,
                        failed: AsyncResult.isFailure(sessionResult),
                        rejected:
                          !AsyncResult.isFailure(sessionResult) && session?.authenticated === false,
                      },
                      messages,
                    )
                  : gt`This connection does not have permission to manage the environment.`}
              </Text>
            ) : null}
            {parsedError ? (
              <Text selectable className="px-2 text-sm text-danger-foreground">
                {parsedError.text}
                {errorUrl ? (
                  <>
                    {" "}
                    <Text
                      accessibilityRole="link"
                      className="underline"
                      onPress={() => void tryOpenExternalUrl(errorUrl)}
                    >
                      {gt`More info`}
                    </Text>
                  </>
                ) : null}
              </Text>
            ) : null}
            {notice ? <Text className="px-2 text-sm text-foreground-muted">{notice}</Text> : null}
            {config && !outdated ? (
              <>
                {connectDeviceApproval !== null ? (
                  <SettingsSection title="CoCode Connect">
                    <ListRow
                      icon={{ ios: "lock.shield", android: "lock" }}
                      label={gt`Connect devices`}
                      detail={connectDeviceApproval ? gt`Approval on` : gt`Approval off`}
                      onPress={() =>
                        navigation.navigate("SettingsConnectDevices", { environmentId })
                      }
                    />
                  </SettingsSection>
                ) : null}
                <SettingsSection title="CoCode">
                  <View className="gap-1 p-4">
                    <Text className="text-base text-foreground">
                      <T>
                        Version <Var>{version}</Var>
                      </T>
                    </Text>
                    {managedPolicy ? (
                      <Text className="text-sm text-foreground-muted">
                        <T>
                          Managed by <Var>{managedPolicy.organization}</Var>
                        </T>
                      </Text>
                    ) : null}
                    {updatesDenial ? (
                      <Text className="text-sm text-foreground-muted">{updatesDenial}</Text>
                    ) : null}
                    {running ? (
                      <Text className="text-sm text-foreground-muted">
                        {updateState.stage === "resuming"
                          ? gt`Restarting and reconnecting…`
                          : gt`Downloading update…`}
                      </Text>
                    ) : updateFailure ? (
                      <Text selectable className="text-sm text-danger-foreground">
                        {updateFailure.text}
                      </Text>
                    ) : null}
                    {checkedRelease && !updatesDenial ? (
                      <Text className="text-sm text-foreground-muted">
                        {checkedRelease.targetVersion
                          ? gt`Version ${{ version: checkedRelease.targetVersion }} is available.`
                          : gt`You are up to date.`}
                      </Text>
                    ) : null}
                    {checkedRelease?.targetVersion &&
                    !updatesDenial &&
                    !supportsEnvironmentUpdate(config.environment.capabilities) ? (
                      <Text className="text-sm text-foreground-muted">
                        {capabilities?.serverSelfUpdate === "desktop-managed"
                          ? gt`Update the desktop app on this machine.`
                          : gt`Update and restart ${{ product: "CoCode" }} on this machine.`}
                      </Text>
                    ) : null}
                  </View>
                  {updateUrl ? (
                    <SettingsActionRow
                      icon="safari"
                      label={gt`More info`}
                      onPress={() => void tryOpenExternalUrl(updateUrl)}
                    />
                  ) : null}
                  {supportUrl ? (
                    <SettingsActionRow
                      icon="questionmark.bubble"
                      label={gt`Get help from ${{ organization: managedPolicy.organization }}`}
                      onPress={() => void tryOpenExternalUrl(supportUrl)}
                    />
                  ) : null}
                  {updatesDenial ? null : (
                    <SettingsActionRow
                      icon="arrow.clockwise"
                      label={gt`Check for updates`}
                      disabled={disabled}
                      loading={pending === "check"}
                      onPress={() => {
                        if (disabled) return;
                        const fromVersion = config.environment.serverVersion;
                        void run("check", async () => {
                          const exit = await checkRelease({
                            getAccessToken: getToken,
                            readServerVersion: async () => fromVersion,
                          });
                          // `run` owns the error message, so a failed lookup rethrows to it.
                          if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
                        });
                      }}
                    />
                  )}
                  {checkedRelease?.targetVersion &&
                  !updatesDenial &&
                  supportsEnvironmentUpdate(config.environment.capabilities) ? (
                    <SettingsActionRow
                      icon="arrow.up.circle"
                      label={gt`Update to ${{ version: checkedRelease.targetVersion }}`}
                      disabled={disabled}
                      loading={pending === "server" || running}
                      onPress={requestServerUpdate}
                    />
                  ) : null}
                </SettingsSection>
                {serversOff.length > 0 ? (
                  <SettingsSection title={gt`Tools`}>
                    {serversOff.map((server) => {
                      const key = `mcp:${server}`;
                      return (
                        <SettingsActionRow
                          key={server}
                          label={gt`Turn ${{ server }} back on for agents in ${{ product: "CoCode" }}`}
                          description={mcpDisabledLockedReason ?? gt`MCP server`}
                          disabled={
                            busy || !canWriteSettings || mcpDisabledLockedReason !== undefined
                          }
                          loading={pending === key}
                          onPress={() =>
                            void run(key, async () => {
                              const result = await writeAgentMcpServerOff(
                                environmentId,
                                config.settings.disabledAgentMcpServers,
                                { server, off: false },
                                (disabledAgentMcpServers) =>
                                  updateSettings({
                                    environmentId,
                                    input: { patch: { disabledAgentMcpServers } },
                                  }),
                              );
                              if (AsyncResult.isFailure(result))
                                throw squashAtomCommandFailure(result);
                            })
                          }
                        />
                      );
                    })}
                  </SettingsSection>
                ) : null}
                <SettingsSection title={gt`Providers`}>
                  <SettingsActionRow
                    icon="arrow.clockwise"
                    label={gt`Refresh providers`}
                    disabled={busy || !canRead}
                    loading={pending === "refresh"}
                    onPress={() => {
                      if (busy || !canRead) return;
                      void run("refresh", async () => {
                        if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
                          return;
                        const result = await refreshProviders({
                          environmentId,
                          input: { refreshModels: true, reloadSecrets: true },
                        });
                        if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
                        setNotice(gt`Provider status refreshed.`);
                      });
                    }}
                  />
                  {config.providers
                    .filter((provider) => provider.enabled)
                    .map((provider) => (
                      <View key={provider.instanceId}>
                        <View className="gap-1 p-4">
                          <View className="flex-row items-center gap-2">
                            <ProviderIcon
                              provider={provider.driver}
                              iconUrl={provider.iconUrl}
                              size={18}
                            />
                            <Text className="min-w-0 flex-1 text-base font-cocode-medium text-foreground">
                              {provider.displayName ?? provider.driver}
                            </Text>
                          </View>
                          <Text className="text-sm text-foreground-muted">
                            {provider.versionAdvisory?.latestVersion
                              ? gt`${{
                                  version: provider.installed
                                    ? (provider.version ?? gt`Version unknown`)
                                    : provider.driver !== "acpRegistry" &&
                                        isProviderCheckPending(provider)
                                      ? gt`Checking…`
                                      : gt`Not installed`,
                                }} · Latest ${{ latest: provider.versionAdvisory.latestVersion }}`
                              : provider.installed
                                ? (provider.version ?? gt`Version unknown`)
                                : provider.driver !== "acpRegistry" &&
                                    isProviderCheckPending(provider)
                                  ? gt`Checking…`
                                  : gt`Not installed`}
                          </Text>
                          {provider.updateState && provider.updateState.status !== "idle" ? (
                            <Text
                              selectable
                              className={
                                provider.updateState.status === "failed"
                                  ? "text-sm text-danger-foreground"
                                  : "text-sm text-foreground-muted"
                              }
                            >
                              {provider.updateState.message ??
                                {
                                  queued: gt`Update queued`,
                                  running: gt`Update running`,
                                  succeeded: gt`Update succeeded`,
                                  failed: gt`Update failed`,
                                  unchanged: gt`Update unchanged`,
                                }[provider.updateState.status]}
                            </Text>
                          ) : null}
                          {provider.compatibilityAdvisory?.message ? (
                            <Text selectable className="text-sm text-foreground-muted">
                              {provider.compatibilityAdvisory.message}
                            </Text>
                          ) : null}
                          {provider.unavailableReason || provider.message ? (
                            <Text selectable className="text-sm text-foreground-muted">
                              {provider.unavailableReason ?? provider.message}
                            </Text>
                          ) : null}
                          {provider.versionAdvisory?.status === "behind_latest" &&
                          !provider.versionAdvisory.canUpdate ? (
                            <Text className="text-sm text-foreground-muted">
                              <T>Update this provider on the environment's machine.</T>
                            </Text>
                          ) : null}
                        </View>
                        {canUpdateEnvironmentProvider(provider) ? (
                          <SettingsActionRow
                            icon="arrow.up.circle"
                            label={gt`Update ${{ provider: provider.displayName ?? provider.driver }}`}
                            disabled={
                              providerUpdateBlocked ||
                              updatingProviders.has(provider.instanceId) ||
                              !canManageProviders
                            }
                            loading={updatingProviders.has(provider.instanceId)}
                            onPress={() => requestProviderUpdate(provider)}
                          />
                        ) : null}
                      </View>
                    ))}
                </SettingsSection>
              </>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
