import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  BrowserExtensionIconDataUrl,
  computeExpandedPermissions,
  isExtensionEligibleProfileId,
  isProfileExtensionsSuspended,
  normalizeExtensionRelativePath,
  parseChromeWebStoreInput,
} from "./browserExtension.ts";

const VALID_ID = "cjpalhdlnbpafiamejdnhcphjbkeiagm";

describe("browserExtension contracts", () => {
  it.each([
    ["bare ID", VALID_ID, { extensionId: VALID_ID }],
    [
      "chromewebstore.google.com detail URL with slug",
      `https://chromewebstore.google.com/detail/ublock-origin-lite/${VALID_ID}`,
      { extensionId: VALID_ID },
    ],
    [
      "chromewebstore.google.com detail URL without slug",
      `https://chromewebstore.google.com/detail/${VALID_ID}?hl=en`,
      { extensionId: VALID_ID },
    ],
    [
      "legacy chrome.google.com/webstore detail URL",
      `https://chrome.google.com/webstore/detail/ext-name/${VALID_ID}`,
      { extensionId: VALID_ID },
    ],
    ["uppercase ID rejected", VALID_ID.toUpperCase(), null],
    ["non-a-p characters rejected", "zjpalhdlnbpafiamejdnhcphjbkeiagm", null],
    ["http scheme rejected", `http://chromewebstore.google.com/detail/${VALID_ID}`, null],
    ["unrelated host rejected", `https://evil.example.com/detail/${VALID_ID}`, null],
    [
      "non-detail store path rejected",
      `https://chromewebstore.google.com/category/${VALID_ID}`,
      null,
    ],
  ])("parseChromeWebStoreInput handles %s", (_label, input, expected) => {
    expect(parseChromeWebStoreInput(input)).toEqual(expected);
  });

  it("[control:b04-contracts] computeExpandedPermissions identifies newly requested permissions and host patterns", () => {
    expect(
      computeExpandedPermissions(
        {
          permissions: ["storage", "tabs"],
          optionalPermissions: [],
          hostPermissions: ["https://example.com/*"],
        },
        {
          permissions: ["storage", "cookies", "cookies"],
          optionalPermissions: ["alarms"],
          hostPermissions: ["https://example.com/*", "<all_urls>"],
        },
      ),
    ).toEqual({
      expandedPermissions: ["cookies"],
      expandedHostPermissions: ["<all_urls>"],
    });

    expect(
      computeExpandedPermissions(null, {
        permissions: ["storage"],
        optionalPermissions: [],
        hostPermissions: ["https://docs.example.com/*"],
      }),
    ).toEqual({
      expandedPermissions: ["storage"],
      expandedHostPermissions: ["https://docs.example.com/*"],
    });
  });

  it("rejects incognito profiles for extensions while allowing persistent profiles", () => {
    expect(isExtensionEligibleProfileId("incognito")).toBe(false);
    expect(isExtensionEligibleProfileId("default")).toBe(true);
    expect(isExtensionEligibleProfileId("profile-work")).toBe(true);
  });

  it("validates extension relative page paths, raster-only icon data URLs, and suspended helper", () => {
    expect(normalizeExtensionRelativePath("popup/index.html")).toBe("popup/index.html");
    expect(normalizeExtensionRelativePath("/popup/index.html")).toBe("popup/index.html");
    expect(normalizeExtensionRelativePath("index.html#/popup?v=1", { allowSuffix: true })).toBe(
      "index.html#/popup?v=1",
    );
    expect(normalizeExtensionRelativePath("index.html#/popup")).toBeNull();
    expect(normalizeExtensionRelativePath("../secret.html#/x", { allowSuffix: true })).toBeNull();
    expect(normalizeExtensionRelativePath("https://evil.example/popup.html")).toBeNull();
    expect(normalizeExtensionRelativePath("//evil.example/popup.html")).toBeNull();
    expect(normalizeExtensionRelativePath("a\\b.html")).toBeNull();

    const isIconUrl = Schema.is(BrowserExtensionIconDataUrl);
    expect(isIconUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isIconUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(false);

    expect(isProfileExtensionsSuspended(undefined)).toBe(false);
    expect(isProfileExtensionsSuspended({ suspended: false })).toBe(false);
    expect(isProfileExtensionsSuspended({ suspended: true })).toBe(true);
  });
});
