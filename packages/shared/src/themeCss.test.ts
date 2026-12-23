import { describe, expect, it } from "vite-plus/test";

import {
  parseThemeCss,
  themeCssLoadsRemoteFiles,
  themeCssValueFetches,
  themeCssWithoutDeclarations,
} from "./themeCss.ts";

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

describe("themeCssValueFetches", () => {
  it.each([
    ["background-image", 'url("https://example.com/a")', true],
    ["background-image", 'url("/api/thing")', true],
    ["background-image", 'image-set("https://example.com/a" 1x)', true],
    ["--leak", "u\\72l(https://example.com/a)", true],
    ["background-image", 'url("\u00a0data:/../../probe")', true],
    ["background-image", 'url("data:image/png;base64,AA")', false],
    ["content", `"url('data:" url("https://evil.example/a") "'"`, true],
    ["--leak", '/* " */ url(https://evil.example/a) /* " */', true],
  ])("%s: %s", (_property, value, fetches) => {
    expect(themeCssValueFetches(value)).toBe(fetches);
  });
});

describe("themeCssLoadsRemoteFiles", () => {
  it.each([
    ['[data-chat-header]::after { content: "@import"; }', false],
    ['@import "x.css";', true],
    ['.a\\" {} @import "x.css"; .b\\" {}', true],
    [".a { background: url(https://example.invalid/x.png); }", true],
  ])("%s", (css, loads) => {
    expect(themeCssLoadsRemoteFiles(css)).toBe(loads);
  });
});

describe("themeCssWithoutDeclarations", () => {
  it.each([
    [
      "a { mask: var(--none, url(https://e.com/k)); mask-size: auto; }",
      [" mask: var(--none, url(https://e.com/k))"],
    ],
    ["a { background: var(--none, url(data:image/png;base64,AA)); color: red }", []],
    [
      'a { background: var(--none, { ; } "}" /* } */ [;] url(https://e.com/;}) url(x)); b: c }',
      [' background: var(--none, { ; } "}" /* } */ [;] url(https://e.com/;}) url(x))'],
    ],
  ])("%s", (css, candidates) => {
    const asked: string[] = [];
    expect(themeCssWithoutDeclarations(css, (candidate) => asked.push(candidate) < 0)).toBe(css);
    expect(asked).toEqual(candidates);
  });

  it("removes only the declarations that are refused", () => {
    expect(
      themeCssWithoutDeclarations(
        "a { mask: var(--none, url(https://e.com/k)); mask-size: auto } b { cursor: url(x) }",
        (candidate) => candidate.includes("mask"),
      ),
    ).toBe("a {; mask-size: auto } b { cursor: url(x) }");
  });
});
