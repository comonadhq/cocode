import type { DesktopBridge } from "@cocode/contracts";
import { desktopAuthRedirect, readAuthCallback, type AuthCallback } from "@cocode/shared/auth";
import { isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";

export type GoogleSignInStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "redirecting" }
  | { readonly kind: "waiting-for-browser" }
  | { readonly kind: "completing" }
  | { readonly kind: "failed"; readonly message: string };

export interface WebAuthReturn {
  readonly callback: AuthCallback;
  readonly returnTo: string;
}

interface GoogleSignInClient {
  readonly auth: Pick<
    SupabaseClient["auth"],
    "signInWithOAuth" | "exchangeCodeForSession" | "getSession"
  >;
}

const WEB_CALLBACK_PATH = "/auth/callback";
const RETURN_TO_KEY = "cocode:google-sign-in-return-to";
const SELECT_ACCOUNT = { prompt: "select_account" };

const START_FAILED = "Could not start Google sign-in. Try again.";
const BROWSER_FAILED = "Could not open your browser for Google sign-in. Try again.";
const EXCHANGE_FAILED = "Google sign-in did not finish. Try again.";
const OFFLINE = "Could not reach the sign-in service. Check your connection and try again.";

const idle: GoogleSignInStatus = { kind: "idle" };
const failed = (message: string): GoogleSignInStatus => ({ kind: "failed", message });

const isSameOriginPath = (path: string) => path.startsWith("/") && !path.startsWith("//");

export function readWebAuthReturn(
  href: string,
  storedReturnTo: string | null,
): WebAuthReturn | null {
  const callback = readAuthCallback(href, new URL(WEB_CALLBACK_PATH, href).href);
  if (callback === null) return null;
  const returnTo =
    storedReturnTo !== null && isSameOriginPath(storedReturnTo) ? storedReturnTo : "/";
  return { callback, returnTo };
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
    return failed(START_FAILED);
  }
}

async function startOnWeb(client: GoogleSignInClient): Promise<GoogleSignInStatus> {
  const { location } = window;
  window.sessionStorage.setItem(
    RETURN_TO_KEY,
    `${location.pathname}${location.search}${location.hash}`,
  );
  const { error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${location.origin}${WEB_CALLBACK_PATH}`, queryParams: SELECT_ACCOUNT },
  });
  return error === null ? { kind: "redirecting" } : failed(START_FAILED);
}

async function startInDesktopShell(
  client: GoogleSignInClient,
  bridge: Pick<DesktopBridge, "openExternal">,
): Promise<GoogleSignInStatus> {
  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: desktopAuthRedirect(window.location.protocol),
      skipBrowserRedirect: true,
      queryParams: SELECT_ACCOUNT,
    },
  });
  if (error !== null) return failed(START_FAILED);
  return (await bridge.openExternal(data.url))
    ? { kind: "waiting-for-browser" }
    : failed(BROWSER_FAILED);
}

const exchanges = new Map<string, Promise<GoogleSignInStatus>>();

export function completeAuthCallback(
  client: GoogleSignInClient,
  callback: AuthCallback,
): Promise<GoogleSignInStatus> {
  if (callback.kind === "error") {
    return Promise.resolve(failed(`Google sign-in failed: ${callback.message}. Try again.`));
  }
  const pending = exchanges.get(callback.code);
  if (pending !== undefined) return pending;
  const exchange = exchangeCode(client, callback.code);
  exchanges.set(callback.code, exchange);
  return exchange;
}

async function exchangeCode(client: GoogleSignInClient, code: string): Promise<GoogleSignInStatus> {
  try {
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (error === null) return idle;
    const { data } = await client.auth.getSession();
    if (data.session !== null) return idle;
    return failed(isAuthRetryableFetchError(error) ? OFFLINE : EXCHANGE_FAILED);
  } catch {
    return failed(EXCHANGE_FAILED);
  }
}
