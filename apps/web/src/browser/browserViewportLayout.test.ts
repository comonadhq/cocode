import type { PreviewViewportSetting } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import { lockedViewportAspectRatio } from "./browserDeviceToolbarState";
import {
  resizeBrowserViewportFromRail,
  resolveHiddenBrowserViewportFitScale,
} from "./browserViewportLayout";

describe("resolveBrowserViewportLayout", () => {
  it("[control:sync-fix-51343] keeps the chosen ratio after rounded resizes and adopts an external resize", () => {
    const ratio = 16 / 9;
    const viewport = { _tag: "freeform", width: 801, height: 451 } satisfies PreviewViewportSetting;
    expect(lockedViewportAspectRatio(ratio, viewport)).toBe(ratio);
    expect(
      lockedViewportAspectRatio(1 / ratio, { _tag: "freeform", width: 451, height: 801 }),
    ).toBe(1 / ratio);
    expect(lockedViewportAspectRatio(ratio, { ...viewport, height: 601 })).toBe(801 / 601);
    expect(lockedViewportAspectRatio(null, viewport)).toBeNull();
    expect(lockedViewportAspectRatio(ratio, { _tag: "fill" })).toBeNull();
  });

  it("keeps the grabbed rail under the pointer across centered layout boundaries", () => {
    const available = { width: 1120, height: 818 };
    expect(
      resizeBrowserViewportFromRail(
        { width: 1120, height: 818 },
        { x: -100, y: -50 },
        available,
        1,
        "southeast",
      ),
    ).toEqual({ width: 920, height: 718 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 800, height: 600 },
        { x: 300, y: 0 },
        { width: 1200, height: 800 },
        1,
        "east",
      ),
    ).toEqual({ width: 1300, height: 600 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 560, height: 409 },
        { x: -100, y: 0 },
        available,
        2,
        "east",
      ),
    ).toEqual({ width: 460, height: 409 });
  });

  it.each([
    { hidden: { width: 1440, height: 900 }, window: { width: 1840, height: 1016 }, scale: 1 },
    { hidden: { width: 3440, height: 1440 }, window: { width: 1720, height: 1016 }, scale: 0.5 },
    { hidden: { width: 1000, height: 2000 }, window: { width: 1840, height: 500 }, scale: 0.25 },
    { hidden: { width: 3440, height: 1440 }, window: { width: 0, height: 0 }, scale: 1 },
  ])(
    "fits a $hidden.width x $hidden.height hidden guest in a $window.width x $window.height window",
    ({ hidden, window, scale }) => {
      expect(resolveHiddenBrowserViewportFitScale(hidden, window)).toBe(scale);
    },
  );
});
