import { DEFAULT_SUPABASE_URL } from "@cocode/shared/auth";
import * as NetAddress from "effect/net/NetAddress";
import * as Result from "effect/Result";
import type * as Electron from "electron";

declare const __COCODE_BUILD_RELAY_URL__: string | undefined;
declare const __COCODE_BUILD_SUPABASE_URL__: string | undefined;

// `*://` matches only http and https, so WebSocket schemes are listed separately.
const REMOTE_REQUEST_URL_PATTERNS = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];

export interface MainWindowRequestHeaderPolicy {
  readonly desktopOrigin: string;
  readonly mainWebContentsId: number;
  readonly preservedOrigins?: ReadonlyArray<string> | undefined;
  readonly devServerOrigin?: string | undefined;
  readonly isDevelopment: boolean;
}

export interface MainWindowRequestHeaderDetails {
  readonly url: string;
  readonly webContentsId?: number | undefined;
  readonly frame?: { readonly parent: unknown } | null | undefined;
  readonly requestHeaders: Record<string, string>;
}

function normalizeHostname(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "");
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    Result.match(NetAddress.ipFromString(hostname), {
      onSuccess: NetAddress.isLoopback,
      onFailure: () => false,
    })
  );
}

function normalizeOriginKey(url: URL): string {
  const protocol =
    url.protocol === "ws:" ? "http:" : url.protocol === "wss:" ? "https:" : url.protocol;
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  return `${protocol}//${hostname}${url.port ? `:${url.port}` : ""}`;
}

function normalizePreservedOrigin(raw: string): string | null {
  const parsed = URL.parse(raw.trim());
  if (parsed === null || parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return null;
  }
  return normalizeOriginKey(parsed);
}

/** Resolves exact HTTPS cloud origins (Supabase auth + Connect relay) whose CORS preflights require `Origin`. */
export function resolvePreservedCloudOrigins(
  input: {
    readonly supabaseUrl?: string | undefined;
    readonly relayUrl?: string | undefined;
  } = {},
): readonly string[] {
  const buildSupabaseUrl =
    typeof __COCODE_BUILD_SUPABASE_URL__ === "string" ? __COCODE_BUILD_SUPABASE_URL__ : undefined;
  const buildRelayUrl =
    typeof __COCODE_BUILD_RELAY_URL__ === "string" ? __COCODE_BUILD_RELAY_URL__ : undefined;
  const origins = new Set<string>();
  for (const candidate of [
    input.supabaseUrl?.trim() || buildSupabaseUrl?.trim() || DEFAULT_SUPABASE_URL,
    input.relayUrl?.trim() || buildRelayUrl?.trim(),
  ]) {
    if (!candidate) continue;
    const normalized = normalizePreservedOrigin(candidate);
    if (normalized !== null) origins.add(normalized);
  }
  return [...origins];
}

function isSubframe(details: MainWindowRequestHeaderDetails): boolean {
  try {
    return details.frame != null && details.frame.parent !== null;
  } catch {
    return true;
  }
}

function hasExactDesktopOriginHeader(
  requestHeaders: Record<string, string>,
  desktopOrigin: string,
): boolean {
  let matched = false;
  for (const [name, value] of Object.entries(requestHeaders)) {
    if (name.toLowerCase() !== "origin") continue;
    if (value !== desktopOrigin) return false;
    matched = true;
  }
  return matched;
}

function shouldPreserveOriginHeader(policy: MainWindowRequestHeaderPolicy, url: URL): boolean {
  const originKey = normalizeOriginKey(url);
  if (
    policy.preservedOrigins?.some((origin) => {
      const normalized = normalizePreservedOrigin(origin);
      return normalized !== null && normalized === originKey;
    })
  ) {
    return true;
  }
  if (!policy.isDevelopment) return false;
  if (policy.devServerOrigin !== undefined && originKey === policy.devServerOrigin) {
    return true;
  }
  return isLoopbackHostname(normalizeHostname(url.hostname));
}

/**
 * Strips Electron's synthetic `Origin` (`cocode://app`) and `Sec-Fetch-*` headers on outbound
 * main-window requests so origin-checking reverse proxies treat Desktop like native CoCode clients.
 * Requests to configured preserved cloud origins keep both.
 */
export function rewriteMainWindowRequestHeaders(
  policy: MainWindowRequestHeaderPolicy,
  details: MainWindowRequestHeaderDetails,
): Record<string, string> | undefined {
  if (details.webContentsId !== policy.mainWebContentsId) return undefined;
  if (isSubframe(details)) return undefined;

  const parsedUrl = URL.parse(details.url);
  if (parsedUrl === null) return undefined;

  if (!hasExactDesktopOriginHeader(details.requestHeaders, policy.desktopOrigin)) {
    return undefined;
  }
  if (shouldPreserveOriginHeader(policy, parsedUrl)) {
    return undefined;
  }

  const nextHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(details.requestHeaders)) {
    const lowerName = name.toLowerCase();
    if (lowerName === "origin" || lowerName.startsWith("sec-fetch-")) continue;
    nextHeaders[name] = value;
  }
  return nextHeaders;
}

export function installMainWindowRemoteRequestHeaderPolicy(
  session: Pick<Electron.Session, "webRequest">,
  policy: MainWindowRequestHeaderPolicy,
): () => void {
  session.webRequest.onBeforeSendHeaders(
    { urls: REMOTE_REQUEST_URL_PATTERNS },
    (details, callback) => {
      const requestHeaders = rewriteMainWindowRequestHeaders(policy, details);
      callback(requestHeaders === undefined ? {} : { requestHeaders });
    },
  );
  return () => {
    session.webRequest.onBeforeSendHeaders(null);
  };
}
