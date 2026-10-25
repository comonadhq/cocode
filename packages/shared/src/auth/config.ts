/** Public Supabase project for this fork. The publishable key and database password stay out of git. */
const SUPABASE_PROJECT_REF = "rlzaoxidibcvuoizoimh";

export const DEFAULT_SUPABASE_URL = `https://${SUPABASE_PROJECT_REF}.supabase.co`;

export const SUPABASE_AUTH_AUDIENCE = "authenticated";

const SUPABASE_AUTH_PATH = "/auth/v1";

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const COCODE_CLI_OAUTH_CLIENT_ID = "cocode-cli";

export interface SupabasePublicConfig {
  readonly url: string;
  readonly publishableKey: string;
}

export function supabaseIssuerFromUrl(supabaseUrl: string): string {
  return `${new URL(supabaseUrl).origin}${SUPABASE_AUTH_PATH}`;
}

function supabaseJwksUrlFromIssuer(issuer: string): string {
  return `${issuer.replace(/\/+$/u, "")}/.well-known/jwks.json`;
}

export function supabaseJwksUrlFromUrl(supabaseUrl: string): string {
  return supabaseJwksUrlFromIssuer(supabaseIssuerFromUrl(supabaseUrl));
}

export function supabaseTokenEndpoint(supabaseUrl: string): string {
  return `${supabaseIssuerFromUrl(supabaseUrl)}/token?grant_type=refresh_token`;
}

export function issuerFromJwksUrl(jwksUrl: string): string {
  return jwksUrl.replace(/\/\.well-known\/jwks\.json\/?$/u, "");
}

export function parseAllowedUserIds(value: string | undefined | null): ReadonlySet<string> {
  if (!value) return new Set();
  const ids = value
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => USER_ID_PATTERN.test(entry));
  return new Set(ids);
}

function firstNonEmpty(...values: readonly (string | undefined)[]): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

export function readSupabasePublicConfig(
  env: Readonly<Record<string, string | undefined>>,
): SupabasePublicConfig | null {
  const url = firstNonEmpty(
    env.COCODE_SUPABASE_URL,
    env.VITE_COCODE_SUPABASE_URL,
    env.EXPO_PUBLIC_COCODE_SUPABASE_URL,
  );
  const publishableKey = firstNonEmpty(
    env.COCODE_SUPABASE_PUBLISHABLE_KEY,
    env.VITE_COCODE_SUPABASE_PUBLISHABLE_KEY,
    env.EXPO_PUBLIC_COCODE_SUPABASE_PUBLISHABLE_KEY,
  );
  if (!url || !publishableKey) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return { url: parsed.origin, publishableKey };
  } catch {
    return null;
  }
}
