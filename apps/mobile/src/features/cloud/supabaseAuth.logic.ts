import {
  type AuthChangeEvent,
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
  type SupportedStorage,
} from "@supabase/supabase-js";
import {
  completeAuthCallback,
  requestGoogleSignIn,
  type GoogleSignInOutcome,
} from "@cocode/client-runtime/google-sign-in";
import { GOOGLE_SIGN_IN_DID_NOT_FINISH, readAuthCallback } from "@cocode/shared/auth";
import type { CryptoDigestAlgorithm } from "expo-crypto";

interface NativeCrypto {
  readonly getRandomValues: (values: Uint32Array) => Uint32Array;
  readonly digest: (
    algorithm: CryptoDigestAlgorithm,
    data: Uint8Array<ArrayBuffer>,
  ) => Promise<ArrayBuffer>;
}

export function createSupabaseAuthClient(
  url: string,
  publishableKey: string,
  native: { readonly storage: SupportedStorage; readonly crypto: NativeCrypto },
) {
  // Hermes has no WebCrypto. Without it auth-js sends the PKCE verifier itself, made with Math.random.
  if (globalThis.crypto === undefined) {
    const { getRandomValues, digest } = native.crypto;
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: { getRandomValues, subtle: { digest } },
    });
  }
  return createClient(url, publishableKey, {
    auth: {
      flowType: "pkce",
      storage: native.storage,
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
    },
  });
}

export interface AuthSessionState {
  readonly session: Session | null;
  readonly authConfirmed: boolean;
}

type PublishAuthState = (next: AuthSessionState) => void;

type Restoration =
  | { readonly kind: "idle" }
  | { readonly kind: "pending"; readonly read: Promise<void> }
  | { readonly kind: "confirmed" };

export function createSessionReader(
  auth: Pick<SupabaseClient["auth"], "getSession"> &
    Partial<Pick<SupabaseClient["auth"], "refreshSession">>,
) {
  let userId: string | undefined;
  let generation = 0;
  let restoration: Restoration = { kind: "idle" };

  const observe = (session: Session | null) => {
    restoration = { kind: "confirmed" };
    if (session === null || session.user.id !== userId) {
      userId = session?.user.id;
      generation++;
    }
  };

  const readSession = async (publish: PublishAuthState) => {
    const owner = generation;
    const next = await auth.getSession().then(
      ({ data, error }) => ({
        session: data.session,
        authConfirmed: !isAuthRetryableFetchError(error),
      }),
      () => ({ session: null, authConfirmed: false }),
    );
    if (generation !== owner) return;
    if (next.authConfirmed) observe(next.session);
    else restoration = { kind: "idle" };
    publish(next);
  };

  return {
    receive(event: AuthChangeEvent, session: Session | null, publish: PublishAuthState) {
      if (event === "INITIAL_SESSION" && session === null) return;
      observe(session);
      publish({ session, authConfirmed: true });
    },
    reset() {
      observe(null);
      restoration = { kind: "idle" };
    },
    restore(publish: PublishAuthState): Promise<void> {
      switch (restoration.kind) {
        case "confirmed":
          return Promise.resolve();
        case "pending":
          return restoration.read;
        case "idle": {
          const read = readSession(publish);
          restoration = { kind: "pending", read };
          return read;
        }
      }
    },
    async getToken() {
      const owner = generation;
      const { data, error } = await auth.getSession();
      if (generation !== owner) return null;
      if (isAuthRetryableFetchError(error)) throw error;
      return data.session?.access_token ?? null;
    },
    async refreshToken() {
      if (auth.refreshSession === undefined) return null;
      const owner = generation;
      try {
        const { data, error } = await auth.refreshSession();
        if (generation !== owner || error) return null;
        return data.session?.access_token ?? null;
      } catch {
        return null;
      }
    },
  };
}

export interface GoogleSignInClient {
  readonly auth: Pick<
    SupabaseClient["auth"],
    "signInWithOAuth" | "exchangeCodeForSession" | "getSession"
  >;
}

export type AuthSessionResult =
  | { readonly type: "success"; readonly url: string }
  | { readonly type: "cancel" | "dismiss" | "opened" | "locked" };

export interface GoogleSignInRuntime {
  readonly createRedirectUrl: (path: string) => string;
  readonly openAuthSession: (url: string, redirectUri: string) => Promise<AuthSessionResult>;
}

const didNotFinish: GoogleSignInOutcome = {
  kind: "failed",
  message: GOOGLE_SIGN_IN_DID_NOT_FINISH,
};

async function googleSignInOutcome(
  client: GoogleSignInClient,
  runtime: GoogleSignInRuntime,
): Promise<GoogleSignInOutcome> {
  const redirectUri = runtime.createRedirectUrl("auth/callback");
  const start = await requestGoogleSignIn(client, {
    redirectTo: redirectUri,
    skipBrowserRedirect: true,
  });
  if (start.kind === "failed") return start;
  const result = await runtime.openAuthSession(start.url, redirectUri);
  if (result.type !== "success") return { kind: "idle" };
  const callback = readAuthCallback(result.url, redirectUri);
  return callback === null ? didNotFinish : completeAuthCallback(client, callback);
}

export async function runGoogleSignIn(
  client: GoogleSignInClient,
  runtime: GoogleSignInRuntime,
): Promise<void> {
  const outcome = await googleSignInOutcome(client, runtime).catch(() => didNotFinish);
  if (outcome.kind === "failed") throw new Error(outcome.message);
}
