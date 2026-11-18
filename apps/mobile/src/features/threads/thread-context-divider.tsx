import type { ReactNode } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { ShimmeringWorkContent } from "./thread-work-log";

export function ThreadContextDivider(props: {
  label: string;
  icon?: AppSymbolName;
  iconColor: ColorValue;
  active?: boolean;
  failed?: boolean;
  children?: ReactNode;
}) {
  return (
    <View className="mb-3 flex-row items-center gap-3 px-1 py-1">
      <View className="h-px min-w-4 flex-1 bg-separator" />
      <View className="shrink flex-row flex-wrap items-center justify-center gap-1.5">
        <View className="shrink flex-row items-center gap-1.5">
          {props.icon ? (
            <SymbolView name={props.icon} size={12} tintColor={props.iconColor} type="monochrome" />
          ) : null}
          {props.active ? (
            <ShimmeringWorkContent
              className="flex-none"
              textClassName="font-cocode-medium"
              compact
              icon="brain"
              iconSubtleColor={props.iconColor}
              label={props.label}
              showIcon={false}
            />
          ) : (
            <Text
              className={
                props.failed
                  ? "shrink font-cocode-medium text-xs text-danger-foreground"
                  : "shrink font-cocode-medium text-xs text-foreground-muted"
              }
            >
              {props.label}
            </Text>
          )}
        </View>
        {props.children}
      </View>
      <View className="h-px min-w-4 flex-1 bg-separator" />
    </View>
  );
}

export interface ThreadStatusLineModel {
  readonly key: "background" | "lifecycle" | "starting" | "stop";
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly onOpen?: () => void;
  readonly action?: {
    readonly label: string;
    readonly accessibilityLabel: string;
    readonly disabled: boolean;
    readonly onPress: () => void;
  };
}

export function ThreadStatusLine(props: {
  readonly line: ThreadStatusLineModel;
  readonly iconColor: ColorValue;
}) {
  const { line, iconColor } = props;
  const body = (
    <>
      <SymbolView name={line.icon} size={13} tintColor={iconColor} type="monochrome" />
      <Text className="min-w-0 shrink font-cocode-medium text-xs text-foreground-muted">
        {line.label}
      </Text>
    </>
  );
  return (
    <View className="mb-2 flex-row items-center gap-2 px-1">
      {line.onOpen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={line.accessibilityLabel ?? line.label}
          onPress={line.onOpen}
          className="min-h-11 min-w-0 shrink flex-row items-center gap-1.5 active:opacity-70"
        >
          {body}
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityLabel={line.accessibilityLabel ?? line.label}
          className="min-w-0 shrink flex-row items-center gap-1.5 py-1"
        >
          {body}
        </View>
      )}
      {line.action ? (
        <>
          <Text accessible={false} className="text-xs text-foreground-muted">
            ·
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={line.action.accessibilityLabel}
            accessibilityState={{ disabled: line.action.disabled }}
            disabled={line.action.disabled}
            onPress={line.action.onPress}
            className="min-h-11 min-w-11 shrink justify-center active:opacity-70 disabled:opacity-50"
          >
            <Text className="font-cocode-medium text-xs text-foreground">{line.action.label}</Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}
