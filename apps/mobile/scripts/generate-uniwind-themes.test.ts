import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_MOBILE_THEME_ID,
  createMobileThemeVariables,
  getMobileThemeColors,
  type MobileThemeAppearance,
} from "../src/lib/mobileTheme";
import { customThemeNames, renderUniwindThemesCSS } from "./generate-uniwind-themes.mts";

function expectedClerkColors(appearance: MobileThemeAppearance) {
  const variables = createMobileThemeVariables(
    getMobileThemeColors(DEFAULT_MOBILE_THEME_ID, appearance),
    appearance,
  );
  return {
    "--color-clerk-page": variables["--color-sheet-solid"].toLowerCase(),
    "--color-clerk-foreground": variables["--color-foreground"].toLowerCase(),
    "--color-clerk-foreground-muted": variables["--color-foreground-muted"].toLowerCase(),
    "--color-clerk-border": variables["--color-border"].toLowerCase(),
    "--color-clerk-danger": variables["--color-danger-foreground"].toLowerCase(),
  };
}

describe("generate mobile Uniwind themes", () => {
  it("gives every theme the same variables and a fixed Clerk palette for its appearance", () => {
    const css =
      NodeFS.readFileSync(NodePath.resolve(import.meta.dirname, "../global.css"), "utf8") +
      renderUniwindThemesCSS();
    const themes = new Map<string, Map<string, string>>(
      ["light", "dark", ...customThemeNames].map((name) => [name, new Map()]),
    );
    for (const [, name, body] of css.matchAll(/@variant ([\w-]+) \{([^}]+)\}/gu)) {
      const variables = themes.get(name!);
      for (const [, variable, value] of body!.matchAll(/(--[\w-]+):\s*([^;]+);/gu)) {
        variables?.set(variable!, value!.trim().toLowerCase());
      }
    }

    const lightVariables = themes.get("light")!;
    for (const [name, variables] of themes) {
      expect([...variables.keys()].sort(), name).toEqual([...lightVariables.keys()].sort());
      const isDark = name === "dark" || name.endsWith("-dark");
      expect(
        Object.fromEntries(
          [...variables].filter(([variable]) => variable.startsWith("--color-clerk-")),
        ),
        name,
      ).toEqual(expectedClerkColors(isDark ? "dark" : "light"));
    }
  });
});
