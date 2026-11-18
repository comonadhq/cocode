import { describe, expect, it } from "vite-plus/test";

import { parseThemeCss } from "./themeCss.ts";

const gradient =
  '<svg xmlns="http://www.w3.org/2000/svg"><linearGradient id="g"/><rect fill="url(#g)"/></svg>';

function svgBackground(svg: string): string {
  const dataUrl = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  return `.fixture { background-image: url("${dataUrl}"); }`;
}

describe("theme stylesheets", () => {
  it.each([
    'main::after { content: "Use @import"; }',
    svgBackground(gradient),
    "@media (prefers-color-scheme: dark) { main { background: linear-gradient(red, blue); } }",
  ])("preserves supported CSS and inert quoted values", (css) => {
    expect(parseThemeCss({ css })).toEqual({ css });
  });

  it.each([
    '@import "fixture.css";',
    String.raw`@\69mport "fixture.css";`,
    'main { background: url("fixture.png"); }',
    'main { background: image-set("fixture.png" 1x); }',
    svgBackground(gradient.replace("<rect", '<image href="fixture.png"/><rect')),
  ])("rejects stylesheet resource requests", (css) => {
    expect(parseThemeCss({ css })).toBeNull();
  });

  it("caps the combined UTF-8 bytes across appearances", () => {
    const light = `/*${"é".repeat(24_998)}*/`;
    const dark = " ".repeat(50_000);
    expect(parseThemeCss({ cssVariants: { light, dark } })?.cssVariants?.light === light).toBe(
      true,
    );
    expect(parseThemeCss({ cssVariants: { light, dark: dark + " " } })).toBeNull();
  });
});
