import {
  GOOGLE_SIGN_IN_NOT_STARTED,
  requestGoogleSignIn,
  type GoogleSignInOutcome,
} from "@cocode/client-runtime/google-sign-in";
import type { DesktopBridge } from "@cocode/contracts/ipc";
import { desktopAuthRedirect, readAuthCallback, type AuthCallback } from "@cocode/shared/auth";
import type { SupabaseClient } from "@supabase/supabase-js";

export type GoogleSignInStatus =
  | GoogleSignInOutcome
  | { readonly kind: "redirecting" }
  | { readonly kind: "waiting-for-browser" }
  | { readonly kind: "completing" };

export interface WebAuthReturn {
  readonly callback: AuthCallback;
  readonly returnTo: string;
}

interface GoogleSignInClient {
  readonly auth: Pick<SupabaseClient["auth"], "signInWithOAuth">;
}

const WEB_CALLBACK_PATH = "/auth/callback";
const RETURN_TO_KEY = "cocode:google-sign-in-return-to";
const BROWSER_FAILED = "Could not open your browser for Google sign-in. Try again.";

const failed = (message: string): GoogleSignInStatus => ({ kind: "failed", message });

const isSameOriginPath = (path: string) => path.startsWith("/") && !path.startsWith("//");

export function readWebAuthReturn(
  href: string,
  storedReturnTo: string | null,
): WebAuthReturn | null {
  if (storedReturnTo === null) return null;
  const callback = readAuthCallback(href, new URL(WEB_CALLBACK_PATH, href).href);
  if (callback === null) return null;
  return { callback, returnTo: isSameOriginPath(storedReturnTo) ? storedReturnTo : "/" };
}

export function takeWebAuthReturn(): AuthCallback | null {
  if (window.desktopBridge !== undefined || window.location.pathname !== WEB_CALLBACK_PATH) {
    return null;
  }
  const storage = window.sessionStorage;
  const authReturn = readWebAuthReturn(window.location.href, storage.getItem(RETURN_TO_KEY));
  if (authReturn === null) return null;
  storage.removeItem(RETURN_TO_KEY);
  window.history.replaceState(window.history.state, "", authReturn.returnTo);
  return authReturn.callback;
}

export async function startGoogleSignIn(client: GoogleSignInClient): Promise<GoogleSignInStatus> {
  const bridge = window.desktopBridge;
  try {
    return bridge === undefined
      ? await startOnWeb(client)
      : await startInDesktopShell(client, bridge);
  } catch {
    return failed(GOOGLE_SIGN_IN_NOT_STARTED);
  }
}

async function startOnWeb(client: GoogleSignInClient): Promise<GoogleSignInStatus> {
  const { location } = window;
  window.sessionStorage.setItem(
    RETURN_TO_KEY,
    `${location.pathname}${location.search}${location.hash}`,
  );
  const start = await requestGoogleSignIn(client, {
    redirectTo: `${location.origin}${WEB_CALLBACK_PATH}`,
  });
  return start.kind === "started" ? { kind: "redirecting" } : start;
}

async function startInDesktopShell(
  client: GoogleSignInClient,
  bridge: Pick<DesktopBridge, "openExternal">,
): Promise<GoogleSignInStatus> {
  const start = await requestGoogleSignIn(client, {
    redirectTo: desktopAuthRedirect(window.location.protocol),
    skipBrowserRedirect: true,
  });
  if (start.kind === "failed") return start;
  return (await bridge.openExternal(start.url))
    ? { kind: "waiting-for-browser" }
    : failed(BROWSER_FAILED);
}
