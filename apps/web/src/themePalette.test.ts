import { describe, expect, it, vi } from "vite-plus/test";
import { BUILT_IN_THEMES } from "@cocode/shared/themePalettes";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { appAtomRegistry } from "./rpc/atomRegistry";

import {
  getThemeDefinition,
  getThemeColorsForMode,
  getThemeModes,
  getCustomThemes,
  getStandardThemeColors,
  getStoredCustomThemeCollection,
  invalidateCustomThemes,
  installCustomTheme,
  parseThemeFile,
  publishedThemeDefinitions,
  removeCustomTheme,
  replaceCustomThemeCollection,
  resolveDesktopTheme,
  resolveThemeAppearance,
  serializeThemeFile,
  COCODE_CHAT_THEME,
  updateCustomTheme,
  CUSTOM_THEMES_STORAGE_KEY,
  createVividThemeColors,
  getDefaultThemeColors,
  themeColorToHex,
  toCanonicalThemeColor,
  themeIdFromName,
  THEME_FILE_VERSION,
  withInstalledThemeId,
} from "./themePalette";

function asHex(value: string): string {
  const hex = themeColorToHex(value);
  if (!hex) throw new Error(`Expected a theme color, received ${value}`);
  return hex.slice(0, 7);
}

function canonical(value: string): string {
  const color = toCanonicalThemeColor(value);
  if (!color) throw new Error(`Expected a theme color, received ${value}`);
  return color;
}

function contrastRatio(first: string, second: string): number {
  const toRgb = (value: string) => {
    const hex = asHex(value).slice(1);
    return [0, 1, 2].map(
      (channel) => Number.parseInt(hex.slice(channel * 2, channel * 2 + 2), 16) / 255,
    );
  };
  const luminance = (value: string) =>
    toRgb(value)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

describe("theme files", () => {
  it("[control:sync-fix-50347] gives canonically equivalent names the same id", () => {
    expect(themeIdFromName("Cafe\u0301 Noir")).toBe(themeIdFromName("Caf\u00e9 Noir"));
    expect(themeIdFromName("\u30c6\u3099\u30de")).toBe(themeIdFromName("\u30c7\u30de"));
  });

  it("keeps names that differ only outside Latin script apart", () => {
    expect(themeIdFromName("Caf\u00e9 Noir")).toBe("caf-noir");
    expect(themeIdFromName("Tokyo \u591c")).toMatch(/^theme-[a-z0-9]+-tokyo$/);
    expect(themeIdFromName("Tokyo \u591c")).not.toBe(themeIdFromName("Tokyo \u671d"));
    expect(themeIdFromName("Tokyo Modern High Contrast Midnight Blue \u591c (1)")).toMatch(
      /^[a-z0-9-]{1,48}(?<=-1)$/,
    );
  });

  it("matches a renumbered id to the installed theme only by old id and name", () => {
    const theme = (name: string, id?: string) =>
      parseThemeFile({
        version: THEME_FILE_VERSION,
        ...(id ? { id } : {}),
        name,
        appearance: "dark",
        colors: { accent: "#3366ff" },
      });
    const imported = theme("Tokyo \u591c");
    const installed = theme("Tokyo \u591c", "tokyo");

    expect(withInstalledThemeId(imported, [installed]).id).toBe("tokyo");
    expect(withInstalledThemeId(imported, [theme("Tokyo \u671d", "tokyo")])).toBe(imported);
    expect(withInstalledThemeId(imported, [theme("Tokyo \u591c", "studio")])).toBe(imported);
    expect(withInstalledThemeId(imported, [installed, imported])).toBe(imported);

    const explicit = theme("Tokyo \u591c", "nightfall");
    expect(withInstalledThemeId(explicit, [installed])).toBe(explicit);
    const latin = theme("Nightfall");
    expect(withInstalledThemeId(latin, [theme("Nightfall", "studio-night"), latin])).toBe(latin);

    const reserved = theme("Dark \u591c");
    expect(withInstalledThemeId(reserved, [theme("Dark \u591c", "dark-vscode")]).id).toBe(
      "dark-vscode",
    );
  });

  it("[control:int-theme-seed-overlays] imports seed colors and overlays the roles and opposite appearance supplied in the file", () => {
    const theme = parseThemeFile({
      version: THEME_FILE_VERSION,
      name: "Teal",
      appearance: "dark",
      canvas: "#0b1a1e",
      accent: "#f08a2c",
      colors: { sidebar: "#0f2126" },
      variants: { light: { canvas: "#f4f9f2" } },
    });
    expect(theme.colors).toEqual({
      ...createVividThemeColors("dark", "#0b1a1e", "#f08a2c"),
      sidebar: canonical("#0f2126"),
    });
    expect(theme.variants?.light).toEqual({
      ...getDefaultThemeColors("light"),
      canvas: canonical("#f4f9f2"),
    });
  });

  it("imports a published palette with only seed colors", () => {
    const theme = parseThemeFile({
      version: THEME_FILE_VERSION,
      name: "Teal",
      appearance: "light",
      canvas: "#f4f9f2",
      accent: "#1d8a4e",
    });
    expect(theme.colors).toEqual(createVividThemeColors("light", "#f4f9f2", "#1d8a4e"));
  });

  it("derives readable, distinctive vivid palettes from exact seeds", () => {
    const seeds: ReadonlyArray<["light" | "dark", string, string]> = [
      ["light", "#f4f9f2", "#1d8a4e"],
      ["dark", "#101a2c", "#4f8fe8"],
      ["dark", "#211a23", "#df5398"],
      ["light", "#fdf6ec", "#c2571b"],
      ["light", "#111827", "#8ab4f8"],
      ["dark", "#f5ecf5", "#a84370"],
    ];
    const channels = (value: string) =>
      [1, 3, 5].map((index) => Number.parseInt(asHex(value).slice(index, index + 2), 16)) as [
        number,
        number,
        number,
      ];
    for (const [appearance, canvas, accent] of seeds) {
      const colors = createVividThemeColors(appearance, canvas, accent);
      expect(colors.canvas).toMatch(/^oklch\(/);
      expect(colors.accent).toMatch(/^oklch\(/);
      expect(asHex(colors.canvas)).toBe(canvas);
      expect(asHex(colors.accent)).toBe(accent);
      expect(contrastRatio(colors.text, colors.canvas)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(colors.textMuted, colors.canvas)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.textMuted, colors.canvas)).toBeLessThan(5.5);
      expect(contrastRatio(colors.mutedForeground, colors.muted)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.mutedForeground, colors.muted)).toBeLessThan(
        contrastRatio(colors.text, colors.muted),
      );
      expect(contrastRatio(colors.placeholder, colors.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.placeholder, colors.surfaceRaised)).toBeLessThan(
        contrastRatio(colors.text, colors.surfaceRaised),
      );
      expect(colors.secondaryLabel).toBe(colors.textMuted);
      expect(contrastRatio(colors.accentForeground, colors.accent)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.searchMatchForeground, colors.searchMatchBackground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.searchMatchActiveForeground, colors.searchMatchActiveBackground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colors.messageActionForeground, colors.messageAction),
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.messageForeground, colors.messageSurface)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(colors.secondaryForeground, colors.secondary)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(colors.sidebarForeground, colors.sidebar)).toBeGreaterThanOrEqual(4.5);
      expect(colors.messageAction).not.toBe(colors.accent);
      expect(asHex(colors.update)).toBe(accent);
      const [errorRed, errorGreen, errorBlue] = channels(colors.error);
      expect(errorRed).toBeGreaterThan(errorGreen * 2);
      expect(errorRed).toBeGreaterThan(errorBlue * 2);
      expect(contrastRatio(colors.error, "#ffffff")).toBeGreaterThanOrEqual(2.5);
      expect(contrastRatio(colors.errorForeground, colors.errorSurface)).toBeGreaterThanOrEqual(
        4.5,
      );
      const [warnRed, warnGreen, warnBlue] = channels(colors.warning);
      expect(warnRed).toBeGreaterThan(warnBlue);
      expect(warnGreen).toBeGreaterThan(warnBlue);
    }
  });

  it("keeps optional light and dark palettes under one theme id", () => {
    const theme = parseThemeFile({
      version: THEME_FILE_VERSION,
      id: "aurora",
      name: "Aurora",
      appearance: "light",
      colors: { canvas: "#f8fbff", text: "#10243d" },
      variants: {
        dark: { canvas: "#101827", text: "#eef5ff" },
      },
    });

    expect(getThemeModes(theme)).toEqual(["light", "dark"]);
    expect(getThemeColorsForMode(theme, "dark")).toMatchObject({
      canvas: canonical("#101827"),
      text: canonical("#eef5ff"),
    });
    expect(getThemeModes(COCODE_CHAT_THEME)).toEqual(["light", "dark"]);
    expect(resolveThemeAppearance(COCODE_CHAT_THEME.id, true, true)).toBe("dark");
    expect(resolveDesktopTheme(COCODE_CHAT_THEME.id, true)).toBe("system");
    expect(resolveThemeAppearance(COCODE_CHAT_THEME.id, false, false, "dark")).toBe("dark");
    expect(resolveDesktopTheme(COCODE_CHAT_THEME.id, false, "dark")).toBe("dark");
    expect(JSON.parse(serializeThemeFile(theme)).variants.dark).toMatchObject({
      canvas: canonical("#101827"),
      text: canonical("#eef5ff"),
    });
  });

  it("atomically replaces an imported collection and removes stale variants", () => {
    const collection = { id: "open-vsx:demo.theme", label: "Demo Theme" };
    const personalTheme = {
      id: "personal",
      label: "Personal",
      appearance: "dark",
      colors: { canvas: "#111111", futureRole: "hsl(10 20% 30%)" },
      futureMetadata: { version: 2 },
    };
    const stored = new Map<string, string>([
      [
        CUSTOM_THEMES_STORAGE_KEY,
        JSON.stringify([
          personalTheme,
          {
            id: "old-light",
            label: "Old Light",
            appearance: "light",
            colors: { canvas: "#ffffff" },
            collection,
          },
          {
            id: "removed-dark",
            label: "Removed Dark",
            appearance: "dark",
            colors: { canvas: "#000000" },
            collection,
          },
        ]),
      ],
    ]);
    const setItem = vi.fn((key: string, value: string) => stored.set(key, value));
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem,
      },
    });

    invalidateCustomThemes();
    const expectedCollection = getStoredCustomThemeCollection(collection.id);
    getCustomThemes();
    const concurrentlyAddedTheme = {
      id: "other-tab",
      label: "Other Tab",
      appearance: "dark",
      colors: { canvas: "#222222" },
    };
    stored.set(
      CUSTOM_THEMES_STORAGE_KEY,
      JSON.stringify([
        ...JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]"),
        concurrentlyAddedTheme,
      ]),
    );
    const replacement = [
      {
        ...parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "old-light",
          name: "New Light",
          appearance: "light",
          colors: { canvas: "#fafafa" },
        }),
        collection,
      },
      {
        ...parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "new-dark",
          name: "New Dark",
          appearance: "dark",
          colors: { canvas: "#101010" },
        }),
        collection,
      },
    ];

    expect(
      replaceCustomThemeCollection(collection.id, replacement, { expectedCollection }),
    ).toEqual(replacement);
    expect(getCustomThemes().map((theme) => theme.id)).toEqual([
      "personal",
      "old-light",
      "new-dark",
      "other-tab",
    ]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]")[0]).toEqual(personalTheme);

    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });

  it("canonicalizes explicit writes without migrating untouched themes", () => {
    const stored = new Map<string, string>();
    const untouchedTheme = {
      id: "legacy",
      label: "Legacy",
      appearance: "dark",
      colors: { accent: "#5b6cff", futureRole: "hsl(10 20% 30%)" },
      futureMetadata: { version: 2 },
    };
    stored.set(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify([untouchedTheme]));
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });

    invalidateCustomThemes();
    const createdTheme = installCustomTheme(
      parseThemeFile({
        version: THEME_FILE_VERSION,
        id: "aurora",
        name: "Aurora",
        appearance: "light",
        colors: { canvas: "#f8fbff", accent: "#5b6cff" },
        sidebarArtwork: true,
      }),
    );
    const updatedTheme = updateCustomTheme({
      ...createdTheme,
      label: "Aurora Night",
      colors: { ...createdTheme.colors, accent: "hsl(263 70% 58%)" },
    });

    expect(updatedTheme).toMatchObject({
      id: "aurora",
      label: "Aurora Night",
      colors: { accent: canonical("hsl(263 70% 58%)") },
    });
    expect(updatedTheme).not.toHaveProperty("sidebarArtwork");
    const storedThemes = JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]");
    expect(storedThemes[0]).toEqual(untouchedTheme);
    expect(storedThemes[1]).toMatchObject({
      id: "aurora",
      label: "Aurora Night",
      colors: { accent: canonical("hsl(263 70% 58%)") },
    });
    expect(storedThemes[1]).not.toHaveProperty("sidebarArtwork");
    invalidateCustomThemes();
    expect(getCustomThemes().find((theme) => theme.id === "aurora")).toMatchObject({
      id: "aurora",
      colors: { accent: canonical("hsl(263 70% 58%)") },
    });
    removeCustomTheme("aurora");
    expect(JSON.parse(stored.get(CUSTOM_THEMES_STORAGE_KEY) ?? "[]")).toEqual([untouchedTheme]);

    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });

  it("refuses to overwrite a theme library that could not be read", () => {
    const setItem = vi.fn();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("storage unavailable");
        },
        setItem,
      },
    });

    invalidateCustomThemes();
    expect(getCustomThemes()).toEqual([]);
    expect(() =>
      installCustomTheme(
        parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "aurora",
          name: "Aurora",
          appearance: "light",
          colors: { accent: "#5b6cff" },
        }),
      ),
    ).toThrow(`Failed to read the theme library from ${CUSTOM_THEMES_STORAGE_KEY}.`);
    expect(setItem).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });
});

describe("stored theme preferences", () => {
  it("[control:int-wallpaper-saved-theme] keeps a published wallpaper out of the custom theme that uses the same id", () => {
    const css = "main { border-width: 1px; }";
    const [published] = publishedThemeDefinitions(
      [
        {
          id: "aurora",
          name: "Aurora",
          appearance: "dark",
          canvas: "#1a1b26",
          accent: "#7aa2f7",
          css,
          wallpaperRevision: "1-2-3",
        },
      ],
      EnvironmentId.make("env-wallpaper"),
    );
    using _published = vi.spyOn(appAtomRegistry, "get").mockReturnValue([published]);
    const local = parseThemeFile({
      version: THEME_FILE_VERSION,
      id: "aurora",
      name: "Local Aurora",
      appearance: "dark",
      colors: { canvas: "#101820" },
    });
    const getItem = vi.fn((key: string) =>
      key === CUSTOM_THEMES_STORAGE_KEY ? JSON.stringify([local]) : null,
    );
    vi.stubGlobal("window", { localStorage: { getItem } });
    invalidateCustomThemes();
    try {
      expect(getThemeDefinition("aurora")).toEqual(local);
      expect(getThemeDefinition("aurora")?.wallpaper).toBeUndefined();
      getItem.mockReturnValue(null);
      invalidateCustomThemes();
      expect(getThemeDefinition("aurora")).toMatchObject({
        css,
        cssEnvironmentId: "env-wallpaper",
      });
      expect(getThemeDefinition("aurora")?.wallpaper).toEqual({
        kind: "published",
        environmentId: "env-wallpaper",
        themeId: "aurora",
        revision: "1-2-3",
      });
    } finally {
      vi.unstubAllGlobals();
      invalidateCustomThemes();
    }
  });

  it("does not read environment themes when resolving reserved stock preferences", () => {
    using registryGet = vi.spyOn(appAtomRegistry, "get").mockReturnValue([]);
    expect(getThemeDefinition("system")).toBeNull();
    expect(getThemeDefinition("light")).toBeNull();
    expect(getThemeDefinition("dark")).toBeNull();
    expect(getThemeDefinition("cocode-chat-dark")?.id).toBe("cocode-chat");
    expect(registryGet).not.toHaveBeenCalled();
  });
});

describe("focus halo contrast", () => {
  it("[control:s4-focus-palette-contrast] supplies >= 3.20:1 focus-to-canvas contrast across every built-in and standard palette while recording the CoCode Chat dark canvas-to-fill edge", () => {
    const entries = [
      { id: "standard", mode: "light" as const, colors: getStandardThemeColors("light") },
      { id: "standard", mode: "dark" as const, colors: getStandardThemeColors("dark") },
      ...BUILT_IN_THEMES.flatMap((theme) =>
        getThemeModes(theme).map((mode) => ({
          id: theme.id,
          mode,
          colors: getThemeColorsForMode(theme, mode)!,
        })),
      ),
    ];

    expect(entries).toHaveLength(12);

    for (const { id, mode, colors } of entries) {
      const label = `${id} (${mode})`;
      // index.css binds --primary to --app-theme-message-action and --ring to --app-theme-focus.
      // Raw --ring directly over --primary stays below 2:1 across every built-in palette,
      // which is why controls require a --background separator inside the 2px --ring outline.
      if (id !== "standard") {
        expect(
          contrastRatio(colors.focus, colors.messageAction),
          `${label} raw focus/messageAction`,
        ).toBeLessThan(2);
      }

      // Outer 2px --ring outline against its adjacent --background separator.
      expect(
        contrastRatio(colors.focus, colors.canvas),
        `${label} focus/canvas stroke`,
      ).toBeGreaterThanOrEqual(3.2);

      // Inner --background separator against --primary (messageAction) fill (9/10 built-in edges >= 3:1;
      // CoCode Chat dark keeps its ratified palette tokens with a 2.16:1 canvas-to-fill edge).
      const canvasToFill = contrastRatio(colors.canvas, colors.messageAction);
      if (id === COCODE_CHAT_THEME.id && mode === "dark") {
        expect(canvasToFill, `${label} canvas/messageAction edge`).toBeGreaterThanOrEqual(2.1);
        expect(canvasToFill, `${label} canvas/messageAction edge`).toBeLessThan(2.2);
      } else {
        expect(canvasToFill, `${label} canvas/messageAction edge`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
