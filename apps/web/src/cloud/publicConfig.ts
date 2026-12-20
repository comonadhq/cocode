import { readSupabasePublicConfig } from "@cocode/shared/auth";
import { BRAND_HOST } from "@cocode/shared/brand";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";

import { isHostedStaticApp } from "../hostedPairing";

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
      (import.meta.env.VITE_COCODE_RELAY_URL as string | undefined) ?? "",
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

let desktopRelayTelemetry: boolean | null = null;
let serverRelayTelemetry: boolean | null = null;

export function setServerRelayTelemetry(allowed: boolean | null): void {
  serverRelayTelemetry = allowed;
}

function readDesktopRelayTelemetry(bridge: object): boolean | null {
  if (!("getRelayTelemetryEnabled" in bridge)) return null;
  const getter = bridge.getRelayTelemetryEnabled;
  if (typeof getter !== "function") return null;
  const value: unknown = getter();
  return typeof value === "boolean" ? value : null;
}

export function relayTelemetryEnabled(): boolean | null {
  if (typeof window === "undefined") return true;
  if (window.desktopBridge) {
    desktopRelayTelemetry ??= readDesktopRelayTelemetry(window.desktopBridge);
    return desktopRelayTelemetry;
  }
  return serverRelayTelemetry ?? (isHostedStaticApp() ? true : null);
}

export function resolveRelayTracingConfig() {
  // The relay exporter is created during module initialization, so this must be synchronous.
  if (relayTelemetryEnabled() === false) {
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

export function hasCloudPublicConfig(config = resolveCloudPublicConfig()): boolean {
  if (!config.supabaseUrl || !config.supabasePublishableKey || !config.relayUrl) return false;
  return browserOriginAllowed();
}
