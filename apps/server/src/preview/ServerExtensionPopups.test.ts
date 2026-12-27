import { describe, expect, it } from "vite-plus/test";

import {
  clampPopupDimensions,
  parseVerifiedExtensionPageUrl,
  SERVER_EXTENSION_POPUP_MAX_HEIGHT,
  SERVER_EXTENSION_POPUP_MAX_WIDTH,
  SERVER_EXTENSION_POPUP_MIN_HEIGHT,
  SERVER_EXTENSION_POPUP_MIN_WIDTH,
} from "./ServerExtensionPopups.ts";

const VALID_EXT_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const OTHER_EXT_ID = "cjpalhdlnbpafiamejdnhcphjbkeiagm";

describe("ServerExtensionPopups helpers", () => {
  it("clamps popup dimensions within allowed viewport bounds", () => {
    expect(clampPopupDimensions(360, 480)).toEqual({ width: 360, height: 480 });
    expect(clampPopupDimensions(50, 40)).toEqual({
      width: SERVER_EXTENSION_POPUP_MIN_WIDTH,
      height: SERVER_EXTENSION_POPUP_MIN_HEIGHT,
    });
    expect(clampPopupDimensions(2400, 1800)).toEqual({
      width: SERVER_EXTENSION_POPUP_MAX_WIDTH,
      height: SERVER_EXTENSION_POPUP_MAX_HEIGHT,
    });
    expect(clampPopupDimensions(Number.NaN, -10)).toEqual({ width: 380, height: 520 });
  });

  it("only admits verified chrome-extension URLs belonging to enabled extensions without traversal", () => {
    const allowed = new Set([VALID_EXT_ID]);
    expect(
      parseVerifiedExtensionPageUrl(
        `chrome-extension://${VALID_EXT_ID}/options.html#/vault?v=1`,
        allowed,
      ),
    ).toEqual({
      extensionId: VALID_EXT_ID,
      url: `chrome-extension://${VALID_EXT_ID}/options.html#/vault?v=1`,
    });
    expect(
      parseVerifiedExtensionPageUrl(`chrome-extension://${OTHER_EXT_ID}/options.html`, allowed),
    ).toBeNull();
    expect(
      parseVerifiedExtensionPageUrl(`chrome-extension://${VALID_EXT_ID}/../secret.html`, allowed),
    ).toBeNull();
    expect(parseVerifiedExtensionPageUrl("https://example.com/options.html", allowed)).toBeNull();
    expect(parseVerifiedExtensionPageUrl("javascript:alert(1)", allowed)).toBeNull();
  });
});
