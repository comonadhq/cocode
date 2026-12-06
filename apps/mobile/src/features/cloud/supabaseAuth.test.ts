import {
  AuthRetryableFetchError,
  type AuthTokenResponse,
  type OAuthResponse,
  type Session,
  type SignInWithOAuthCredentials,
} from "@supabase/supabase-js";
import * as WebBrowser from "expo-web-browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { signInWithGoogle } from "./supabaseAuth";

vi.mock("react-native", () => ({}));
vi.mock("expo-network", () => ({}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-linking", () => ({ createURL: (path: string) => `cocode-dev://${path}` }));
vi.mock("expo-web-browser", () => ({
  WebBrowserResultType: { CANCEL: "cancel", DISMISS: "dismiss" },
  openAuthSessionAsync: vi.fn(),
}));

const REDIRECT_URI = "cocode-dev://auth/callback";
const AUTHORIZE_URL = "https://project.supabase.co/auth/v1/authorize?provider=google";

const session: Session = {
  access_token: "access-token",
  refresh_token: "refresh-token",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "8f0c2a4e-5d1b-4c3a-9e7f-6b2d1a0c9e8f",
    aud: "authenticated",
    app_metadata: { provider: "google" },
    user_metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
  },
};

const signedIn: AuthTokenResponse = { data: { user: session.user, session }, error: null };

function setup(
  browser: WebBrowser.WebBrowserAuthSessionResult | Error,
  exchange: AuthTokenResponse = signedIn,
) {
  const openAuthSession = vi.mocked(WebBrowser.openAuthSessionAsync).mockReset();
  if (browser instanceof Error) openAuthSession.mockRejectedValue(browser);
  else openAuthSession.mockResolvedValue(browser);
  const signInWithOAuth = vi.fn(
    async (_credentials: SignInWithOAuthCredentials): Promise<OAuthResponse> => ({
      data: { provider: "google", url: AUTHORIZE_URL },
      error: null,
    }),
  );
  const exchangeCodeForSession = vi.fn(async (_code: string) => exchange);
  const getSession = vi.fn(async () => ({ data: { session: null }, error: null }));
  return { auth: { signInWithOAuth, exchangeCodeForSession, getSession } };
}

describe("signInWithGoogle", () => {
  it("asks Google for the account chooser and keeps the redirect inside the auth session", async () => {
    const client = setup({ type: "success", url: `${REDIRECT_URI}?code=chooser-code` });

    await signInWithGoogle(client);

    expect(client.auth.signInWithOAuth.mock.calls).toEqual([
      [
        {
          provider: "google",
          options: {
            redirectTo: REDIRECT_URI,
            skipBrowserRedirect: true,
            queryParams: { prompt: "select_account" },
          },
        },
      ],
    ]);
    expect(vi.mocked(WebBrowser.openAuthSessionAsync).mock.calls).toEqual([
      [AUTHORIZE_URL, REDIRECT_URI],
    ]);
  });

  it("exchanges the returned code exactly once", async () => {
    const client = setup({ type: "success", url: `${REDIRECT_URI}?code=once-code` });

    await signInWithGoogle(client);

    expect(client.auth.exchangeCodeForSession.mock.calls).toEqual([["once-code"]]);
  });

  it.each([WebBrowser.WebBrowserResultType.CANCEL, WebBrowser.WebBrowserResultType.DISMISS])(
    "resolves with no error and no exchange when the auth session ends with %s",
    async (type) => {
      const client = setup({ type });

      await expect(signInWithGoogle(client)).resolves.toBeUndefined();
      expect(client.auth.exchangeCodeForSession.mock.calls).toEqual([]);
    },
  );

  it.each([
    {
      name: "a refused Google account says it is not linked and asks for another account",
      browser: {
        type: "success",
        url: `${REDIRECT_URI}?error=access_denied&error_code=signup_disabled&error_description=Signups%20not%20allowed`,
      },
      message:
        "This Google account is not linked to a CoCode account. Choose another account and try again.",
    },
    {
      name: "a return without a code asks for a retry",
      browser: { type: "success", url: REDIRECT_URI },
      message: "Google sign-in did not finish. Try again.",
    },
    {
      name: "an offline code exchange asks to check the connection, as on web",
      browser: { type: "success", url: `${REDIRECT_URI}?code=offline-code` },
      exchange: {
        data: { user: null, session: null },
        error: new AuthRetryableFetchError("Failed to fetch", 0),
      },
      message: "Could not reach the sign-in service. Check your connection and try again.",
    },
    {
      name: "an auth session that throws asks for a retry, not the library text",
      browser: new Error("User interaction is not allowed."),
      message: "Google sign-in did not finish. Try again.",
    },
  ] satisfies ReadonlyArray<{
    readonly name: string;
    readonly browser: WebBrowser.WebBrowserAuthSessionResult | Error;
    readonly exchange?: AuthTokenResponse;
    readonly message: string;
  }>)("$name", async ({ browser, exchange, message }) => {
    const client = setup(browser, exchange);

    await expect(signInWithGoogle(client)).rejects.toThrow(new Error(message));
  });
});
