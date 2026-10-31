import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  BRAND_BUNDLE_ID,
  BRAND_BUNDLE_ID_DEV,
  BRAND_BUNDLE_ID_PREVIEW,
} from "../../packages/shared/src/brand.ts";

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
  [undefined, BRAND_BUNDLE_ID],
  ["development", BRAND_BUNDLE_ID_DEV],
  ["preview", BRAND_BUNDLE_ID_PREVIEW],
  ["production", BRAND_BUNDLE_ID],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
});
