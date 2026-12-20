import { DEFAULT_HOSTED_APP_URL } from "@cocode/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  BRAND_BUNDLE_ID,
  BRAND_BUNDLE_ID_DEV,
  BRAND_BUNDLE_ID_PREVIEW,
  BRAND_PROTOCOL,
  BRAND_PROTOCOL_DEV,
  BRAND_PROTOCOL_PREVIEW,
} from "../../packages/shared/src/brand.ts";
import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, BRAND_BUNDLE_ID, BRAND_PROTOCOL],
  ["development", BRAND_BUNDLE_ID_DEV, BRAND_PROTOCOL_DEV],
  ["preview", BRAND_BUNDLE_ID_PREVIEW, BRAND_PROTOCOL_PREVIEW],
  ["production", BRAND_BUNDLE_ID, BRAND_PROTOCOL],
])(
  "keeps the iOS and Android identifiers and registers home widgets before expo-widgets for APP_VARIANT=%j",
  async (value, identifier, scheme) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    const host = new URL(DEFAULT_HOSTED_APP_URL).host;
    expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
    expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
      `${config.ios?.appleTeamId}.${identifier}`,
    );
    expect(config.android?.intentFilters?.[0]?.data).toEqual([
      { scheme: "https", host, pathPrefix: "/threads/" },
    ]);

    const plugins = config.plugins ?? [];
    const pluginName = (entry: (typeof plugins)[number]) =>
      Array.isArray(entry) ? entry[0] : entry;
    const homeWidgetsIndex = plugins.findIndex(
      (entry) => pluginName(entry) === "./plugins/withHomeWidgetsAndIntents.cjs",
    );
    const expoWidgetsIndex = plugins.findIndex((entry) => pluginName(entry) === "expo-widgets");
    expect(homeWidgetsIndex).toBeGreaterThanOrEqual(0);
    expect(expoWidgetsIndex).toBeGreaterThan(homeWidgetsIndex);
    expect(plugins[homeWidgetsIndex]).toEqual([
      "./plugins/withHomeWidgetsAndIntents.cjs",
      {
        groupIdentifier: `group.${identifier}`,
        urlScheme: scheme,
      },
    ]);
  },
);
