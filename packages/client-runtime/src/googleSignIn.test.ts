import type { AuthCallback } from "@cocode/shared/auth";
import {
  AuthApiError,
  AuthError,
  AuthRetryableFetchError,
  type OAuthResponse,
  type Session,
} from "@supabase/supabase-js";
import { describe, expect, it } from "vite-plus/test";

import {
  completeAuthCallback,
  requestGoogleSignIn,
  type GoogleSignInOutcome,
} from "./googleSignIn.ts";

type ExchangeClient = Parameters<typeof completeAuthCallback>[0];
type ExchangeResult = Awaited<ReturnType<ExchangeClient["auth"]["exchangeCodeForSession"]>>;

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

const didNotFinish: GoogleSignInOutcome = {
  kind: "failed",
  message: "Google sign-in did not finish. Try again.",
};

function fakeClient({
  exchange = async () => signedIn,
  storedSession = null,
}: {
  readonly exchange?: () => Promise<ExchangeResult>;
  readonly storedSession?: Session | null;
} = {}) {
  const exchangedCodes: string[] = [];
  const client: ExchangeClient = {
    auth: {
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
  return { client, exchangedCodes };
}

describe("requestGoogleSignIn", () => {
  it.each([
    [
      "fails with retry text when Supabase cannot build the Google URL",
      async (): Promise<OAuthResponse> => ({
        data: { provider: "google", url: null },
        error: new AuthError("Unsupported provider"),
      }),
    ],
    [
      "fails with retry text when the start rejects",
      async (): Promise<OAuthResponse> => {
        throw new Error("SecureStore is not available");
      },
    ],
  ] satisfies ReadonlyArray<readonly [string, () => Promise<OAuthResponse>]>)(
    "%s",
    async (_, signInWithOAuth) => {
      const start = requestGoogleSignIn(
        { auth: { signInWithOAuth } },
        { redirectTo: "cocode-dev://auth/callback", skipBrowserRedirect: true },
      );

      await expect(start).resolves.toEqual({
        kind: "failed",
        message: "Could not start Google sign-in. Try again.",
      });
    },
  );
});

describe("completeAuthCallback", () => {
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
      "fails with retry text when the exchange returns an AuthApiError",
      { kind: "code", code: "missing-flow" },
      async () =>
        exchangeError(new AuthApiError("no valid flow state", 404, "flow_state_not_found")),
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
      "shows the callback text as is for a refused account",
      { kind: "error", message: "Choose another account and try again." },
      async () => signedIn,
      null,
      { kind: "failed", message: "Choose another account and try again." },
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
      GoogleSignInOutcome,
    ]
  >)("%s", async (_, callback, exchange, storedSession, expected) => {
    const { client } = fakeClient({ exchange, storedSession });
    await expect(completeAuthCallback(client, callback)).resolves.toEqual(expected);
  });
});
