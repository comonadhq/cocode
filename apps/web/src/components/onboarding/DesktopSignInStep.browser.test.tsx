import { AuthRetryableFetchError, GoTrueClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";

vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://supabase-desktop-step.test");
vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-desktop-step.test");
stubGlobal("desktopBridge", {
  getAppBranding: () => null,
  getClientSettings: async () => null,
  getLocalEnvironmentEnabled: () => true,
});

const { AuthProvider } = await import("../../auth/AuthProvider");
const { DesktopSignInStep } = await import("./DesktopSignInStep");

type SessionResult = Awaited<ReturnType<GoTrueClient["getSession"]>>;

const signedOut: SessionResult = { data: { session: null }, error: null };
const unreachable: SessionResult = {
  data: { session: null },
  error: new AuthRetryableFetchError("Failed to fetch", 0),
};

it.each([
  {
    outcome: "asks a signed-out person to sign in",
    read: signedOut,
    shown: "Sign in with Google",
    hidden: "Agent setup",
  },
  {
    outcome: "goes on to agent setup when the sign-in service did not confirm the session",
    read: unreachable,
    shown: "Agent setup",
    hidden: "Sign in with Google",
  },
])("$outcome", async ({ read, shown, hidden }) => {
  using _initialize = vi
    .spyOn(GoTrueClient.prototype, "initialize")
    .mockResolvedValue({ error: null });
  using _refresh = vi
    .spyOn(GoTrueClient.prototype, "startAutoRefresh")
    .mockResolvedValue(undefined);
  using _session = vi.spyOn(GoTrueClient.prototype, "getSession").mockResolvedValue(read);
  await using screen = await render(
    <AuthProvider>
      <DesktopSignInStep enabled>
        <p>Agent setup</p>
      </DesktopSignInStep>
    </AuthProvider>,
  );
  await expect.element(screen.getByText(shown)).toBeVisible();
  await expect.element(screen.getByText(hidden)).not.toBeInTheDocument();
});
