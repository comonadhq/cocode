import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@cocode/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import type { HomeWidget } from "@cocode/contracts/homeWidget";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { addHomeWidgetToHomeScreen } from "../../widgets/addHomeWidget";
import { isUnsupportedServer } from "../../widgets/homeWidgetsRuntime";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

function widgetSummary(widget: HomeWidget): string {
  const label = (element: HomeWidget["elements"][number]): string => {
    switch (element.type) {
      case "text":
        return element.text;
      case "gauge":
      case "button":
        return element.label;
      case "counter":
        return `${element.label} ${element.value}`;
      case "list":
        return element.items.map((item) => item.text).join(", ");
      case "row":
        return element.items.map(label).join(" · ");
      default: {
        const unreachable: never = element;
        return unreachable;
      }
    }
  };
  return widget.elements.map(label).join(" · ");
}

function EnvironmentWidgets(props: { readonly target: SettingsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const environmentId = props.target.environmentId;
  const result = useAtomValue(serverEnvironment.homeWidgetsLive({ environmentId, input: {} }));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const widgets = AsyncResult.getOrElse(result, () => null)?.widgets ?? [];

  const status =
    result._tag === "Failure"
      ? Cause.hasInterruptsOnly(result.cause)
        ? m(msg("The connection dropped before the widgets loaded."))
        : isUnsupportedServer(result.cause)
          ? m(msg("This environment's server does not support Home Screen widgets yet."))
          : (errorDisplayMessage(Cause.squash(result.cause), m) ?? m(msg("An error occurred.")))
      : result._tag === "Initial"
        ? m(msg("Loading widgets…"))
        : widgets.length === 0
          ? m(msg("No widgets yet."))
          : null;

  const openThread = (widget: HomeWidget) => {
    if (widget.threadId === undefined) return;
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(environmentId),
        threadId: String(widget.threadId),
      },
    });
  };

  const remove = async (widget: HomeWidget) => {
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.deleteHomeWidget,
      {
        environmentId,
        input: { id: widget.id },
      },
      { label: serverEnvironment.deleteHomeWidget.label, reportFailure: false },
    );
    if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
      const resolveNow = await getMessages();
      Dialog.alert(
        resolveNow(msg("Could not delete widget")),
        atomCommandFailureMessage(outcome, resolveNow),
      );
    }
  };

  const confirmRemove = (widget: HomeWidget) => {
    Dialog.alert(gt`Delete widget?`, widget.title, [
      { text: gt`Cancel`, style: "cancel" },
      {
        text: gt`Delete`,
        style: "destructive",
        onPress: () => {
          void remove(widget);
        },
      },
    ]);
  };

  return (
    <SettingsSection title={props.target.label}>
      {status !== null ? (
        <View className="px-4 py-3.5">
          <Text
            className={cn(
              "text-sm",
              result._tag === "Failure" ? "text-danger-foreground" : "text-foreground-secondary",
            )}
          >
            {status}
          </Text>
        </View>
      ) : null}
      {widgets.map((widget, index) => (
        <View
          key={widget.id}
          className={cn(
            "flex-row items-start gap-2 py-3 pe-2 ps-4",
            index > 0 && "border-t border-border-subtle",
          )}
        >
          <Pressable
            accessibilityRole={widget.threadId === undefined ? undefined : "button"}
            disabled={widget.threadId === undefined}
            onPress={() => openThread(widget)}
            className="min-w-0 flex-1 gap-1 py-0.5 active:opacity-70"
          >
            <Text className="text-base font-cocode-medium text-foreground" numberOfLines={1}>
              {widget.title}
            </Text>
            <Text className="text-sm text-foreground-secondary" numberOfLines={2}>
              {widgetSummary(widget)}
            </Text>
          </Pressable>
          <Menu
            actions={[
              { id: "add", title: m(msg("Add to Home Screen")) },
              ...(widget.threadId === undefined
                ? []
                : [{ id: "thread", title: m(msg("Open thread")) }]),
              {
                id: "delete",
                title: m(msg("Delete")),
                attributes: { destructive: true, disabled: !canOperate },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              const action = nativeEvent.event;
              if (action === "add") {
                addHomeWidgetToHomeScreen(m, environmentId, widget);
              } else if (action === "thread") {
                openThread(widget);
              } else if (action === "delete") {
                confirmRemove(widget);
              }
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m(msg`Actions for ${{ title: widget.title }}`)}
              className="h-11 w-11 items-center justify-center"
            >
              <SymbolView
                name="ellipsis"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            </Pressable>
          </Menu>
        </View>
      ))}
    </SettingsSection>
  );
}

export function HomeWidgetsScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();

  return (
    <SettingsScreen title={gt`Home Screen widgets`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Text className="px-2 text-sm text-foreground-muted">
          {gt`Ask an agent for a widget, such as “a widget with my open PRs”. Then add the CoCode widget to your Home Screen and pick it.`}
        </Text>
        {selectedTargets.length === 0 ? (
          <SettingsSection>
            <View className="px-4 py-3.5">
              <Text className="text-sm text-foreground-secondary">
                {gt`Connect an environment to view its Home Screen widgets.`}
              </Text>
            </View>
          </SettingsSection>
        ) : (
          selectedTargets.map((target) => (
            <EnvironmentWidgets key={target.environmentId} target={target} />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
