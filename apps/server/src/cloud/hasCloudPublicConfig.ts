import { DEFAULT_SUPABASE_URL } from "@cocode/shared/auth";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";

declare const __COCODE_BUILD_RELAY_URL__: string | undefined;
declare const __COCODE_BUILD_SUPABASE_URL__: string | undefined;
declare const __COCODE_BUILD_SUPABASE_PUBLISHABLE_KEY__: string | undefined;

export function readBuildTimeValue(value: string | undefined): string {
  return typeof value === "undefined" ? "" : value.trim();
}

export const buildTimeRelayUrl =
  typeof __COCODE_BUILD_RELAY_URL__ === "undefined"
    ? ""
    : (normalizeSecureRelayUrl(__COCODE_BUILD_RELAY_URL__) ?? "");

export const buildTimeSupabaseUrl = readBuildTimeValue(
  typeof __COCODE_BUILD_SUPABASE_URL__ === "undefined" ? undefined : __COCODE_BUILD_SUPABASE_URL__,
);

export const buildTimeSupabasePublishableKey = readBuildTimeValue(
  typeof __COCODE_BUILD_SUPABASE_PUBLISHABLE_KEY__ === "undefined"
    ? undefined
    : __COCODE_BUILD_SUPABASE_PUBLISHABLE_KEY__,
);

export const hasCloudPublicConfig = Boolean(
  (normalizeSecureRelayUrl(process.env.COCODE_RELAY_URL ?? "") ?? buildTimeRelayUrl) &&
  (process.env.COCODE_SUPABASE_URL?.trim() || buildTimeSupabaseUrl || DEFAULT_SUPABASE_URL) &&
  (process.env.COCODE_SUPABASE_PUBLISHABLE_KEY?.trim() || buildTimeSupabasePublishableKey),
);
