import type { ReactNode, RefObject } from "react";
import type { ColorValue, TextInputInstance } from "react-native";
import type { AppSymbolName } from "./AppSymbol";

export interface AppBarAction {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly selected?: boolean;
  readonly tintColor?: ColorValue;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly overflowOnly?: boolean;
  readonly separateBackground?: boolean;
}

export type AppBarMenuItem =
  | {
      readonly id: string;
      readonly title: string;
      readonly icon?: string;
      readonly iconColor?: ColorValue;
      readonly subtitle?: string;
      readonly disabled?: boolean;
      readonly selected?: boolean;
      readonly destructive?: boolean;
      readonly onPress: () => void;
    }
  | {
      readonly id: string;
      readonly title?: string;
      readonly icon?: string;
      readonly inline?: boolean;
      readonly items: ReadonlyArray<AppBarMenuItem>;
    };

export interface AppBarMenu {
  readonly title: string;
  readonly icon: AppSymbolName;
  readonly status?: string;
  readonly separateBackground?: boolean;
  readonly items: ReadonlyArray<AppBarMenuItem>;
}

export interface AppBarConfirm {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
}

export interface AppBarSearch {
  readonly inputRef?: RefObject<TextInputInstance | null>;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly onSubmit?: ((query: string) => void) | undefined;
  readonly onClear?: (() => void) | undefined;
  readonly placeholder: string;
  readonly accessibilityLabel?: string;
  readonly mode?: "inline" | "collapsible";
  readonly compactToolbar?: boolean;
  readonly compactPlaceholder?: string;
  readonly closeAccessibilityLabel?: string;
  readonly clearAccessibilityLabel?: string;
  readonly active?: boolean;
  readonly onOpen?: () => void;
  readonly onClose?: () => void;
}

export interface AppBarProps {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly subtitle?: string | null;
  readonly subtitleAccent?: boolean;
  readonly actions?: ReadonlyArray<AppBarAction>;
  readonly refresh?: Pick<AppBarAction, "accessibilityLabel" | "disabled" | "onPress">;
  readonly menus?: ReadonlyArray<AppBarMenu>;
  readonly search?: AppBarSearch;
  readonly onBack?: () => void;
  readonly guardBack?: boolean;
  readonly onBackToList?: () => void;
  readonly onCompose?: () => void;
  readonly onClose?: () => void;
  readonly closeAccessibilityLabel?: string;
  readonly confirm?: AppBarConfirm;
  readonly leading?: ReactNode;
  readonly embedded?: boolean;
  readonly sheet?: boolean;
  readonly backInSplitView?: {
    readonly accessibilityLabel: string;
    readonly icon: string;
    readonly separateBackground?: boolean;
    readonly onPress?: () => void;
  };
  readonly hideBottomBorder?: boolean;
  readonly trailing?: ReactNode;
  readonly matchSearchSurface?: boolean;
  readonly optionsVersion?: unknown;
}
