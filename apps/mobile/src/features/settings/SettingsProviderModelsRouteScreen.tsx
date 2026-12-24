import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import type { StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import {
  modelVisibilityPatch,
  modelVisibilityRows,
  type ModelVisibilityChoice,
} from "../../lib/modelOptions";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

export function SettingsProviderModelsRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}>) {
  const { environmentId, instanceId } = route.params;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const label = environment?.label ?? gt`This environment`;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "model visibility update",
  );
  const preferences = environment?.serverConfig?.settings.providerModelPreferences;
  const [choices, setChoices] = useState<ReadonlyMap<string, ModelVisibilityChoice>>(new Map());
  const [query, setQuery] = useState("");
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt`Find a model`,
    clearAccessibilityLabel: gt`Clear model search`,
    mode: "inline" as const,
    compactToolbar: true,
  };
  const searchToolbarInset = useSearchToolbarInset(search);
  const rows = modelVisibilityRows({
    models: providers?.find((provider) => provider.instanceId === instanceId)?.models ?? [],
    instanceId,
    preferences,
    choices,
    query,
  });

  const setHidden = async (slug: string, hidden: boolean) => {
    setChoices((current) => new Map(current).set(slug, { hidden, madeOn: preferences }));
    const result = await updateSettings({
      environmentId,
      input: { patch: modelVisibilityPatch(instanceId, slug, hidden) },
    });
    if (result._tag === "Success") return;
    setChoices((current) => {
      const next = new Map(current);
      next.delete(slug);
      return next;
    });
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not save settings`,
      error instanceof Error ? error.message : String(error),
    );
  };

  return (
    <SettingsScreen title={gt`Models`} search={search}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={rows}
        keyExtractor={({ model }) => model.slug}
        extraData={canUpdate}
        estimatedItemSize={56}
        recycleItems
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: searchToolbarInset
            ? searchToolbarInset + 16
            : Math.max(insets.bottom, 18) + 18,
        }}
        ListHeaderComponent={
          <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
            {canUpdate ? (
              <T>
                Models that are off stay out of the model picker for this environment, on each
                device.
              </T>
            ) : (
              <T>
                This connection can’t change settings on <Var>{label}</Var>.
              </T>
            )}
          </Text>
        }
        ListEmptyComponent={
          <Text className="p-5 text-center text-sm text-foreground-muted">
            {query.trim() ? gt`No matching models` : gt`No available models`}
          </Text>
        }
        renderItem={({ item: { model, shown }, index }) => (
          <View
            className={cn(
              "overflow-hidden bg-grouped-card",
              index > 0 && "border-t border-border-subtle",
              index === 0 && "rounded-t-2xl",
              index === rows.length - 1 && "rounded-b-2xl",
            )}
          >
            <SettingsSwitchRow
              label={model.name}
              subtitle={model.subProvider}
              value={shown}
              disabled={!canUpdate || model.isCustom}
              onValueChange={(show) => void setHidden(model.slug, !show)}
            />
          </View>
        )}
      />
    </SettingsScreen>
  );
}
