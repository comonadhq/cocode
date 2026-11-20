import { Platform } from "react-native";

import { GLASS_HEADER_OPTIONS, type AppScreenOptions } from "../../native/glass-header-options";
import { formSheetDetents } from "../../native/sheet-surface";

type HeaderStyle = "glass" | "solid" | "none";

const SOLID_HEADER_OPTIONS: AppScreenOptions = {
  headerBackButtonDisplayMode: "minimal",
  headerBackTitle: "",
  headerLargeTitle: false,
  headerShadowVisible: false,
  headerShown: true,
  headerTitleStyle: { fontSize: 18, fontWeight: "800" },
  headerTransparent: false,
};

function headerOptions(header: HeaderStyle, itemStyle: "editor" | "standard"): AppScreenOptions {
  if (header === "none") return { headerShown: false };
  if (header === "glass") {
    return itemStyle === "editor"
      ? GLASS_HEADER_OPTIONS
      : { ...GLASS_HEADER_OPTIONS, unstable_navigationItemStyle: undefined };
  }
  return {
    ...SOLID_HEADER_OPTIONS,
    unstable_navigationItemStyle:
      itemStyle === "editor" && Platform.OS === "ios" ? "editor" : undefined,
  };
}

export interface PageRouteOptions {
  readonly title?: string;
  readonly header?: HeaderStyle;
  /** iOS 26 groups a page's bar items like an editor; settings pages use the standard look. */
  readonly itemStyle?: "editor" | "standard";
  readonly duoMinimize?: "never" | "onScrollUp";
  readonly root?: boolean;
}

export function pageRoute(options: PageRouteOptions = {}): AppScreenOptions {
  return {
    ...headerOptions(options.header ?? "glass", options.itemStyle ?? "editor"),
    ...(options.title === undefined ? undefined : { title: options.title }),
    ...(options.duoMinimize
      ? { unstable_headerMinimizationBehavior: options.duoMinimize }
      : undefined),
    ...(options.root ? { headerBackVisible: false } : undefined),
  };
}

export interface SheetRouteOptions {
  readonly title?: string;
  readonly header?: HeaderStyle;
  readonly detent: number | "full";
  readonly maxDetent?: number;
  readonly androidMaxDetent?: number;
  readonly androidFit?: boolean;
  /**
   * Where an Android formSheet can't host the screen: "card" pushes it, "fullScreen" presents it
   * full screen (Android formSheets can't host a keyboard-driven composer).
   */
  readonly android?: "sheet" | "card" | "fullScreen";
  readonly spansRail?: boolean;
  readonly itemStyle?: "editor" | "standard";
  readonly duoMinimize?: "never" | "onScrollUp";
}

function sheetDetents(options: SheetRouteOptions): number[] {
  if (options.detent === "full") return [1];
  if (options.maxDetent !== undefined) return [options.detent, options.maxDetent];
  return formSheetDetents(options.detent, options.androidMaxDetent);
}

export function sheetRoute(options: SheetRouteOptions): AppScreenOptions {
  const header = headerOptions(options.header ?? "glass", options.itemStyle ?? "standard");
  const shared = {
    ...header,
    ...(options.title === undefined ? undefined : { title: options.title }),
    ...(options.duoMinimize
      ? { unstable_headerMinimizationBehavior: options.duoMinimize }
      : undefined),
    headerBackVisible: false,
    gestureEnabled: true,
  } satisfies AppScreenOptions;
  if (Platform.OS === "android" && options.android === "card") {
    return { ...shared, presentation: "card" };
  }
  if (Platform.OS === "android" && options.android === "fullScreen") {
    return { ...shared, presentation: "fullScreenModal" };
  }
  return {
    ...shared,
    presentation: "formSheet",
    sheetPrefersHorizontalBars: true,
    sheetGrabberVisible: true,
    sheetAllowedDetents:
      Platform.OS === "android" && options.androidFit ? "fitToContents" : sheetDetents(options),
    ...(Platform.OS === "android" ? { sheetCornerRadius: 28 } : undefined),
    ...(options.spansRail ? { nativeContentInsetHorizontally: false } : undefined),
  } as AppScreenOptions;
}

export interface ModalRouteOptions {
  readonly title?: string;
  readonly header?: HeaderStyle;
  readonly itemStyle?: "editor" | "standard";
  readonly duoMinimize?: "never" | "onScrollUp";
}

export function modalRoute(options: ModalRouteOptions = {}): AppScreenOptions {
  return {
    ...headerOptions(options.header ?? "none", options.itemStyle ?? "standard"),
    ...(options.title === undefined ? undefined : { title: options.title }),
    ...(options.duoMinimize
      ? { unstable_headerMinimizationBehavior: options.duoMinimize }
      : undefined),
    headerBackVisible: false,
    presentation: "fullScreenModal",
  };
}

export function immersiveRoute(
  options: {
    readonly hideSystemBars?: boolean;
    readonly fullWidth?: boolean;
  } = {},
) {
  return {
    presentation: "fullScreenModal",
    headerShown: false,
    gestureEnabled: false,
    ...(options.fullWidth
      ? { sheetPrefersHorizontalBars: true, nativeContentInsetHorizontally: false }
      : undefined),
    ...(options.hideSystemBars
      ? { autoHideHomeIndicator: true, navigationBarHidden: true, statusBarHidden: true }
      : undefined),
  } satisfies AppScreenOptions;
}
