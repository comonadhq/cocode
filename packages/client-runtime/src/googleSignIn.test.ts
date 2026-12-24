import type { AuthCallback } from "@cocode/shared/auth";
import {
  AuthApiError,
  AuthError,
  AuthRetryableFetchError,
  GoTrueClient,
  type OAuthResponse,
  type Session,
} from "@supabase/supabase-js";
import { describe, expect, it } from "vite-plus/test";

import {
  completeAuthCallback,
  endSession,
  requestGoogleSignIn,
  type GoogleSignInOutcome,
  type SignOutReach,
  type SignOutResult,
} from "./googleSignIn.ts";
import { type CloudAccountSource, createCloudAccountService } from "./relay/cloudAccountService.ts";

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

type Reply = () => Promise<Response>;

const answers =
  (status: number, code?: string): Reply =>
  async () =>
    Response.json(
      { code, message: "refused" },
      { status, headers: { "x-supabase-api-version": "2024-01-01" } },
    );
const noNetwork: Reply = async () => {
  throw new TypeError("Failed to fetch");
};

async function signedInAccount(
  replies: ReadonlyArray<Reply>,
  stored: {
    readonly isStored?: boolean;
    readonly expiresAt?: number;
    readonly canDelete?: boolean;
  } = {},
) {
  const { isStored = true, expiresAt = 4_102_444_800, canDelete = true } = stored;
  const effects: string[] = [];
  const unanswered = [...replies];
  const storage = new Map(
    isStored ? [["session", JSON.stringify({ ...session, expires_at: expiresAt })]] : [],
  );
  const auth = new GoTrueClient({
    url: "https://auth.example.test",
    storageKey: "session",
    autoRefreshToken: false,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => void storage.set(key, value),
      removeItem: (key) => {
        if (!canDelete) throw new Error("SecureStore is not available");
        storage.delete(key);
      },
    },
    fetch: async (input, init) => {
      const { pathname, search } = new URL(new Request(input, init).url);
      effects.push(`${init?.method} ${pathname}${search}`);
      return (unanswered.shift() ?? noNetwork)();
    },
  });
  const activated = Promise.withResolvers<void>();
  const cleanedUp = Promise.withResolvers<void>();
  const account = createCloudAccountService<CloudAccountSource>({
    onStateChange: () => {},
    deactivate: () => {},
    detach: () => {},
    activate: () => activated.resolve(),
    cleanUp: async ({ accountId }) => {
      effects.push(`clean up ${accountId}`);
      cleanedUp.resolve();
    },
  });
  account.attach({
    addListener: (listener) => {
      listener({ user: session.user, authConfirmed: true });
      const { data } = auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") listener({ user: null, authConfirmed: true });
      });
      return () => data.subscription.unsubscribe();
    },
  });
  await activated.promise;
  return { client: { auth }, account, effects, cleanedUp: cleanedUp.promise };
}

describe("endSession", () => {
  it.each([
    [
      "ends only this device",
      "this-device",
      [answers(200)],
      {},
      { kind: "done" },
      ["POST /logout?scope=local"],
      "SignedOut",
    ],
    [
      "ends only the other devices",
      "other-devices",
      [answers(200)],
      {},
      { kind: "done" },
      ["POST /logout?scope=others"],
      "Active",
    ],
    [
      "reports an error result",
      "this-device",
      [answers(500)],
      {},
      { kind: "failed", reason: "other" },
      ["POST /logout?scope=local"],
      "Active",
    ],
    [
      "reports a lost connection",
      "this-device",
      [noNetwork],
      {},
      { kind: "failed", reason: "unreachable" },
      ["POST /logout?scope=local"],
      "Active",
    ],
    [
      "reports a rejected call",
      "this-device",
      [answers(200)],
      { canDelete: false },
      { kind: "failed", reason: "other" },
      ["POST /logout?scope=local"],
      "Active",
    ],
    [
      "drops a session that another device already ended",
      "this-device",
      [answers(403, "session_not_found"), answers(403, "session_not_found")],
      {},
      { kind: "done" },
      ["POST /logout?scope=local", "GET /user"],
      "SignedOut",
    ],
    [
      "keeps this device when an ended session cannot reach the others",
      "other-devices",
      [answers(403, "session_not_found")],
      {},
      { kind: "failed", reason: "other" },
      ["POST /logout?scope=others"],
      "Active",
    ],
    ...([401, 403, 404] as const).map(
      (status) =>
        [
          `reports a ${status} from the sign-out of the other devices`,
          "other-devices",
          [answers(status)],
          {},
          { kind: "failed", reason: "other" },
          ["POST /logout?scope=others"],
          "Active",
        ] as const,
    ),
    [
      "cannot sign out the other devices with no stored session",
      "other-devices",
      [],
      { isStored: false },
      { kind: "failed", reason: "other" },
      [],
      "Active",
    ],
    [
      "signs out with an error when the refresh of an expired token is refused",
      "this-device",
      [answers(400, "refresh_token_not_found")],
      { expiresAt: 1 },
      { kind: "failed", reason: "other" },
      ["POST /token?grant_type=refresh_token"],
      "SignedOut",
    ],
  ] satisfies ReadonlyArray<
    readonly [
      string,
      SignOutReach,
      ReadonlyArray<Reply>,
      Parameters<typeof signedInAccount>[1],
      SignOutResult,
      ReadonlyArray<string>,
      "Active" | "SignedOut",
    ]
  >)(
    "[control:profile-sign-out-failure] starts cleanup only when the session is gone: %s",
    async (_, reach, replies, stored, result, requests, state) => {
      const { client, account, effects } = await signedInAccount(replies, stored);

      expect(await endSession(client, reach)).toEqual(result);
      expect(effects.filter((effect) => !effect.startsWith("clean up"))).toEqual(requests);
      expect(account.getState()._tag).toBe(state);
    },
  );

  it("[control:profile-sign-out-retry] repeats only the sign-out after a failure", async () => {
    const { client, effects, cleanedUp } = await signedInAccount([noNetwork, answers(200)]);

    const first = await endSession(client, "this-device");
    const second = await endSession(client, "this-device");
    await cleanedUp;

    expect([first, second]).toEqual([{ kind: "failed", reason: "unreachable" }, { kind: "done" }]);
    expect(effects).toEqual([
      "POST /logout?scope=local",
      "POST /logout?scope=local",
      "clean up owner",
    ]);
  });
});
