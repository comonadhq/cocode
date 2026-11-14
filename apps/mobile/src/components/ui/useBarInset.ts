import { HeaderHeightContext } from "@react-navigation/elements";
import { use } from "react";
import { Platform } from "react-native";

import { useAdaptiveWorkspaceLayout } from "../../features/layout/adaptive-workspace-context";
import { NATIVE_MAIL_SEARCH_TOOLBAR_CONTENT_INSET } from "../../features/layout/native-mail-search-toolbar";
import { useNativeMailSearchToolbar } from "../../native/use-native-mail-search-toolbar";
import type { AppBarSearch } from "./AppBar.types";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { IOS_NAV_BAR_HEIGHT } from "../../lib/layoutMetrics";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useToolbarLayout } from "./useToolbarLayout";

export function useBarInset(): number {
  const headerHeight = use(HeaderHeightContext);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const insets = useSafeAreaInsets();
  const toolbar = useToolbarLayout();
  if (Platform.OS === "android") {
    return toolbar.paddingTop + toolbar.height + toolbar.paddingBottom;
  }
  return headerHeight ?? columnMetrics?.safeArea.top ?? insets.top + IOS_NAV_BAR_HEIGHT;
}

export function useBarOverlap(): number {
  const barInset = useBarInset();
  return Platform.OS === "android" ? 0 : barInset;
}

export function useContentTopInset(): number {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  return Platform.OS === "ios" ? (columnMetrics?.safeArea.top ?? insets.top) : 0;
}

/** The content's bottom safe area on iOS, which a list with manual insets must add itself. */
export function useContentBottomInset(): number {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  return Platform.OS === "ios" ? (columnMetrics?.safeArea.bottom ?? insets.bottom) : 0;
}

export function useSearchToolbarInset(search: AppBarSearch | undefined): number {
  const { layout } = useAdaptiveWorkspaceLayout();
  const usesNativeMailSearchToolbar = useNativeMailSearchToolbar();
  return search !== undefined &&
    (search.compactToolbar ?? !layout.usesSplitView) &&
    usesNativeMailSearchToolbar
    ? NATIVE_MAIL_SEARCH_TOOLBAR_CONTENT_INSET
    : 0;
}

export function useSheetContentBottomInset(): number {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  return Platform.OS === "ios"
    ? (columnMetrics?.safeArea.bottom ?? insets.bottom) + 8
    : Math.max(insets.bottom, 18) + 18;
}

/** The bottom safe area a list in a sheet pads itself: Android's, which its sheets don't adjust for. */
export function useUnadjustedBottomInset(): number {
  const insets = useSafeAreaInsets();
  return Platform.OS === "android" ? insets.bottom : 0;
}
