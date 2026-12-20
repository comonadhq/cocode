import {
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import {
  completeAuthCallback,
  requestGoogleSignIn,
  type GoogleSignInOutcome,
} from "@cocode/client-runtime/google-sign-in";
import { GOOGLE_SIGN_IN_DID_NOT_FINISH, readAuthCallback } from "@cocode/shared/auth";

export interface AuthSessionState {
  readonly session: Session | null;
  readonly authConfirmed: boolean;
}

export function createSessionReader(auth: Pick<SupabaseClient["auth"], "getSession">) {
  let userId: string | undefined;
  let generation = 0;
  let restoration: "idle" | "pending" | "confirmed" = "idle";

  const observe = (session: Session | null) => {
    restoration = "confirmed";
    if (session === null || session.user.id !== userId) {
      userId = session?.user.id;
      generation++;
    }
  };

  return {
    observe,
    reset() {
      observe(null);
      restoration = "idle";
    },
    async restore(publish: (next: AuthSessionState) => void) {
      if (restoration !== "idle") return;
      restoration = "pending";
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
      else restoration = "idle";
      publish(next);
    },
    async getToken() {
      const owner = generation;
      const { data, error } = await auth.getSession();
      if (generation !== owner) return null;
      if (isAuthRetryableFetchError(error)) throw error;
      return data.session?.access_token ?? null;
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
