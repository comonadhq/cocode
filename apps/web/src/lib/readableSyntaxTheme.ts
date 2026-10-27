import { getResolvedOrResolveTheme, registerCustomTheme, type DiffsTheme } from "@pierre/diffs";

/** pierre-light with every syntax color darkened until it reads on every light code surface. */
export const READABLE_LIGHT_THEME_NAME = "cocode-light";

/** pierre-dark with every syntax color lightened until it reads on #0a0a0a. */
export const READABLE_DARK_THEME_NAME = "cocode-dark";

const DARK_CODE_SURFACE = "#0a0a0a";

const MIN_CONTRAST = 4.5;
// The darkest light code surface is a changed word on a deleted line (#f8d3d4, luminance
// 0.71), rounded down for margin.
const DARKEST_SURFACE_LUMINANCE = 0.69;

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrastOnLightCode(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map(channelLuminance) as [number, number, number];
  return (DARKEST_SURFACE_LUMINANCE + 0.05) / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

function parseHex(color: string): { rgb: [number, number, number]; alpha: string } | null {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (!match) return null;
  return {
    rgb: [0, 2, 4].map((start) => Number.parseInt(match[1]!.slice(start, start + 2), 16)) as [
      number,
      number,
      number,
    ],
    alpha: match[2] ?? "",
  };
}

function formatHex(rgb: readonly [number, number, number], alpha = ""): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}${alpha}`;
}

function contrastRatio(
  foreground: readonly [number, number, number],
  background: readonly [number, number, number],
): number {
  const luminanceOf = (rgb: readonly [number, number, number]) => {
    const [r, g, b] = rgb.map(channelLuminance) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const lighter = Math.max(luminanceOf(foreground), luminanceOf(background));
  const darker = Math.min(luminanceOf(foreground), luminanceOf(background));
  return (lighter + 0.05) / (darker + 0.05);
}

/** Darkens a #rrggbb(aa) color in steps that keep its hue until it reads on light code. */
export function readableOnLightCode(color: string, minContrast = MIN_CONTRAST): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (!match) return color;
  let rgb = [0, 2, 4].map((start) => Number.parseInt(match[1]!.slice(start, start + 2), 16)) as [
    number,
    number,
    number,
  ];
  if (contrastOnLightCode(rgb) >= minContrast) return color;
  while (contrastOnLightCode(rgb) < minContrast) {
    rgb = rgb.map((channel) => Math.floor(channel * 0.96)) as [number, number, number];
  }
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}${match[2] ?? ""}`;
}

type ZedTheme = NonNullable<DiffsTheme["zed"]>;

// Pairs that differ only in lightness would merge at one floor. The darker color of each pair
// goes further, keeping pierre-light's order: numbers stay darker than operators, punctuation
// darker than comments, and decorators darker than property names.
const FURTHER_COLORS = new Set(["#1ca1c7", "#636363", "#1a85d4"]);
const FURTHER_MIN_CONTRAST = 6;

/** Lightens a #rrggbb(aa) color toward white until it reads on #0a0a0a. */
export function readableOnDarkCode(color: string, minContrast = MIN_CONTRAST): string {
  const parsed = parseHex(color);
  if (!parsed) return color;
  const surface = parseHex(DARK_CODE_SURFACE);
  if (!surface) return color;
  if (contrastRatio(parsed.rgb, surface.rgb) >= minContrast) return color;
  let rgb = parsed.rgb;
  for (let step = 0; step < 48; step += 1) {
    rgb = rgb.map((channel) => Math.min(255, Math.ceil(channel + (255 - channel) * 0.08))) as [
      number,
      number,
      number,
    ];
    if (contrastRatio(rgb, surface.rgb) >= minContrast) return formatHex(rgb);
  }
  return "#ffffff";
}

/** The cocode-light color for a pierre-light syntax color. */
export function readableSyntaxColor(color: string): string {
  return readableOnLightCode(
    color,
    FURTHER_COLORS.has(color.toLowerCase()) ? FURTHER_MIN_CONTRAST : MIN_CONTRAST,
  );
}

function readableDarkStyle(style: string | { color?: string }): string | { color?: string } {
  if (typeof style === "string") return readableOnDarkCode(style);
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(style)) {
    if (/background/i.test(key)) continue;
    next[key] = key === "color" && typeof value === "string" ? readableOnDarkCode(value) : value;
  }
  return next;
}

function withReadableDarkSyntax(theme: ZedTheme): ZedTheme {
  const syntax = Object.fromEntries(
    Object.entries(theme.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      readableDarkStyle(style),
    ]),
  );
  return { ...theme, name: READABLE_DARK_THEME_NAME, style: { ...theme.style, syntax } };
}

function withReadableSyntax(theme: ZedTheme): ZedTheme {
  const syntax = Object.fromEntries(
    Object.entries(theme.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      typeof style === "string"
        ? readableSyntaxColor(style)
        : style.color
          ? { ...style, color: readableSyntaxColor(style.color) }
          : style,
    ]),
  );
  return { ...theme, name: READABLE_LIGHT_THEME_NAME, style: { ...theme.style, syntax } };
}

// Themes resolve on the main thread and reach the diff workers already resolved.
registerCustomTheme(
  READABLE_DARK_THEME_NAME,
  async () => {
    const base = await getResolvedOrResolveTheme("pierre-dark", "highlights");
    if (!base.zed) throw new Error("pierre-dark has no Highlights palette");
    return withReadableDarkSyntax(base.zed);
  },
  "zed",
);

registerCustomTheme(
  READABLE_LIGHT_THEME_NAME,
  async () => {
    const base = await getResolvedOrResolveTheme("pierre-light", "highlights");
    if (!base.zed) throw new Error("pierre-light has no Highlights palette");
    return withReadableSyntax(base.zed);
  },
  "zed",
);
