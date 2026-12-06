import type { AuthCallback } from "@cocode/shared/auth";
import { AuthApiError, AuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  completeAuthCallback,
  readWebAuthReturn,
  startGoogleSignIn,
  takeWebAuthReturn,
  type GoogleSignInStatus,
  type WebAuthReturn,
} from "./googleSignIn";

type GoogleSignInClient = Parameters<typeof startGoogleSignIn>[0];
type SignInCredentials = Parameters<GoogleSignInClient["auth"]["signInWithOAuth"]>[0];
type ExchangeResult = Awaited<ReturnType<GoogleSignInClient["auth"]["exchangeCodeForSession"]>>;

const ORIGIN = "https://code.comonad.co.uk";
const AUTHORIZE_URL = "https://supabase.test/auth/v1/authorize?provider=google";
const SELECT_ACCOUNT = { prompt: "select_account" };

const session: Session = {
  access_token: "access-owner",
  refresh_token: "refresh-owner",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "owner",
    email: "owner@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

const signedIn: ExchangeResult = { data: { user: session.user, session }, error: null };
const exchangeError = (error: AuthApiError | AuthRetryableFetchError): ExchangeResult => ({
  data: { user: null, session: null },
  error,
});

function stubWindow(
  href: string,
  desktopBridge?: { openExternal: (url: string) => Promise<boolean> },
) {
  const saved = new Map<string, string>();
  const addresses: string[] = [];
  const fake = {
    location: new URL(href),
    history: {
      state: null,
      replaceState: (_state: unknown, _unused: string, url: string) => {
        addresses.push(url);
      },
    },
    sessionStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        saved.set(key, value);
      },
      removeItem: (key: string) => {
        saved.delete(key);
      },
    },
    desktopBridge,
  };
  vi.stubGlobal("window", fake);
  return { fake, saved, addresses, [Symbol.dispose]: () => void vi.unstubAllGlobals() };
}

function fakeClient({
  exchange = async () => signedIn,
  storedSession = null,
}: {
  readonly exchange?: () => Promise<ExchangeResult>;
  readonly storedSession?: Session | null;
} = {}) {
  const signIns: SignInCredentials[] = [];
  const exchangedCodes: string[] = [];
  const client: GoogleSignInClient = {
    auth: {
      signInWithOAuth: async (credentials) => {
        signIns.push(credentials);
        return { data: { provider: "google", url: AUTHORIZE_URL }, error: null };
      },
      exchangeCodeForSession: async (code) => {
        exchangedCodes.push(code);
        return exchange();
      },
      getSession: async () =>
        storedSession === null
          ? { data: { session: null }, error: null }
          : { data: { session: storedSession }, error: null },
    },
  };
  return { client, signIns, exchangedCodes };
}

describe("readWebAuthReturn", () => {
  it.each([
    [
      "restores the CLI connect hash after a code",
      `${ORIGIN}/auth/callback?code=pkce-code`,
      "/connect#state=s1&challenge=c1&port=4567",
      {
        callback: { kind: "code", code: "pkce-code" },
        returnTo: "/connect#state=s1&challenge=c1&port=4567",
      },
    ],
    [
      "never reads a /device user code as a callback",
      `${ORIGIN}/device?code=ABCD-EFGH`,
      "/settings",
      null,
    ],
    [
      "returns home instead of to another origin",
      `${ORIGIN}/auth/callback?code=pkce-code`,
      "//evil.example/steal",
      { callback: { kind: "code", code: "pkce-code" }, returnTo: "/" },
    ],
    [
      "returns home without a saved page",
      `${ORIGIN}/auth/callback?code=pkce-code`,
      null,
      { callback: { kind: "code", code: "pkce-code" }, returnTo: "/" },
    ],
  ] satisfies ReadonlyArray<readonly [string, string, string | null, WebAuthReturn | null]>)(
    "%s",
    (_, href, storedReturnTo, expected) => {
      expect(readWebAuthReturn(href, storedReturnTo)).toEqual(expected);
    },
  );
});

describe("startGoogleSignIn", () => {
  it.each([
    [
      "redirects a web page and saves its path, query and hash",
      `${ORIGIN}/device?code=ABCD-EFGH#step=2`,
      undefined,
      {
        status: { kind: "redirecting" },
        signIns: [
          {
            provider: "google",
            options: { redirectTo: `${ORIGIN}/auth/callback`, queryParams: SELECT_ACCOUNT },
          },
        ],
        saved: ["/device?code=ABCD-EFGH#step=2"],
        opened: [],
      },
    ],
    [
      "opens the system browser from the desktop shell",
      "cocode-dev://app/settings",
      true,
      {
        status: { kind: "waiting-for-browser" },
        signIns: [
          {
            provider: "google",
            options: {
              redirectTo: "cocode-dev://auth/callback",
              skipBrowserRedirect: true,
              queryParams: SELECT_ACCOUNT,
            },
          },
        ],
        saved: [],
        opened: [AUTHORIZE_URL],
      },
    ],
    [
      "fails when the desktop shell cannot open the browser",
      "cocode://app/settings",
      false,
      {
        status: {
          kind: "failed",
          message: "Could not open your browser for Google sign-in. Try again.",
        },
        signIns: [
          {
            provider: "google",
            options: {
              redirectTo: "cocode://auth/callback",
              skipBrowserRedirect: true,
              queryParams: SELECT_ACCOUNT,
            },
          },
        ],
        saved: [],
        opened: [AUTHORIZE_URL],
      },
    ],
  ] satisfies ReadonlyArray<
    readonly [
      string,
      string,
      boolean | undefined,
      {
        readonly status: GoogleSignInStatus;
        readonly signIns: readonly SignInCredentials[];
        readonly saved: readonly string[];
        readonly opened: readonly string[];
      },
    ]
  >)("%s", async (_, href, browserOpens, expected) => {
    const opened: string[] = [];
    using browser = stubWindow(
      href,
      browserOpens === undefined
        ? undefined
        : {
            openExternal: async (url) => {
              opened.push(url);
              return browserOpens;
            },
          },
    );
    const { client, signIns } = fakeClient();

    const status = await startGoogleSignIn(client);

    expect({ status, signIns, saved: [...browser.saved.values()], opened }).toEqual(expected);
  });

  it("takes the code off the callback address and returns to the page that started sign-in", async () => {
    using browser = stubWindow(`${ORIGIN}/connect#state=s1&challenge=c1&port=4567`);
    await startGoogleSignIn(fakeClient().client);
    browser.fake.location = new URL(`${ORIGIN}/auth/callback?code=pkce-code`);

    expect({
      callback: takeWebAuthReturn(),
      addresses: browser.addresses,
      saved: [...browser.saved.values()],
    }).toEqual({
      callback: { kind: "code", code: "pkce-code" },
      addresses: ["/connect#state=s1&challenge=c1&port=4567"],
      saved: [],
    });
  });
});

describe("completeAuthCallback", () => {
  const didNotFinish: GoogleSignInStatus = {
    kind: "failed",
    message: "Google sign-in did not finish. Try again.",
  };

  it("exchanges a code once across repeated deliveries and gives each the same status", async () => {
    const { client, exchangedCodes } = fakeClient({
      exchange: async () =>
        exchangeError(new AuthApiError("flow state has expired", 422, "flow_state_expired")),
    });
    const callback: AuthCallback = { kind: "code", code: "repeated-code" };

    const concurrent = await Promise.all([
      completeAuthCallback(client, callback),
      completeAuthCallback(client, callback),
    ]);
    const later = await completeAuthCallback(client, callback);

    expect({ statuses: [...concurrent, later], exchangedCodes }).toEqual({
      statuses: [didNotFinish, didNotFinish, didNotFinish],
      exchangedCodes: ["repeated-code"],
    });
  });

  it.each([
    [
      "fails with retry text on bad_code_verifier",
      { kind: "code", code: "bad-verifier" },
      async () =>
        exchangeError(new AuthApiError("code verifier mismatch", 400, "bad_code_verifier")),
      null,
      didNotFinish,
    ],
    [
      "fails with retry text on flow_state_not_found",
      { kind: "code", code: "missing-flow" },
      async () =>
        exchangeError(new AuthApiError("no valid flow state", 404, "flow_state_not_found")),
      null,
      didNotFinish,
    ],
    [
      "fails with retry text on flow_state_expired",
      { kind: "code", code: "expired-flow" },
      async () =>
        exchangeError(new AuthApiError("flow state has expired", 422, "flow_state_expired")),
      null,
      didNotFinish,
    ],
    [
      "asks to check the connection on AuthRetryableFetchError",
      { kind: "code", code: "offline" },
      async () => exchangeError(new AuthRetryableFetchError("Failed to fetch", 0)),
      null,
      {
        kind: "failed",
        message: "Could not reach the sign-in service. Check your connection and try again.",
      },
    ],
    [
      "fails with retry text when the exchange rejects",
      { kind: "code", code: "rejected" },
      async () => {
        throw new Error("lock acquire timed out");
      },
      null,
      didNotFinish,
    ],
    [
      "shows a refused account with retry text",
      { kind: "error", message: "Signups not allowed for this instance" },
      async () => signedIn,
      null,
      {
        kind: "failed",
        message: "Google sign-in failed: Signups not allowed for this instance. Try again.",
      },
    ],
    [
      "treats a failed duplicate exchange as done while a session exists",
      { kind: "code", code: "duplicate" },
      async () =>
        exchangeError(new AuthApiError("no valid flow state", 404, "flow_state_not_found")),
      session,
      { kind: "idle" },
    ],
  ] satisfies ReadonlyArray<
    readonly [
      string,
      AuthCallback,
      () => Promise<ExchangeResult>,
      Session | null,
      GoogleSignInStatus,
    ]
  >)("%s", async (_, callback, exchange, storedSession, expected) => {
    const { client } = fakeClient({ exchange, storedSession });
    await expect(completeAuthCallback(client, callback)).resolves.toEqual(expected);
  });
});
