import { readSupabasePublicConfig } from "@t3tools/shared/auth";
import { BRAND_HOST } from "@t3tools/shared/brand";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export interface CloudPublicConfig {
  readonly supabaseUrl: string | null;
  readonly supabasePublishableKey: string | null;
  readonly relayUrl: string | null;
  readonly relayTracing: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

export function trimNonEmpty(value: string | undefined): string | null {
  return value?.trim() || null;
}

function normalizeSecureUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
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
      (import.meta.env.VITE_T3CODE_RELAY_URL as string | undefined) ?? "",
    ),
    relayTracing: {
      tracesUrl: normalizeSecureUrl(
        (import.meta.env.VITE_RELAY_OTLP_TRACES_URL as string | undefined) ?? "",
      ),
      tracesDataset: trimNonEmpty(
        import.meta.env.VITE_RELAY_OTLP_TRACES_DATASET as string | undefined,
      ),
      tracesToken: trimNonEmpty(import.meta.env.VITE_RELAY_OTLP_TRACES_TOKEN as string | undefined),
    },
  };
}

export function resolveRelayTracingConfig() {
  if (
    typeof window !== "undefined" &&
    window.desktopBridge?.getRelayTelemetryEnabled?.() === false
  ) {
    return null;
  }
  const { relayTracing } = resolveCloudPublicConfig();
  return relayTracing.tracesUrl && relayTracing.tracesDataset && relayTracing.tracesToken
    ? {
        tracesUrl: relayTracing.tracesUrl,
        tracesDataset: relayTracing.tracesDataset,
        tracesToken: relayTracing.tracesToken,
      }
    : null;
}

function browserOriginAllowed(): boolean {
  if (typeof window === "undefined" || window.desktopBridge !== undefined) return true;
  const { hostname, protocol } = window.location;
  if (protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1")) return true;
  if (protocol !== "https:" || window.location.port !== "") return false;
  return hostname === BRAND_HOST || hostname.endsWith(`.${BRAND_HOST}`);
}

export function hasCloudPublicConfig(): boolean {
  const config = resolveCloudPublicConfig();
  if (!config.supabaseUrl || !config.supabasePublishableKey || !config.relayUrl) return false;
  return browserOriginAllowed();
}
