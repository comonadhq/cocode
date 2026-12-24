import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { type AuthChangeEvent, GoTrueClient, type Session } from "@supabase/supabase-js";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { AuthProvider } from "../../auth/AuthProvider";
import { RemoveCoCodeConnectEnvironmentDialog } from "./RemoveCoCodeConnectEnvironmentDialog";

const session: Session = {
  access_token: "access-token",
  refresh_token: "refresh-token",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "user-1",
    email: "user@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

function setup() {
  const stack = new DisposableStack();
  const listeners = new Set<(event: AuthChangeEvent, session: Session | null) => void>();
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://supabase-remove-environment.test");
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  stack.defer(() => void vi.unstubAllEnvs());
  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi
      .spyOn(GoTrueClient.prototype, "getSession")
      .mockResolvedValue({ data: { session: null }, error: null }),
  );
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((callback) => {
      listeners.add(callback);
      const unsubscribe = () => void listeners.delete(callback);
      return { data: { subscription: { id: "sub", callback, unsubscribe } } };
    }),
  );
  return {
    signIn: () => act(() => listeners.forEach((listener) => listener("SIGNED_IN", session))),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

function RemoveStudioMac() {
  const [label, setLabel] = useState<string | null>("Studio Mac");
  return (
    <RemoveCoCodeConnectEnvironmentDialog
      environmentLabel={label}
      environmentId={EnvironmentId.make("studio-mac")}
      onCancel={() => setLabel(null)}
      onConfirm={() => {}}
    />
  );
}

it("links to the registered environments only while signed in, and closes before it opens them", async () => {
  using auth = setup();
  await using screen = await render(
    <AuthProvider>
      <RemoveStudioMac />
    </AuthProvider>,
    { router: "/settings/connections" },
  );
  const profileLink = page.getByRole("button", { name: "Profile" });
  await expect.element(page.getByText(/To deregister it there, use Profile\./)).toBeVisible();
  await expect.element(profileLink).not.toBeInTheDocument();

  await auth.signIn();
  await userEvent.click(profileLink);

  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(screen.router?.state.location).toMatchObject({
    pathname: "/settings/profile",
    hash: "registered-environments",
  });
});
