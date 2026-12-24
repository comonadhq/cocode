import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { HomeWidget } from "@cocode/contracts/homeWidget";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { addHomeWidgetToHomeScreen } from "../../widgets/addHomeWidget";

const MAX_PREVIEW_ELEMENTS = 5;

export interface HomeWidgetCardProps {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
}

/** A widget an agent saved with `cocode_widget_set`, shown as it is now, with a way to place it. */
export function HomeWidgetCard(props: HomeWidgetCardProps) {
  const gt = useGT();
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.homeWidgetsLive({ environmentId: props.environmentId, input: {} }),
  );
  const widgets = AsyncResult.getOrElse(result, () => null)?.widgets;
  const widget = widgets?.find((candidate) => candidate.id === props.widgetId);

  return (
    <View className="mb-3 gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name="square.grid.2x2"
          size={14}
          tintColorClassName="accent-foreground-secondary"
          type="monochrome"
        />
        <Text className="text-2xs font-cocode-medium text-foreground-secondary">
          {gt`Home Screen widget`}
        </Text>
      </View>
      {widget === undefined ? (
        <Text className="text-sm text-foreground-secondary">
          {result._tag === "Failure"
            ? gt`This widget couldn't load. Check that its environment is connected.`
            : widgets === undefined || widgets === null
              ? gt`Loading widget…`
              : gt`This widget was deleted.`}
        </Text>
      ) : (
        <>
          <WidgetPreview widget={widget} />
          <Button
            label={gt`Add to Home Screen`}
            icon="plus"
            tone="primary"
            size="compact"
            onPress={() => addHomeWidgetToHomeScreen(m, props.environmentId, widget)}
          />
        </>
      )}
    </View>
  );
}

function WidgetPreview(props: { readonly widget: HomeWidget }) {
  const { widget } = props;
  return (
    <View className="gap-1.5">
      <Text className="text-base font-cocode-semibold text-foreground" numberOfLines={1}>
        {widget.title}
      </Text>
      {widget.elements.slice(0, MAX_PREVIEW_ELEMENTS).map((element, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- elements have no ids, and their position is what the widget addresses
        <PreviewElement key={index} element={element} />
      ))}
    </View>
  );
}

function PreviewElement(props: { readonly element: HomeWidget["elements"][number] }) {
  const { element } = props;
  switch (element.type) {
    case "text":
      return (
        <Text
          className={cn(
            element.style === "metric"
              ? "text-xl font-cocode-semibold text-foreground"
              : element.style === "title"
                ? "text-base font-cocode-semibold text-foreground"
                : element.style === "caption"
                  ? "text-2xs text-foreground-secondary"
                  : "text-sm text-foreground",
          )}
          numberOfLines={2}
        >
          {element.text}
        </Text>
      );
    case "gauge": {
      const percent = Math.round(Math.min(Math.max(element.value, 0), 1) * 100);
      return (
        <View className="gap-1">
          <Text className="text-xs text-foreground-secondary" numberOfLines={1}>
            {element.label}
          </Text>
          <View className="h-1.5 overflow-hidden rounded-full bg-subtle-strong">
            <View className="h-1.5 rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </View>
        </View>
      );
    }
    case "list":
      return (
        <View className="gap-1">
          {element.items.slice(0, 4).map((item, index) => (
            <View
              // oxlint-disable-next-line react/no-array-index-key -- list items have no ids
              key={index}
              className="flex-row items-center gap-1.5"
            >
              {item.done === undefined ? (
                <Text className="text-sm text-foreground">•</Text>
              ) : (
                <SymbolView
                  name={item.done ? "checkmark.circle.fill" : "circle"}
                  size={14}
                  tintColorClassName={
                    item.done ? "accent-foreground-secondary" : "accent-foreground"
                  }
                  type="monochrome"
                />
              )}
              <Text
                className={cn(
                  "min-w-0 shrink text-sm",
                  item.done === true ? "text-foreground-secondary line-through" : "text-foreground",
                )}
                numberOfLines={1}
              >
                {item.text}
              </Text>
            </View>
          ))}
        </View>
      );
    case "counter":
      return (
        <Text className="text-sm text-foreground" numberOfLines={1}>
          {`${element.label}  ${element.value}`}
        </Text>
      );
    case "button":
      return (
        <Text className="text-sm font-cocode-medium text-primary-text" numberOfLines={1}>
          {element.label}
        </Text>
      );
    case "row":
      return (
        <View className="flex-row gap-3">
          {element.items.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- elements have no ids, and their position is what the widget addresses
            <View key={index} className="min-w-0 flex-1">
              <PreviewElement element={item} />
            </View>
          ))}
        </View>
      );
    default: {
      const unreachable: never = element;
      return unreachable;
    }
  }
}
