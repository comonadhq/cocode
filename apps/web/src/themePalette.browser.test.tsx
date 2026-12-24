import { parseThemeColor, themeContrastRatio, themeOklchToRgb } from "@cocode/shared/themeColors";
import { BUILT_IN_THEMES } from "@cocode/shared/themePalettes";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../test/render";
import { applyThemePalette, getThemeModes } from "./themePalette";

function opaqueRgb(color: string) {
  const parsed = parseThemeColor(color);
  if (parsed?.alpha !== 1) throw new Error(`Expected an opaque color, received ${color}`);
  return themeOklchToRgb(parsed.color);
}

it.each([
  { id: "standard", mode: "light" } as const,
  { id: "standard", mode: "dark" } as const,
  ...BUILT_IN_THEMES.flatMap((theme) =>
    getThemeModes(theme).map((mode) => ({ id: theme.id, mode })),
  ),
])("draws text-destructive at 4.5:1 or more on the $id $mode card", async ({ id, mode }) => {
  using _theme = {
    [Symbol.dispose]: () => {
      applyThemePalette("light");
      document.documentElement.classList.remove("dark");
    },
  };
  document.documentElement.classList.toggle("dark", mode === "dark");
  applyThemePalette(id, mode);
  await using screen = await render(
    <p className="bg-card text-destructive">Could not reach this environment.</p>,
  );
  const { backgroundColor, color } = getComputedStyle(screen.getByRole("paragraph").element());
  expect(themeContrastRatio(opaqueRgb(color), opaqueRgb(backgroundColor))).toBeGreaterThanOrEqual(
    4.5,
  );
});
