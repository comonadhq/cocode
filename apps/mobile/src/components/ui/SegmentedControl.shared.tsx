import { useState } from "react";
import { I18nManager, Platform, Pressable, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";

import { segmentedControlColors } from "./segmentedControlColors";
import { segmentFrames, selectionFrame } from "./segmentedControlLayout";
import { AppText } from "./AppText";
import { useControlTheme } from "./useControlTheme";
import type { SegmentedControlProps } from "./SegmentedControl.types";

export type { SegmentedControlProps } from "./SegmentedControl.types";

export function SegmentedControl<Value extends string | number>(
  props: SegmentedControlProps<Value>,
) {
  const { colorScheme, colors, themeId } = useControlTheme();
  const [width, setWidth] = useState(0);
  const [measurements, setMeasurements] = useState<ReadonlyMap<string, number>>(() => new Map());
  const reduceMotion = useReducedMotion();
  const selectedIndex = props.options.findIndex((option) => option.value === props.selected);
  const frames = segmentFrames(
    width - 6,
    props.options.map((option) => measurements.get(option.label)),
  );
  const rtl = I18nManager.isRTL;
  const selectedPosition = useDerivedValue(() =>
    withTiming(selectedIndex, { duration: reduceMotion ? 0 : 160 }),
  );
  const selectionStyle = useAnimatedStyle(() => {
    const indicator = selectionFrame(frames, selectedPosition.value, rtl);
    return { width: indicator.width, transform: [{ translateX: indicator.translateX }] };
  });
  const { trackColor, selectedColor, selectedTextColor, mutedColor } = segmentedControlColors(
    colors,
    colorScheme,
    props.variant,
    Platform.OS,
    themeId,
  );
  const minHeight = props.size === "compact" ? 32 : Platform.OS === "android" ? 40 : 36;

  return (
    <View collapsable={false} className={props.className}>
      <View
        aria-hidden
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        className="absolute items-start opacity-0"
      >
        {props.options.map((option) => (
          <View
            key={JSON.stringify([option.value, option.label])}
            className="px-2"
            onLayout={(event) => {
              const naturalWidth = Math.ceil(event.nativeEvent.layout.width);
              setMeasurements((current) =>
                current.get(option.label) === naturalWidth
                  ? current
                  : new Map(current).set(option.label, naturalWidth),
              );
            }}
          >
            <AppText textRole="footnote" className="font-cocode-bold" numberOfLines={1}>
              {option.label}
            </AppText>
          </View>
        ))}
      </View>
      <View
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        className="flex-row rounded-full p-[3px]"
        style={{
          minHeight,
          backgroundColor: trackColor,
        }}
      >
        {selectedIndex >= 0 && width > 0 ? (
          <Animated.View
            pointerEvents="none"
            className="absolute bottom-[3px] start-[3px] top-[3px] rounded-full"
            style={[
              {
                backgroundColor: selectedColor,
              },
              selectionStyle,
            ]}
          />
        ) : null}
        {props.options.map((option, index) => {
          const frame = frames[index];
          const selected = option.value === props.selected;
          return (
            <Pressable
              key={`${typeof option.value}:${option.value}`}
              accessibilityRole={props.role ?? "button"}
              accessibilityLabel={option.accessibilityLabel ?? option.label}
              accessibilityState={{ selected }}
              onPress={() => props.onSelect(option.value)}
              className="items-center justify-center rounded-full px-2 py-1 active:opacity-70"
              style={[{ minHeight: minHeight - 6 }, frame ? { width: frame.width } : { flex: 1 }]}
            >
              <AppText
                textRole="footnote"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
                className={selected ? "font-cocode-bold" : "font-cocode-medium"}
                style={{
                  color: selected ? selectedTextColor : mutedColor,
                }}
              >
                {option.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
