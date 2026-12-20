import type { SupabaseClient } from "@supabase/supabase-js";
import {
  completeAuthCallback,
  requestGoogleSignIn,
  type GoogleSignInOutcome,
} from "@cocode/client-runtime/google-sign-in";
import { GOOGLE_SIGN_IN_DID_NOT_FINISH, readAuthCallback } from "@cocode/shared/auth";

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
