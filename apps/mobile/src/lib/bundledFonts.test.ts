import { BRAND_MOBILE_FONTS } from "@cocode/shared/brand";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

it("starts with font families that the app bundles", () => {
  const css = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "../../global.css"), "utf8");
  const defaults = [...css.matchAll(/^ {2}(--(?:font|cocode-font)-[a-z]+): "([^"]+)";$/gm)].map(
    ([, variable, family]) => [variable, family],
  );
  expect(Object.fromEntries(defaults)).toEqual({
    "--font-sans": BRAND_MOBILE_FONTS.regular.family,
    "--font-medium": BRAND_MOBILE_FONTS.medium.family,
    "--cocode-font-semibold": BRAND_MOBILE_FONTS.bold.family,
    "--font-bold": BRAND_MOBILE_FONTS.bold.family,
  });
});
