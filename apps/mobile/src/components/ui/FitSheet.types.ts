import type { ReactNode } from "react";
import type { ScrollViewProps } from "react-native";

export interface FitSheetProps extends Omit<
  ScrollViewProps,
  "children" | "className" | "nestedScrollEnabled" | "contentInsetAdjustmentBehavior"
> {
  readonly header: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  /** Keeps the footer pinned outside the scroll area above the keyboard on both iOS and Android. */
  readonly stickyFooter?: boolean;
  readonly avoidsKeyboard?: boolean;
}

export const fitSheetBottomInset = (bottom: number) => Math.max(bottom, 18) + 18;
