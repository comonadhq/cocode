import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const subscribers = vi.hoisted(() => new Set<() => void>());
const { childrenOnly, alert, registration, save, preferences } = vi.hoisted(() => ({
  childrenOnly: ({ children }: { children: ReactNode }) => children,
  alert: vi.fn(),
  registration: vi.fn(),
  save: vi.fn(),
  preferences: vi.fn(),
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-notifications", () => ({}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "preferences" ? preferences() : "enabled"),
  useAtomSet: () => vi.fn(),
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: "span" }));
vi.mock("../../components/ui/Dialog", () => ({ alert }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: childrenOnly }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../lib/permissionStatusAtom", () => ({ makePermissionStatusAtom: () => "status" }));
vi.mock("../../lib/runtime", () => ({ runtime: { runPromiseExit: Effect.runPromiseExit } }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/session", () => ({}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: "preferences",
  saveMobilePreferences: { run: save },
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useSavedRemoteConnections: () => ({ savedConnectionsById: {} }),
}));
vi.mock("../agent-awareness/androidNotifications", () => ({
  supportsAndroidLiveUpdateSettings: () => false,
}));
vi.mock("../agent-awareness/capabilities", () => ({ supportsAgentAwarenessPush: () => true }));
vi.mock("../agent-awareness/notificationPermissions", () => ({}));
vi.mock("../agent-awareness/remoteRegistration", () => ({
  agentAwarenessNotificationsReady: () => false,
  getAgentAwarenessRegistrationStatus: registration,
  subscribeAgentAwarenessRegistrationStatus: (callback: () => void) => {
    subscribers.add(callback);
    return () => {
      subscribers.delete(callback);
    };
  },
  updateAgentAwarenessRegistrationPreferences: () => Effect.void,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => true }));
vi.mock("../cloud/supabaseAuth", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, getToken: async () => null }),
}));
vi.mock("../cloud/managedRelayState", () => ({ refreshManagedRelayEnvironments: vi.fn() }));
vi.mock("../cloud/linkEnvironment", () => ({
  CloudEnvironmentLinkError: Schema.Never,
  linkEnvironmentToCloudWithPreference: vi.fn(),
  updateLinkedEnvironmentLiveActivityPreference: vi.fn(),
}));
vi.mock("./SettingsRouteScreen.logic", () => ({
  resolveAgentAwarenessPlatformPresentation: () => ({ supported: true }),
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: childrenOnly }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: childrenOnly }));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({ value, icon }: { value: boolean; icon: string }) => (
    <input id={icon} type="checkbox" checked={value} readOnly />
  ),
}));
vi.mock("./components/SettingsRow", () => ({
  SettingsRow: ({ onPress }: { onPress: () => void }) => <button onClick={onPress} />,
}));

import { SettingsNotificationsRouteScreen } from "./SettingsNotificationsRouteScreen";

class SavePreferenceError extends Schema.TaggedError<
  SavePreferenceError,
  { readonly brand: unique symbol }
>()("SavePreferenceError", { message: Schema.String }) {}

it("[control:sync-fix-50702] clears a saved Live Activity preference when registration fails and keeps it available after a failed write", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => act(() => root.render(<SettingsNotificationsRouteScreen />));
  const action = () => container.querySelector("button");
  const enabled = () =>
    container.querySelector<HTMLInputElement>('input[id="bolt.circle"]')?.checked;
  try {
    preferences.mockReturnValue(AsyncResult.success({ liveActivitiesEnabled: true }));
    registration.mockReturnValue("registered");
    render();
    expect(enabled()).toBe(true);
    expect(action()).toBeNull();
    registration.mockReturnValue("failed");
    act(() => {
      for (const notify of subscribers) notify();
    });
    expect(enabled()).toBe(false);
    expect(action()).not.toBeNull();
    using report = vi.spyOn(console, "warn").mockImplementation(() => {});
    save
      .mockReturnValueOnce(Effect.fail(new SavePreferenceError({ message: "Could not save" })))
      .mockReturnValueOnce(Effect.void);
    await act(async () => action()?.click());
    expect(report).toHaveBeenCalledWith(
      "[atom-command] live activity disable failed",
      expect.anything(),
    );
    expect(alert).toHaveBeenCalledWith("Live Activities unavailable", "Could not save");
    expect(action()).not.toBeNull();
    await act(async () => action()?.click());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({}, { liveActivitiesEnabled: false });
    expect(action()).toBeNull();
    expect(enabled()).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
