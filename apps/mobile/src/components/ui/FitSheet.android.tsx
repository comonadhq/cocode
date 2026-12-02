import type { ReactNode } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { fitSheetBottomInset, type FitSheetProps } from "./FitSheet.types";
import { ScreenContent } from "./ScreenContent";
export type { FitSheetProps } from "./FitSheet.types";

export function FitSheet({
  header,
  footer,
  stickyFooter,
  avoidsKeyboard,
  children,
  contentContainerClassName = "gap-2 p-2",
  contentContainerStyle,
  ...scrollProps
}: FitSheetProps) {
  const insets = useSafeAreaInsets();
  const pinnedFooter =
    footer && stickyFooter ? (
      <View
        className="border-t border-border bg-sheet px-5 pt-2"
        style={{ paddingBottom: Math.max(insets.bottom, 10) }}
      >
        {footer}
      </View>
    ) : null;
  const inlineFooter =
    footer && !stickyFooter ? (
      <View
        className="mt-4 bg-sheet-solid pt-3"
        style={{ paddingBottom: Math.max(insets.bottom, 16) }}
      >
        <View style={{ minHeight: 48 }}>{footer}</View>
      </View>
    ) : null;
  return (
    // Material sheet drags follow the first nested-scrolling native view, and a header's
    // Compose button is one, so the content renders first in a reversed column.
    <SheetContainer avoidsKeyboard={avoidsKeyboard} fullHeight={Boolean(stickyFooter)}>
      {pinnedFooter}
      <ScreenContent fitToContents={!stickyFooter}>
        <ScrollView
          {...scrollProps}
          nestedScrollEnabled
          contentContainerClassName={contentContainerClassName}
          className={stickyFooter ? "flex-1" : "shrink grow-0"}
          contentContainerStyle={[
            inlineFooter ? undefined : { paddingBottom: fitSheetBottomInset(insets.bottom) },
            contentContainerStyle,
          ]}
        >
          {children}
          {inlineFooter}
        </ScrollView>
      </ScreenContent>
      {header}
    </SheetContainer>
  );
}

function SheetContainer(props: {
  readonly avoidsKeyboard?: boolean;
  readonly fullHeight?: boolean;
  readonly children: ReactNode;
}) {
  const { height } = useWindowDimensions();
  const style = props.fullHeight ? undefined : { maxHeight: height * 0.92 };
  const className = props.fullHeight
    ? "flex-1 flex-col-reverse bg-sheet"
    : "flex-col-reverse bg-sheet";
  return props.avoidsKeyboard ? (
    <KeyboardAvoidingView
      automaticOffset
      behavior="padding"
      collapsable={false}
      className={className}
      style={style}
    >
      {props.children}
    </KeyboardAvoidingView>
  ) : (
    <View collapsable={false} className={className} style={style}>
      {props.children}
    </View>
  );
}
