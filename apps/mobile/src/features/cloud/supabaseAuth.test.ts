import * as NodeCrypto from "node:crypto";

import {
  AuthRetryableFetchError,
  AuthSessionMissingError,
  type AuthTokenResponse,
  type OAuthResponse,
  type Session,
  type SignInWithOAuthCredentials,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSessionReader,
  createSupabaseAuthClient,
  runGoogleSignIn,
  type AuthSessionResult,
  type AuthSessionState,
} from "./supabaseAuth.logic";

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

it("[control:ios-token] keeps a temporary refresh failure distinct from a missing session", async () => {
  const offline = new AuthRetryableFetchError("Offline", 0);
  const noSession = { session: null };
  const getSession = vi
    .fn<SupabaseClient["auth"]["getSession"]>()
    .mockResolvedValueOnce({ data: noSession, error: offline })
    .mockResolvedValueOnce(signedIn)
    .mockRejectedValueOnce(offline)
    .mockResolvedValueOnce({ data: noSession, error: new AuthSessionMissingError() })
    .mockResolvedValueOnce({ data: noSession, error: null });
  const reader = createSessionReader({ getSession });

  await expect(reader.getToken()).rejects.toBe(offline);
  await expect(reader.getToken()).resolves.toBe(session.access_token);
  await expect(reader.getToken()).rejects.toBe(offline);
  await expect(reader.getToken()).resolves.toBeNull();
  await expect(reader.getToken()).resolves.toBeNull();
});

it("keeps a valid read on refocus but discards it after sign-out and sign-in", async () => {
  const late = Promise.withResolvers<typeof signedIn>();
  const next = { ...session, access_token: "next-token" };
  const getSession = vi
    .fn<SupabaseClient["auth"]["getSession"]>()
    .mockResolvedValueOnce(signedIn)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ data: { session: next }, error: null });
  const reader = createSessionReader({ getSession });
  const publish = () => undefined;
  reader.receive("SIGNED_IN", session, publish);
  const refocus = reader.getToken();
  reader.receive("SIGNED_IN", session, publish);
  await expect(refocus).resolves.toBe(session.access_token);
  const pending = reader.getToken();
  reader.receive("SIGNED_OUT", null, publish);
  reader.receive("SIGNED_IN", next, publish);
  late.resolve(signedIn);
  await expect(pending).resolves.toBeNull();
  await expect(reader.getToken()).resolves.toBe("next-token");
});

it("refreshes a live token via refreshSession and discards stale refreshes after sign-out", async () => {
  const late = Promise.withResolvers<typeof signedIn>();
  const fresh = { ...session, access_token: "fresh-token" };
  const refreshSession = vi
    .fn<SupabaseClient["auth"]["refreshSession"]>()
    .mockResolvedValueOnce({ data: { user: session.user, session: fresh }, error: null })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({
      data: { user: null, session: null },
      error: new AuthSessionMissingError(),
    });
  const reader = createSessionReader({
    getSession: vi.fn(async () => signedIn),
    refreshSession,
  });
  const publish = () => undefined;
  reader.receive("SIGNED_IN", session, publish);

  await expect(reader.refreshToken()).resolves.toBe("fresh-token");

  const staleRefresh = reader.refreshToken();
  reader.receive("SIGNED_OUT", null, publish);
  late.resolve({ data: { user: session.user, session: fresh }, error: null });
  await expect(staleRefresh).resolves.toBeNull();

  reader.receive("SIGNED_IN", session, publish);
  await expect(reader.refreshToken()).resolves.toBeNull();
});

it("reports no state for an empty first event until the session read answers", async () => {
  const read = Promise.withResolvers<typeof signedIn>();
  const reader = createSessionReader({ getSession: () => read.promise });
  const states: AuthSessionState[] = [];
  const publish = (state: AuthSessionState) => states.push(state);

  const restored = reader.restore(publish);
  reader.receive("INITIAL_SESSION", null, publish);
  expect(states).toEqual([]);

  read.resolve(signedIn);
  await restored;
  reader.receive("SIGNED_OUT", null, publish);
  expect(states).toEqual([
    { session, authConfirmed: true },
    { session: null, authConfirmed: true },
  ]);
});

it.each(["active", "signed out"] as const)(
  "requests one session on overlapping wakeups, keeps each caller waiting and publishes only while current (%s)",
  async (account) => {
    const late = Promise.withResolvers<typeof signedIn>();
    const getSession = vi
      .fn<SupabaseClient["auth"]["getSession"]>()
      .mockResolvedValueOnce({
        data: { session: null },
        error: new AuthRetryableFetchError("Offline", 0),
      })
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(signedIn);
    const reader = createSessionReader({ getSession });
    const states: AuthSessionState[] = [];
    const publish = (state: AuthSessionState) => states.push(state);
    await reader.restore(publish);
    const first = reader.restore(publish);
    const second = reader.restore(publish).then(() => [...states]);
    if (account === "signed out") reader.receive("SIGNED_OUT", null, publish);
    late.resolve(signedIn);
    await first;
    expect(await second).toEqual(states);
    await reader.restore(publish);
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(states).toEqual([
      { session: null, authConfirmed: false },
      { session: account === "active" ? session : null, authConfirmed: true },
    ]);
  },
);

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
  it("sends the SHA-256 challenge of a native random verifier and keeps the verifier on the phone", async () => {
    using _webCrypto = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    vi.stubGlobal("crypto", undefined);
    const keychain = new Map<string, string>();
    const client = createSupabaseAuthClient("https://project.supabase.co", "publishable-key", {
      storage: {
        getItem: (key) => keychain.get(key) ?? null,
        setItem: (key, value) => void keychain.set(key, value),
        removeItem: (key) => void keychain.delete(key),
      },
      crypto: {
        getRandomValues: (values) => values.fill(0xab),
        digest: async (algorithm, data) =>
          new Uint8Array(NodeCrypto.createHash(algorithm).update(data).digest()).buffer,
      },
    });
    const { runtime, openAuthSession } = setup({ type: "cancel" });

    await runGoogleSignIn(client, runtime);

    const [authorizeUrl = ""] = openAuthSession.mock.calls[0] ?? [];
    const request = new URL(authorizeUrl).searchParams;
    expect({
      method: request.get("code_challenge_method"),
      challenge: request.get("code_challenge"),
      verifier: keychain.get("sb-project-auth-token-code-verifier"),
    }).toEqual({
      method: "s256",
      challenge: "a7FEV6D6xqAeUMt24mZWsP1Sc8mXZV3Gr8jWp4LlIZU",
      verifier: JSON.stringify("ab".repeat(56)),
    });
  });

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
