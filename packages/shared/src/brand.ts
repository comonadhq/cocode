/**
 * User-facing identity for this Comonad fork.
 * Package scopes, env vars, and RPC contracts stay upstream so merges stay possible.
 * The next branding pass swaps these values and regenerates assets.
 */

export const BRAND_NAME = "CoCode";
export const BRAND_ORGANIZATION = "Comonad";

export const BRAND_HOST = "code.comonad.co.uk";
export const BRAND_HOSTED_APP_URL = `https://${BRAND_HOST}`;
export const BRAND_LATEST_ORIGIN = `https://latest.${BRAND_HOST}`;
export const BRAND_NIGHTLY_ORIGIN = `https://nightly.${BRAND_HOST}`;
export const BRAND_DOWNLOAD_URL = `${BRAND_HOSTED_APP_URL}/download`;
export const BRAND_PRIVACY_POLICY_URL = `${BRAND_HOSTED_APP_URL}/privacy-policy`;

/** Reverse-DNS id shared by the desktop, iOS, and Android apps. */
export const BRAND_BUNDLE_ID = "uk.co.comonad.cocode";
export const BRAND_BUNDLE_ID_DEV = `${BRAND_BUNDLE_ID}.dev`;
export const BRAND_BUNDLE_ID_PREVIEW = `${BRAND_BUNDLE_ID}.preview`;

/** electron-builder appId. Same id as BRAND_BUNDLE_ID; kept as its own export. */
export const BRAND_DESKTOP_APP_ID = "uk.co.comonad.cocode";

export const BRAND_PROTOCOL = "cocode";
export const BRAND_PROTOCOL_DEV = "cocode-dev";
export const BRAND_PROTOCOL_PREVIEW = "cocode-preview";
export const BRAND_DESKTOP_SCHEMES = [BRAND_PROTOCOL, BRAND_PROTOCOL_DEV] as const;

export const BRAND_LINUX_EXECUTABLE = "cocode";
export const BRAND_LINUX_WM_CLASS = "cocode";
export const BRAND_LINUX_WM_CLASS_DEV = "cocode-dev";
export const BRAND_LINUX_DESKTOP_ENTRY = `${BRAND_BUNDLE_ID}.desktop`;
export const BRAND_LINUX_DESKTOP_ENTRY_DEV = `${BRAND_BUNDLE_ID}.Development.desktop`;

export const BRAND_BOOT_SERVICE_NAME = "cocode";
export const BRAND_LAUNCHD_LABEL = `${BRAND_BUNDLE_ID}.service`;

/** Web font stacks. `code` omits `ui-monospace`; some engines map it to a proportional face. */
export const BRAND_FONTS = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  mono: 'ui-monospace, "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
  code: '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
} as const;

/** Bundled mobile faces. Family names must match the files Expo loads. */
export const BRAND_MOBILE_FONTS = {
  regular: {
    family: "DMSans-Regular",
    asset: "@expo-google-fonts/dm-sans/400Regular/DMSans_400Regular.ttf",
  },
  medium: {
    family: "DMSans-Medium",
    asset: "@expo-google-fonts/dm-sans/500Medium/DMSans_500Medium.ttf",
  },
  bold: {
    family: "DMSans-Bold",
    asset: "@expo-google-fonts/dm-sans/700Bold/DMSans_700Bold.ttf",
  },
} as const;

/** `light`/`dark` are CSS `--primary`. `theme*` is the default built-in theme only. */
export const BRAND_ACCENT = {
  light: "oklch(0.488 0.217 264)",
  dark: "oklch(0.571 0.21 264)",
  themeLight: "#1b4ed8",
  themeLightHover: "#3160db",
  themeDark: "#346bf1",
  themeDarkHover: "#3061d9",
  themeDarkUpdateForeground: "#51a2ff",
} as const;

/** Placeholder mark colours until the Comonad palette replaces them. */
export const BRAND_MARK_COLORS = {
  production: { background: "#0B1020", foreground: "#7CFFC4" },
  nightly: { background: "#2A1458", foreground: "#E9D5FF" },
  development: { background: "#123A73", foreground: "#BFDBFE" },
} as const;

/** Source marks. Raster sizes are written to the paths in scripts/lib/brand-assets.ts. */
export const BRAND_LOGOS = {
  wordmark: "assets/brand/cocode-wordmark.svg",
  mark: "assets/brand/cocode-mark.svg",
} as const;

export function renderBrandThemeCss(): string {
  return `/* Generated from packages/shared/src/brand.ts by scripts/generate-cocode-brand-assets.mjs. */
:root {
  --brand-font-sans: ${BRAND_FONTS.sans};
  --brand-font-mono:
    ${BRAND_FONTS.mono};
  --brand-accent: ${BRAND_ACCENT.light};
  --brand-accent-dark: ${BRAND_ACCENT.dark};
}
`;
}

/** Still T3's Clerk until auth moves to Supabase. Override with COCODE_CLERK_FRONTEND_API_HOST. */
const BRAND_CLERK_FRONTEND_API_HOST_DEFAULT = "clerk.t3.codes";

export function brandClerkFrontendApiHost(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const override = env.COCODE_CLERK_FRONTEND_API_HOST?.trim();
  return override && override.length > 0 ? override : BRAND_CLERK_FRONTEND_API_HOST_DEFAULT;
}
