import type { CloudAvailability } from "@cocode/client-runtime/relay";
import { readSupabasePublicConfig } from "@cocode/shared/auth";
import { BRAND_HOST } from "@cocode/shared/brand";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";

export interface CloudPublicConfig {
  readonly supabaseUrl: string | null;
  readonly supabasePublishableKey: string | null;
  readonly relayUrl: string | null;
}

export function resolveCloudPublicConfig(): CloudPublicConfig {
  const supabase = readSupabasePublicConfig({
    COCODE_SUPABASE_URL: import.meta.env.VITE_COCODE_SUPABASE_URL,
    VITE_COCODE_SUPABASE_URL: import.meta.env.VITE_COCODE_SUPABASE_URL,
    COCODE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_COCODE_SUPABASE_PUBLISHABLE_KEY,
    VITE_COCODE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_COCODE_SUPABASE_PUBLISHABLE_KEY,
  });
  return {
    supabaseUrl: supabase?.url ?? null,
    supabasePublishableKey: supabase?.publishableKey ?? null,
    relayUrl: normalizeSecureRelayUrl(
      (import.meta.env.VITE_COCODE_RELAY_URL as string | undefined) ?? "",
    ),
  };
}

function browserOriginAllowed(): boolean {
  if (typeof window === "undefined" || window.desktopBridge !== undefined) return true;
  const { hostname, protocol } = window.location;
  if (protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1")) return true;
  if (protocol !== "https:" || window.location.port !== "") return false;
  return hostname === BRAND_HOST || hostname.endsWith(`.${BRAND_HOST}`);
}

export function cloudAvailability(): CloudAvailability {
  const { supabaseUrl, supabasePublishableKey, relayUrl } = resolveCloudPublicConfig();
  if (!supabaseUrl || !supabasePublishableKey || !relayUrl) return "not-configured";
  return browserOriginAllowed() ? "available" : "origin-not-supported";
}

export function hasCloudPublicConfig(): boolean {
  return cloudAvailability() === "available";
}
