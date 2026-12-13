import * as NodeFS from "node:fs";
import { compile } from "tailwindcss";
import { expect, it, vi } from "vite-plus/test";
import { resolveFontFamilyVariables } from "./fontFamilies";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

it("[control:sync-fix-52326] resolves semibold labels after switching between system and bundled fonts", async () => {
  const stylesheet = NodeFS.readFileSync(new URL("../../global.css", import.meta.url), "utf8");
  const utilities = stylesheet.slice(stylesheet.indexOf("@utility "));
  const compiler = await compile(utilities + "\n@tailwind utilities;");
  const css = compiler.build(["font-cocode-medium", "font-cocode-semibold"]);
  const labels = Object.fromEntries(
    [
      ...css.matchAll(
        /\.font-cocode-(\w+)\s*\{\s*font-family: var\((--[\w-]+)\);\s*font-weight: (\d+);/gu,
      ),
    ].map(([, role, variable, weight]) => [
      role,
      variable
        ? [
            resolveFontFamilyVariables("system", "system")[variable],
            resolveFontFamilyVariables("geist", "system")[variable],
            weight,
          ]
        : null,
    ]),
  );
  expect(labels).toEqual({
    medium: ["System", "Geist-Medium", "500"],
    semibold: ["System", "Geist-Bold", "600"],
  });
});
