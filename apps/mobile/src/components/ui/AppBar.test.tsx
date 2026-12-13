import { act, createContext, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const header = vi.hoisted((): { options: Record<string, unknown> } => ({ options: {} }));

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => props.children,
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
}));
vi.mock("../../native/StackHeader", () => ({
  NativeStackScreenOptions: (props: { readonly options: Record<string, unknown> }) => {
    header.options = { ...header.options, ...props.options };
    return null;
  },
  useScreenOptionsWriter: () => null,
}));
vi.mock("./Toolbar", () => {
  const Toolbar = () => null;
  return { Toolbar: Object.assign(Toolbar, { Button: () => null, Custom: () => null }) };
});
vi.mock("./AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("./nativeHeaderMenu.ios", () => ({ createNativeHeaderMenu: () => null }));
vi.mock("./ScreenHeaderButton", () => ({ ScreenHeaderButton: () => null }));
vi.mock("./useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("../../native/NativeWorkspaceColumns", () => ({
  useNativeWorkspaceColumnsSupported: () => false,
}));
vi.mock("../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));
vi.mock("../../native/use-native-mail-search-toolbar", () => ({
  useNativeMailSearchToolbar: () => false,
}));
vi.mock("../../features/layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("../../features/layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../features/layout/inspector-bar-store", () => ({
  InspectorCloseContext: createContext(null),
}));
vi.mock("../../features/layout/native-mail-search-toolbar", () => ({
  createNativeMailSearchToolbarItem: () => null,
  NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED: false,
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { AppBar } from "./AppBar";

it("[control:sync-fix-51682] turns swipe-back on again when a guarded form has nothing left to lose", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const appBarRoot = createRoot(document.createElement("div"));
  header.options = {};
  try {
    const render = (guardBack: boolean) =>
      act(() =>
        appBarRoot.render(<AppBar title="Edit task" onBack={() => {}} guardBack={guardBack} />),
      );

    render(true);
    expect(header.options).toMatchObject({ gestureEnabled: false, headerBackVisible: false });

    render(false);
    expect(header.options).toMatchObject({ gestureEnabled: true, headerBackVisible: true });
  } finally {
    act(() => appBarRoot.unmount());
    vi.unstubAllGlobals();
  }
});
