import {
  AuthRetryableFetchError,
  type AuthTokenResponse,
  type OAuthResponse,
  type Session,
  type SignInWithOAuthCredentials,
} from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vite-plus/test";

import { runGoogleSignIn, type AuthSessionResult } from "./supabaseAuth.logic";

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

function setup(browser: AuthSessionResult | Error, exchange: AuthTokenResponse = signedIn) {
  const openAuthSession = vi.fn(async (_url: string, _redirectUri: string) => {
    if (browser instanceof Error) throw browser;
    return browser;
  });
  const signInWithOAuth = vi.fn(
    async (_credentials: SignInWithOAuthCredentials): Promise<OAuthResponse> => ({
      data: { provider: "google", url: AUTHORIZE_URL },
      error: null,
    }),
  );
  const exchangeCodeForSession = vi.fn(async (_code: string) => exchange);
  const getSession = vi.fn(async () => ({ data: { session: null }, error: null }));
  return {
    client: { auth: { signInWithOAuth, exchangeCodeForSession, getSession } },
    runtime: {
      createRedirectUrl: (path: string) => `cocode-dev://${path}`,
      openAuthSession,
    },
    openAuthSession,
  };
}

describe("signInWithGoogle", () => {
  it("asks Google for the account chooser and keeps the redirect inside the auth session", async () => {
    const { client, runtime, openAuthSession } = setup({
      type: "success",
      url: `${REDIRECT_URI}?code=chooser-code`,
    });

    await runGoogleSignIn(client, runtime);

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
    expect(openAuthSession.mock.calls).toEqual([[AUTHORIZE_URL, REDIRECT_URI]]);
  });

  it("exchanges the returned code exactly once", async () => {
    const { client, runtime } = setup({ type: "success", url: `${REDIRECT_URI}?code=once-code` });

    await runGoogleSignIn(client, runtime);

    expect(client.auth.exchangeCodeForSession.mock.calls).toEqual([["once-code"]]);
  });

  it.each(["cancel", "dismiss"] as const)(
    "resolves with no error and no exchange when the auth session ends with %s",
    async (type) => {
      const { client, runtime } = setup({ type });

      await expect(runGoogleSignIn(client, runtime)).resolves.toBeUndefined();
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
    readonly browser: AuthSessionResult | Error;
    readonly exchange?: AuthTokenResponse;
    readonly message: string;
  }>)("$name", async ({ browser, exchange, message }) => {
    const { client, runtime } = setup(browser, exchange);

    await expect(runGoogleSignIn(client, runtime)).rejects.toThrow(new Error(message));
  });
});
