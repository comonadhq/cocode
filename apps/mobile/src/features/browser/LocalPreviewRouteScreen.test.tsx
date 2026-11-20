import { EnvironmentId } from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { TunnelWebView } from "./TunnelWebView";

const { Children, tunnel } = vi.hoisted(() => {
  const tunnel: { props: ComponentProps<typeof TunnelWebView> | null } = { props: null };
  return {
    Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
    tunnel,
  };
});

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: Children,
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => <p>{title}</p>,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../state/entities", () => ({ useEnvironmentPreviewTunnelOff: () => false }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("../../state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("./BrowserBar", () => ({
  BrowserChrome: ({
    children,
  }: {
    children: (page: { topInset: number; onScrollDirection: () => void }) => ReactNode;
  }) => children({ topInset: 0, onScrollDirection: () => {} }),
}));
vi.mock("./TunnelWebView", () => ({
  TunnelWebView: (props: ComponentProps<typeof TunnelWebView>) => {
    tunnel.props = props;
    return null;
  },
}));

import { LocalPreviewScreen } from "./LocalPreviewRouteScreen";

it("drops a page's unroutable notice when the next page commits, so that page's report shows", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const view = () => requirePresent(tunnel.props);
  act(() =>
    root.render(
      <LocalPreviewScreen
        environmentId={EnvironmentId.make("environment")}
        url="http://localhost:3000/"
        onClose={() => {}}
      />,
    ),
  );

  act(() => view().onUnroutable?.({ reason: "loopback", url: "http://127.0.0.1:3000/x.png" }));
  expect(container.textContent).toContain("This page also loads 127.0.0.1:3000");

  act(() => {
    view().onPageCommit?.();
    view().onNavigationChange({
      url: "http://localhost:3000/about",
      title: "About",
      loading: true,
      canGoBack: true,
      canGoForward: false,
    });
  });
  act(() => view().onUnroutable?.({ reason: "insecure", url: "http://localhost:3000/about" }));

  expect(container.textContent).toContain("This page needs a secure connection");
  expect(container.textContent).not.toContain("This page also loads");
  act(() => root.unmount());
});
