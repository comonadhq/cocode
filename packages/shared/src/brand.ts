/**
 * User-facing identity for this Comonad fork.
 */

export const BRAND_NAME = "CoCode";
export const BRAND_ORGANIZATION = "Comonad";
export const BRAND_NPM_PACKAGE = "@comonad/cocode";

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

export const BRAND_FONTS = {
  sans: '"Geist", ui-sans-serif, system-ui, sans-serif',
  mono: '"Geist Mono", ui-monospace, monospace',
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

export const BRAND_PALETTE = {
  background: "#000000",
  foreground: "#FFFFFF",
  ring: "#60A5FA",
} as const;

export const BRAND_ACCENT = {
  light: "#3B82F6",
  dark: BRAND_PALETTE.ring,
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
  return `/* Generated from packages/shared/src/brand.ts by scripts/generate-cocode-brand-assets.mjs. */
:root {
  --brand-accent: ${BRAND_ACCENT.light};
}
.dark {
  --brand-accent: ${BRAND_ACCENT.dark};
}
`;
}
