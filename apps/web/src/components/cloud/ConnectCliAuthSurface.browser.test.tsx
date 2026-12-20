import { GoTrueClient, type Session } from "@supabase/supabase-js";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { AuthProvider } from "../../auth/AuthProvider";
import { render } from "../../../test/render";
import { ConnectCliAuthorizeSurface } from "./ConnectCliAuthSurface";

const RELAY_ORIGIN = "https://relay-cli.test";

const signedInSession: Session = {
  access_token: "access",
  refresh_token: "refresh",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "user",
    email: "user@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

function visit(path: string): Disposable {
  const previous = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", path);
  return {
    [Symbol.dispose]: () => window.history.replaceState(window.history.state, "", previous),
  };
}

it("sends one authorization when Retry is pressed twice while the session loads", async () => {
  using stack = new DisposableStack();
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://supabase-cli-auth.test");
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", RELAY_ORIGIN);
  stack.defer(() => void vi.unstubAllEnvs());

  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((cb) => ({
      data: { subscription: { id: "sub", callback: cb, unsubscribe: () => {} } },
    })),
  );
  const getSession = stack.use(
    vi.spyOn(GoTrueClient.prototype, "getSession").mockResolvedValue({
      data: { session: signedInSession },
      error: null,
    }),
  );

  const realFetch = globalThis.fetch;
  let authorizeCalls = 0;
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.href,
      );
      if (url.origin !== RELAY_ORIGIN) return realFetch(input, init);
      authorizeCalls += 1;
      return authorizeCalls === 1
        ? Response.json({ error: "unavailable" }, { status: 503 })
        : Response.json({ error: "expired_token" }, { status: 400 });
    }),
  );

  using _page = visit("/connect#state=state-1&challenge=challenge-1&port=34338");
  await using screen = await render(
    <AuthProvider>
      <ConnectCliAuthorizeSurface />
    </AuthProvider>,
  );
  const retry = screen.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeVisible();
  expect(authorizeCalls).toBe(1);

  let resolveSession = (_session: Session) => {};
  getSession.mockReturnValue(
    new Promise((resolve) => {
      resolveSession = (session) => resolve({ data: { session }, error: null });
    }),
  );

  await userEvent.click(retry);
  await userEvent.click(retry);
  resolveSession(signedInSession);

  await expect.element(screen.getByText(/This request expired/)).toBeVisible();
  expect(authorizeCalls).toBe(2);
});
