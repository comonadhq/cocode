/**
 * User-facing identity for this Comonad fork.
 */

export const BRAND_NAME = "CoCode";
export const BRAND_ORGANIZATION = "Comonad";

/** Expo organization that owns the EAS project. `EXPO_TOKEN` is that org's robot. */
export const BRAND_EXPO_OWNER = "comonad";

/** Apple Developer team Comonad Limited. */
export const BRAND_APPLE_TEAM_NAME = "Comonad Limited";
export const BRAND_APPLE_TEAM_ID = "2NXKTJVY86";

export const BRAND_HOST = "code.comonad.co.uk";
export const BRAND_HOSTED_APP_URL = `https://${BRAND_HOST}`;
/** Public release feed. The repository is private, so the hosted app proxies release assets (see apps/web/api/releases.ts). */
export const BRAND_RELEASES_URL = `${BRAND_HOSTED_APP_URL}/releases`;
export const BRAND_LATEST_ORIGIN = `https://latest.${BRAND_HOST}`;
export const BRAND_NIGHTLY_ORIGIN = `https://nightly.${BRAND_HOST}`;
// Desktop builds are published as GitHub releases.
export const BRAND_DOWNLOAD_URL = "https://github.com/vahaah/cocode/releases/latest";
export const BRAND_PRIVACY_POLICY_URL = "https://comonad.co.uk/privacy";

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

/** Bundled Geist. `code` skips `ui-monospace`; some engines map it to a proportional face. */
export const BRAND_FONTS = {
  sans: '"Geist", ui-sans-serif, system-ui, sans-serif',
  mono: '"Geist Mono", ui-monospace, monospace',
  code: '"Geist Mono", monospace',
} as const;

/** Bundled mobile faces. Family names must match the files Expo loads. */
export const BRAND_MOBILE_FONTS = {
  regular: {
    family: "Geist-Regular",
    asset: "node_modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf",
  },
  medium: {
    family: "Geist-Medium",
    asset: "node_modules/geist/dist/fonts/geist-sans/Geist-Medium.ttf",
  },
  bold: {
    family: "Geist-Bold",
    asset: "node_modules/geist/dist/fonts/geist-sans/Geist-Bold.ttf",
  },
  mono: {
    family: "GeistMono-Regular",
    asset: "node_modules/geist/dist/fonts/geist-mono/GeistMono-Regular.ttf",
  },
} as const;

/**
 * Dark-only Comonad palette. Primary actions are white. Blue is the focus ring only.
 * `destructive` is hsl(0 84% 68%); `destructiveHex` is the same colour for native.
 */
export const BRAND_PALETTE = {
  background: "#000000",
  surface: "#0A0A0A",
  foreground: "#FFFFFF",
  body: "#D4D4D4",
  muted: "#A3A3A3",
  card: "#171717",
  border: "#262626",
  input: "#737373",
  primary: "#FFFFFF",
  primaryForeground: "#000000",
  primaryHover: "#E6E6E6",
  ring: "#60A5FA",
  destructive: "hsl(0 84% 68%)",
  destructiveHex: "#F16969",
  radius: "0.5rem",
} as const;

/** `light`/`dark` are the focus ring. `theme*` colours the default built-in theme's actions. */
export const BRAND_ACCENT = {
  light: BRAND_PALETTE.ring,
  dark: BRAND_PALETTE.ring,
  themeLight: BRAND_PALETTE.primary,
  themeLightHover: BRAND_PALETTE.primaryHover,
  themeDark: BRAND_PALETTE.primary,
  themeDarkHover: BRAND_PALETTE.primaryHover,
  themeDarkUpdateForeground: BRAND_PALETTE.foreground,
} as const;

/** White mark on black for every channel. */
export const BRAND_MARK_COLORS = {
  production: { background: BRAND_PALETTE.background, foreground: BRAND_PALETTE.foreground },
  nightly: { background: BRAND_PALETTE.background, foreground: BRAND_PALETTE.foreground },
  development: { background: BRAND_PALETTE.background, foreground: BRAND_PALETTE.foreground },
} as const;

/** Source marks. Raster sizes are written to the paths in scripts/lib/brand-assets.ts. */
export const BRAND_LOGOS = {
  wordmark: "assets/brand/comonad-lockup.svg",
  mark: "assets/brand/comonad-mark.svg",
  mark16: "assets/brand/comonad-mark-16.svg",
} as const;

export function renderBrandThemeCss(): string {
  const palette = BRAND_PALETTE;
  return `/* Generated from packages/shared/src/brand.ts by scripts/generate-cocode-brand-assets.mjs. */
:root {
  --brand-font-sans: ${BRAND_FONTS.sans};
  --brand-font-mono: ${BRAND_FONTS.mono};
  --brand-accent: ${BRAND_ACCENT.light};
  --brand-accent-dark: ${BRAND_ACCENT.dark};
  --brand-background: ${palette.background};
  --brand-surface: ${palette.surface};
  --brand-foreground: ${palette.foreground};
  --brand-body: ${palette.body};
  --brand-muted: ${palette.muted};
  --brand-card: ${palette.card};
  --brand-border: ${palette.border};
  --brand-input: ${palette.input};
  --brand-primary: ${palette.primary};
  --brand-primary-foreground: ${palette.primaryForeground};
  --brand-primary-hover: ${palette.primaryHover};
  --brand-ring: ${palette.ring};
  --brand-destructive: ${palette.destructive};
  --brand-radius: ${palette.radius};
  color-scheme: dark;
}
`;
}
