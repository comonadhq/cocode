import Constants from "expo-constants";
import { readSupabasePublicConfig } from "@cocode/shared/auth";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";

export interface CloudPublicConfig {
  readonly supabase: {
    readonly url: string | null;
    readonly publishableKey: string | null;
  };
  readonly relay: {
    readonly url: string | null;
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
  } satisfies CloudPublicConfig;
}

export function hasCloudPublicConfig(): boolean {
  const config = resolveCloudPublicConfig();
  return Boolean(config.supabase.url && config.supabase.publishableKey && config.relay.url);
}
