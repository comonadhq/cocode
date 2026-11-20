import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import type { AuthSessionTokens } from "../../auth/AuthProvider";
import { render } from "../../../test/render";

const session: AuthSessionTokens = {
  accessToken: "access",
  refreshToken: "refresh",
  expiresIn: 3600,
};

const state = vi.hoisted(() => ({
  getSession: vi.fn(),
  completeConnectCliAuthorization: vi.fn(),
}));

vi.mock(import("../../auth/AuthProvider"), () => ({
  requestSignInDialog: vi.fn(),
  useAuth: () => ({
    getToken: async () => "access",
    getSession: state.getSession,
    isLoaded: true,
    isSignedIn: true,
    authConfirmed: true,
    userId: "user",
    email: null,
    signOut: async () => {},
  }),
}));
vi.mock(import("../../cloud/connectCliAuth"), async (original) => ({
  ...(await original()),
  completeConnectCliAuthorization: state.completeConnectCliAuthorization,
}));

import { ConnectCliAuthorizeSurface } from "./ConnectCliAuthSurface";

function setup() {
  state.getSession.mockReset().mockResolvedValue(session);
  state.completeConnectCliAuthorization.mockReset();
}

function visit(path: string): Disposable {
  const previous = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", path);
  return {
    [Symbol.dispose]: () => window.history.replaceState(window.history.state, "", previous),
  };
}

it("sends one authorization when Retry is pressed twice while the session loads", async () => {
  setup();
  state.completeConnectCliAuthorization
    .mockResolvedValueOnce({ ok: false, reason: "unavailable" })
    .mockResolvedValue({ ok: false, reason: "expired" });
  using _page = visit("/connect#state=state-1&challenge=challenge-1&port=34338");
  await using screen = await render(<ConnectCliAuthorizeSurface />);
  const retry = screen.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeVisible();
  state.completeConnectCliAuthorization.mockClear();
  let resolveSession = (_session: AuthSessionTokens) => {};
  state.getSession.mockReturnValue(
    new Promise<AuthSessionTokens>((resolve) => {
      resolveSession = resolve;
    }),
  );

  await userEvent.click(retry);
  await userEvent.click(retry);
  resolveSession(session);

  await expect.element(screen.getByText(/This request expired/)).toBeVisible();
  expect(state.completeConnectCliAuthorization).toHaveBeenCalledTimes(1);
});
