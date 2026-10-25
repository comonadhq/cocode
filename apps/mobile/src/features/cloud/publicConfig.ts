import Constants from "expo-constants";
import { readSupabasePublicConfig } from "@t3tools/shared/auth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export interface CloudPublicConfig {
  readonly supabase: {
    readonly url: string | null;
    readonly publishableKey: string | null;
  };
  readonly relay: {
    readonly url: string | null;
  };
  readonly observability: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

type UntrustedSection<T> = {
  readonly [Key in keyof T]?: unknown;
};

type ExpoExtra =
  | {
      readonly [Section in keyof CloudPublicConfig]?: UntrustedSection<CloudPublicConfig[Section]>;
    }
  | undefined;

function trimNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeSecureUrl(value: unknown): string | null {
  const raw = trimNonEmpty(value);
  if (raw === null) {
    return null;
  }
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function resolveCloudPublicConfig(extra: ExpoExtra = Constants.expoConfig?.extra) {
  const supabase = readSupabasePublicConfig({
    COCODE_SUPABASE_URL: trimNonEmpty(extra?.supabase?.url) ?? process.env.COCODE_SUPABASE_URL,
    EXPO_PUBLIC_COCODE_SUPABASE_URL: process.env.EXPO_PUBLIC_COCODE_SUPABASE_URL,
    COCODE_SUPABASE_PUBLISHABLE_KEY:
      trimNonEmpty(extra?.supabase?.publishableKey) ?? process.env.COCODE_SUPABASE_PUBLISHABLE_KEY,
    EXPO_PUBLIC_COCODE_SUPABASE_PUBLISHABLE_KEY:
      process.env.EXPO_PUBLIC_COCODE_SUPABASE_PUBLISHABLE_KEY,
  });
  return {
    supabase: {
      url: supabase?.url ?? null,
      publishableKey: supabase?.publishableKey ?? null,
    },
    relay: {
      url: normalizeSecureRelayUrl(trimNonEmpty(extra?.relay?.url) ?? ""),
    },
    observability: {
      tracesUrl: normalizeSecureUrl(extra?.observability?.tracesUrl),
      tracesDataset: trimNonEmpty(extra?.observability?.tracesDataset),
      tracesToken: trimNonEmpty(extra?.observability?.tracesToken),
    },
  } satisfies CloudPublicConfig;
}

export function hasCloudPublicConfig(): boolean {
  const config = resolveCloudPublicConfig();
  return Boolean(config.supabase.url && config.supabase.publishableKey && config.relay.url);
}

type Configured<T> = {
  readonly [Key in keyof T]: NonNullable<T[Key]>;
};

type TracingPublicConfig = Omit<CloudPublicConfig, "observability"> & {
  readonly observability: Configured<CloudPublicConfig["observability"]>;
};

export function hasTracingPublicConfig(
  config: CloudPublicConfig = resolveCloudPublicConfig(),
): config is TracingPublicConfig {
  return Boolean(
    config.observability.tracesUrl &&
    config.observability.tracesDataset &&
    config.observability.tracesToken,
  );
}
