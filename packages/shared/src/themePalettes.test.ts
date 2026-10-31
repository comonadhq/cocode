import { describe, expect, it } from "vite-plus/test";

import { COCODE_DARK_THEME_COLORS, COCODE_LIGHT_THEME_COLORS } from "./themePalettes.ts";

function channel(hex: string, start: number): number {
  const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function contrast(a: string, b: string): number {
  const [first, second] = [luminance(a), luminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

describe("CoCode standard palettes", () => {
  it.each([
    ["light", COCODE_LIGHT_THEME_COLORS],
    ["dark", COCODE_DARK_THEME_COLORS],
  ])("draw the %s focus ring at 3:1 or more on the canvas", (_name, colors) => {
    expect(contrast(colors.focus, colors.canvas)).toBeGreaterThanOrEqual(3);
  });
});
