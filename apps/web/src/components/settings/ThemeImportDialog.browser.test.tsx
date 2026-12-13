import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getCustomThemes,
  installCustomTheme,
  invalidateCustomThemes,
  parseThemeFile,
  themeColorToHex,
  THEME_FILE_VERSION,
} from "../../themePalette";
import { ThemeImportDialog } from "./ThemeImportDialog";

const searchOpenVsxThemes = vi.hoisted(() => vi.fn());

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));
vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("../../openVsxThemes", () => ({
  searchOpenVsxThemes,
  importOpenVsxThemeExtension: vi.fn(),
}));

const theme = (name: string, accent = "#3b82f6") => ({
  version: THEME_FILE_VERSION,
  name,
  appearance: "dark",
  colors: { accent },
});

const themeFile = (name: string, accent?: string) =>
  new File([JSON.stringify(theme(name, accent))], `${name}.json`, {
    type: "application/json",
  });

it.each(["Update existing", "Keep both"])(
  "keeps batch failures visible after %s",
  async (choice) => {
    using _themes = {
      [Symbol.dispose]() {
        window.localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        invalidateCustomThemes();
      },
    };
    installCustomTheme(parseThemeFile(theme("Dusk")));
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={onOpenChange}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, [
      themeFile("Dawn"),
      themeFile("Dusk", "#f97316"),
      new File(["{"], "broken.json", { type: "application/json" }),
    ]);

    await expect.element(page.getByText("Already installed")).toBeVisible();
    await expect.element(page.getByText(/^broken\.json:/)).toBeVisible();
    expect(getCustomThemes().map((theme) => theme.label)).toContain("Dawn");
    await page.getByRole("button", { name: choice }).click();
    invalidateCustomThemes();
    const label = choice === "Update existing" ? "Dusk" : "Dusk (1)";
    expect(getCustomThemes().find((theme) => theme.label === label)).toMatchObject({
      colors: parseThemeFile(theme("Dusk", "#f97316")).colors,
    });
    await expect.element(page.getByText(/^broken\.json:/)).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  },
);

function isolateThemes() {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
}

it.each([
  [
    "a different theme label",
    theme("Dusk"),
    theme("Dusk", "#f97316"),
    `${"a".repeat(47)}🌙.json`,
    "a".repeat(47),
  ],
  [
    "the same label after truncating",
    { ...theme("a".repeat(47)), id: "custom-id" },
    { ...theme("a".repeat(47), "#f97316"), id: "custom-id" },
    `${"a".repeat(47)}🌙.json`,
    `${"a".repeat(44)} (1)`,
  ],
  [
    "the same label after truncating at a space",
    { ...theme("a".repeat(46)), id: "custom-id" },
    { ...theme("a".repeat(46), "#f97316"), id: "custom-id" },
    `${"a".repeat(46)} 🌙.json`,
    `${"a".repeat(44)} (1)`,
  ],
  [
    "a flag emoji crossing the limit",
    theme("Dusk"),
    theme("Dusk", "#f97316"),
    `${"b".repeat(46)}🇺🇸.json`,
    "b".repeat(46),
  ],
  [
    "an oversized first grapheme cluster",
    theme("Dusk"),
    theme("Dusk", "#f97316"),
    `e${"\u0301".repeat(50)}.json`,
    "Dusk (1)",
  ],
])(
  "does not split a grapheme cluster when naming a kept copy after its file (%s)",
  async (_caseName, installed, imported, fileName, expectedLabel) => {
    using _themes = isolateThemes();
    const original = installCustomTheme(parseThemeFile(installed));
    const json = JSON.stringify(imported);
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={() => {}}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File([json], fileName, { type: "application/json" }));
    await expect.element(page.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(json);
    await page.getByRole("button", { name: "Add theme", exact: true }).click();
    await expect.element(page.getByText("Already installed")).toBeVisible();
    await page.getByRole("button", { name: "Keep both" }).click();

    expect(getCustomThemes().find(({ id }) => id !== original.id)?.label).toBe(expectedLabel);
  },
);

it("sizes an oversized theme file just under 1 MB as 1.00 MB", async () => {
  using _themes = isolateThemes();
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await userEvent.upload(
    input,
    new File(["x".repeat(1_048_100)], "huge.json", { type: "application/json" }),
  );

  await expect
    .element(page.getByText(/^That file is/))
    .toHaveTextContent("That file is 1.00 MB. The theme import limit is 256 KB.");
});

function themeJsonc(name: string, background: string) {
  return `{
    // Tuned for 16" MacBook display
    "$schema": "https://example.com/color-theme.json",
    /* "night" variant */
    "name": "${name}",
    "colors": {
      "editor.background": "${background}",
    },
    "tokenColors": [],
  }`;
}

describe("ThemeImportDialog JSONC imports", () => {
  it.each(["paste", "file"])(
    "[control:sync-theme-jsonc-52347] imports a VS Code JSONC theme from %s",
    async (source) => {
      using _themes = isolateThemes();
      await using _screen = await render(
        <ThemeImportDialog
          open
          onOpenChange={() => {}}
          onImported={() => true}
          onImportedMany={() => {}}
        />,
      );
      const json = themeJsonc("JSONC Night", "#002b36");
      if (source === "paste") {
        await page.getByRole("textbox", { name: "Theme JSON" }).fill(json);
      } else {
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await userEvent.upload(input, new File([json], "night.json", { type: "application/json" }));
        await expect.element(page.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(json);
      }
      expect(
        Array.from(document.querySelectorAll("pre code span"), (token) => token.textContent),
      ).toEqual([
        '"$schema"',
        '"https://example.com/color-theme.json"',
        '"name"',
        '"JSONC Night"',
        '"colors"',
        '"editor.background"',
        '"#002b36"',
        '"tokenColors"',
      ]);
      await page.getByRole("button", { name: "Add theme", exact: true }).click();

      expect(getCustomThemes().map((theme) => theme.label)).toEqual(["JSONC Night"]);
      expect(themeColorToHex(getCustomThemes()[0]!.colors.canvas)).toBe("#002b36");
    },
  );

  it("imports each VS Code JSONC theme in a file batch", async () => {
    using _themes = isolateThemes();
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={() => {}}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const input = requirePresent(document.querySelector<HTMLInputElement>('input[type="file"]'));
    await userEvent.upload(input, [
      new File([themeJsonc("JSONC Night", "#002b36")], "night.json", {
        type: "application/json",
      }),
      new File([themeJsonc("JSONC Day", "#fdf6e3")], "day.json", {
        type: "application/json",
      }),
    ]);

    await vi.waitFor(() => {
      expect(getCustomThemes().map((theme) => theme.label)).toEqual(["JSONC Night", "JSONC Day"]);
    });
    expect(getCustomThemes().map((theme) => themeColorToHex(theme.colors.canvas))).toEqual([
      "#002b36",
      "#fdf6e3",
    ]);
  });
});
