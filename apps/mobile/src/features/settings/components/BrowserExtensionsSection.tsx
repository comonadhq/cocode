import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  isExtensionEligibleProfileId,
  parseChromeWebStoreInput,
  type BrowserExtensionListResult,
  type InstalledBrowserExtension,
} from "@cocode/contracts/browserExtension";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  findBrowserProfile,
  type BrowserProfile,
} from "@cocode/contracts/browserProfile";
import { managedCapabilityDenial } from "@cocode/contracts/managedPolicy";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg, part, plural, T, useGT, useMessages, Var, type M } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { previewEnvironment } from "../../../state/preview";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

type CommandOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

const EMPTY_EXTENSIONS_QUERY_ATOM = Atom.make<
  AsyncResult.AsyncResult<BrowserExtensionListResult, never>
>(AsyncResult.success({ extensions: [] }));

function formatExtensionError(cause: unknown, resolve: M = mSource): string {
  if (cause instanceof Error && cause.message.trim() !== "") return cause.message;
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const raw = Reflect.get(cause, "message");
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  }
  return resolve(msg("The extension operation failed."));
}

async function runCommand<A, E>(
  call: () => Promise<AtomCommandResult<A, E>>,
  resolve: M = mSource,
): Promise<CommandOutcome<A>> {
  try {
    const result = await call();
    if (result._tag === "Failure") {
      return {
        ok: false,
        message: formatExtensionError(squashAtomCommandFailure(result), resolve),
      };
    }
    return { ok: true, value: result.value };
  } catch (cause) {
    return { ok: false, message: formatExtensionError(cause, resolve) };
  }
}

function summarizePermissions(
  permissions: ReadonlyArray<string>,
  hostPermissions: ReadonlyArray<string>,
  resolve: M = mSource,
): string {
  const combined = [...permissions, ...hostPermissions];
  if (combined.length === 0) return resolve(msg("No extra permissions requested."));
  return resolve(msg`Permissions: ${{ permissions: combined.join(", ") }}`);
}

export function BrowserExtensionsSection(props: {
  readonly environments: readonly SettingsTarget[];
  readonly profiles: readonly BrowserProfile[];
  readonly fallbackProfileId: string;
  readonly canRead: (environmentId: EnvironmentId) => boolean;
  readonly canWrite: (environmentId: EnvironmentId) => boolean;
}) {
  const gt = useGT();
  const eligible = props.environments.filter(
    (environment) =>
      environment.serverConfig.environment.capabilities.serverBrowserExtensions === true &&
      props.canRead(environment.environmentId),
  );
  if (eligible.length === 0) return null;

  return (
    <>
      {eligible.map((environment) => (
        <EnvironmentBrowserExtensions
          key={environment.environmentId}
          environment={environment}
          profiles={props.profiles}
          fallbackProfileId={props.fallbackProfileId}
          canRead={props.canRead(environment.environmentId)}
          canWrite={props.canWrite(environment.environmentId)}
          title={
            eligible.length > 1
              ? gt`Browser extensions · ${{ label: environment.label }}`
              : gt`Browser extensions`
          }
        />
      ))}
    </>
  );
}

function EnvironmentBrowserExtensions(props: {
  readonly environment: SettingsTarget;
  readonly profiles: readonly BrowserProfile[];
  readonly fallbackProfileId: string;
  readonly canRead: boolean;
  readonly canWrite: boolean;
  readonly title: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props.environment;
  const persistentProfiles = props.profiles.filter((profile) =>
    isExtensionEligibleProfileId(profile.id),
  );
  const defaultProfileId =
    findBrowserProfile(persistentProfiles, props.fallbackProfileId)?.id ??
    DEFAULT_BROWSER_PROFILE_ID;
  const [selectedProfileId, setSelectedProfileId] = useState<string>(defaultProfileId);
  const activeProfile =
    findBrowserProfile(persistentProfiles, selectedProfileId) ??
    findBrowserProfile(persistentProfiles, DEFAULT_BROWSER_PROFILE_ID) ??
    persistentProfiles[0];
  const profileId = activeProfile?.id ?? DEFAULT_BROWSER_PROFILE_ID;

  const policyDenial = managedCapabilityDenial(
    props.environment.serverConfig.managedPolicy,
    "browserExtensions",
  );
  const query = useEnvironmentQuery(
    props.canRead
      ? previewEnvironment.listExtensions({ environmentId, input: { profileId } })
      : EMPTY_EXTENSIONS_QUERY_ATOM,
  );
  const stageExtension = useAtomCommand(previewEnvironment.stageExtension, {
    reportFailure: false,
  });
  const installExtension = useAtomCommand(previewEnvironment.installExtension, {
    reportFailure: false,
  });
  const setExtensionEnabled = useAtomCommand(previewEnvironment.setExtensionEnabled, {
    reportFailure: false,
  });
  const setExtensionsSuspended = useAtomCommand(previewEnvironment.setExtensionsSuspended, {
    reportFailure: false,
  });
  const uninstallExtension = useAtomCommand(previewEnvironment.uninstallExtension, {
    reportFailure: false,
  });
  const updateExtension = useAtomCommand(previewEnvironment.updateExtension, {
    reportFailure: false,
  });

  const canOperate = useAtomValue(
    previewEnvironment.setExtensionsSuspended.permissionAtom(environmentId),
  );
  const [storeInput, setStoreInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const extensions = query.data?.extensions ?? [];
  const suspended = query.data?.suspended === true;
  const mutationsBlocked = policyDenial !== undefined || !props.canWrite || busy;
  const hardStopBlocked = policyDenial !== undefined || !canOperate || busy;

  const commitInstall = async (name: string, stagingToken: string) => {
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () => installExtension({ environmentId, input: { profileId, stagingToken } }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(gt`Could not install ${{ name }}: ${{ message: outcome.message }}`);
      return;
    }
    setStoreInput("");
    query.refresh();
  };

  const handleStageStoreExtension = async () => {
    const trimmed = storeInput.trim();
    if (trimmed === "" || mutationsBlocked) return;
    if (parseChromeWebStoreInput(trimmed) === null) {
      setErrorMessage(gt`Enter a Chrome Web Store URL or 32-character extension ID.`);
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () =>
        stageExtension({
          environmentId,
          input: { profileId, source: { kind: "chrome-web-store", storeInput: trimmed } },
        }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    const staged = outcome.value;
    Alert.alert(
      gt`Install ${{ name: staged.name }}?`,
      gt`Version ${{ version: staged.version }} (${{ extensionId: staged.extensionId }})\n\n${{ permissions: summarizePermissions(staged.permissions, staged.hostPermissions, m) }}`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Install`,
          onPress: () => {
            void commitInstall(staged.name, staged.stagingToken);
          },
        },
      ],
    );
  };

  const handleToggle = async (extension: InstalledBrowserExtension, enabled: boolean) => {
    if (mutationsBlocked) return;
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () =>
        setExtensionEnabled({
          environmentId,
          input: { profileId, extensionId: extension.extensionId, enabled },
        }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    query.refresh();
  };

  const handleToggleSuspended = async (nextSuspended: boolean) => {
    if (hardStopBlocked) return;
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () =>
        setExtensionsSuspended({
          environmentId,
          input: { profileId, suspended: nextSuspended },
        }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    query.refresh();
  };

  const commitApprovedUpdate = async (stagingToken: string) => {
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () => installExtension({ environmentId, input: { profileId, stagingToken } }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    query.refresh();
  };

  const handleCheckUpdate = async (extension: InstalledBrowserExtension) => {
    if (mutationsBlocked) return;
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () =>
        updateExtension({
          environmentId,
          input: { profileId, extensionId: extension.extensionId },
        }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    const updateResult = outcome.value;
    if (updateResult.status === "up-to-date") {
      Alert.alert(extension.name, gt`Already on the latest version.`);
      return;
    }
    if (updateResult.status === "updated") {
      query.refresh();
      return;
    }
    Alert.alert(
      gt`Update ${{ name: updateResult.staged.name }}?`,
      gt`Version ${{ version: updateResult.staged.version }} requests new permissions:\n\n${{ permissions: summarizePermissions(updateResult.staged.expandedPermissions, updateResult.staged.expandedHostPermissions, m) }}`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Approve & update`,
          onPress: () => {
            void commitApprovedUpdate(updateResult.staged.stagingToken);
          },
        },
      ],
    );
  };

  const commitRemove = async (extensionId: string) => {
    setBusy(true);
    setErrorMessage(null);
    const outcome = await runCommand(
      () => uninstallExtension({ environmentId, input: { profileId, extensionId } }),
      m,
    );
    setBusy(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    query.refresh();
  };

  const handleRemove = (extension: InstalledBrowserExtension) => {
    if (mutationsBlocked) return;
    const defaultProfileName = gt`Default`;
    Alert.alert(
      gt`Remove ${{ name: extension.name }}?`,
      gt`Remove ${{ name: extension.name }} from ${{ profileName: activeProfile?.name ?? defaultProfileName }}?`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () => {
            void commitRemove(extension.extensionId);
          },
        },
      ],
    );
  };

  const footer =
    policyDenial ??
    (!props.canWrite
      ? gt`This connection does not have permission to manage browser extensions.`
      : gt`Manifest V3 extensions load per persistent server profile. Incognito profiles never load extensions.`);

  return (
    <SettingsSection title={props.title} footer={footer}>
      {persistentProfiles.length > 1 ? (
        <View className="border-b border-border-subtle">
          {persistentProfiles.map((profile, index) => (
            <ListChoiceRow
              key={profile.id}
              label={profile.name}
              selected={profile.id === profileId}
              separated={index > 0}
              disabled={busy}
              onPress={() => {
                setSelectedProfileId(profile.id);
                setErrorMessage(null);
              }}
            />
          ))}
        </View>
      ) : null}

      <View className="gap-2.5 p-4">
        {suspended ? (
          <View className="gap-2 rounded-[12px] border border-border-subtle bg-subtle p-3">
            <Text className="text-xs font-cocode-medium text-foreground">
              <T>
                All extensions are Hard Stopped in <Var>{activeProfile?.name ?? gt`Default`}</Var>.
              </T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              <T>Per-extension settings are preserved until you resume.</T>
            </Text>
            <Button
              label={gt`Resume extensions`}
              tone="primary"
              fullWidth
              disabled={hardStopBlocked}
              loading={busy}
              onPress={() => {
                void handleToggleSuspended(false);
              }}
            />
          </View>
        ) : extensions.length > 0 ? (
          <Button
            label={gt`Hard Stop all extensions`}
            tone="danger"
            fullWidth
            disabled={hardStopBlocked}
            loading={busy}
            onPress={() => {
              void handleToggleSuspended(true);
            }}
          />
        ) : null}

        <AppTextInput
          accessibilityLabel={gt`Chrome Web Store URL or ID`}
          placeholder={gt`Chrome Web Store URL or extension ID`}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!mutationsBlocked}
          value={storeInput}
          onChangeText={setStoreInput}
          className="rounded-[12px] px-3.5 py-2.5"
        />
        <Button
          label={gt`Review & install`}
          tone="secondary"
          disabled={mutationsBlocked || storeInput.trim() === ""}
          loading={busy}
          onPress={() => {
            void handleStageStoreExtension();
          }}
        />
        {errorMessage !== null ? <Text className="text-xs text-danger">{errorMessage}</Text> : null}
        {query.error !== null ? <Text className="text-xs text-danger">{query.error}</Text> : null}
      </View>

      {extensions.length === 0 ? (
        <View className="border-t border-border-subtle px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            <T>
              No extensions installed in <Var>{activeProfile?.name ?? gt`Default`}</Var>.
            </T>
          </Text>
        </View>
      ) : (
        extensions.map((extension) => {
          const permissionCount = extension.permissions.length + extension.hostPermissions.length;
          const subtitle = extension.loadError
            ? `v${extension.version} · ${extension.loadError}`
            : permissionCount === 0
              ? gt`v${{ version: extension.version }} · No extra permissions`
              : gt`v${{ version: extension.version }} · ${plural(
                  { count: permissionCount },
                  {
                    one: part`${{ count: permissionCount }} permission`,
                    other: part`${{ count: permissionCount }} permissions`,
                  },
                )}`;
          return (
            <View key={extension.extensionId} className="border-t border-border-subtle">
              <SettingsSwitchRow
                label={extension.name}
                subtitle={subtitle}
                value={extension.enabled}
                disabled={mutationsBlocked}
                onValueChange={(enabled) => {
                  void handleToggle(extension, enabled);
                }}
              />
              <View className="flex-row gap-2 px-4 pb-3">
                {extension.sourceKind === "chrome-web-store" ? (
                  <Button
                    label={gt`Update`}
                    accessibilityLabel={gt`Check updates for ${{ name: extension.name }}`}
                    tone="secondary"
                    disabled={mutationsBlocked}
                    onPress={() => {
                      void handleCheckUpdate(extension);
                    }}
                  />
                ) : null}
                <Button
                  label={gt`Remove`}
                  accessibilityLabel={gt`Remove ${{ name: extension.name }}`}
                  tone="text"
                  disabled={mutationsBlocked}
                  onPress={() => handleRemove(extension)}
                />
              </View>
            </View>
          );
        })
      )}
    </SettingsSection>
  );
}
