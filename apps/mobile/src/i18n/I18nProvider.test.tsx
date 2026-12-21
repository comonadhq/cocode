import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { I18N_GT_CONFIG } from "./i18nConfig";

const mobileRoot = NodePath.resolve(__dirname, "../..");
const srcRoot = NodePath.join(mobileRoot, "src");
const requireFromMobile = NodeModule.createRequire(NodePath.join(mobileRoot, "package.json"));
const babel: {
  parseSync: (code: string, options: Record<string, unknown>) => AstNode | null;
} = requireFromMobile("@babel/core");

interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

function parseSource(filePath: string): AstNode {
  const ast = babel.parseSync(NodeFS.readFileSync(filePath, "utf8"), {
    babelrc: false,
    configFile: false,
    filename: filePath,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  if (ast === null) throw new Error(`Failed to parse ${filePath}`);
  return ast;
}

function jsxName(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "JSXIdentifier") return String(node.name);
  if (node.type === "JSXMemberExpression") {
    return `${jsxName(node.object as AstNode)}.${jsxName(node.property as AstNode)}`;
  }
  return null;
}

function collectJsxAncestors(
  node: unknown,
  targetName: string,
  ancestors: readonly string[] = [],
  matches: Array<readonly string[]> = [],
): ReadonlyArray<readonly string[]> {
  if (Array.isArray(node)) {
    for (const item of node) collectJsxAncestors(item, targetName, ancestors, matches);
    return matches;
  }
  if (!node || typeof node !== "object") return matches;
  const record = node as AstNode;
  let nextAncestors = ancestors;
  if (record.type === "JSXElement") {
    const opening = record.openingElement as AstNode | undefined;
    const name = jsxName(opening?.name as AstNode | undefined);
    if (name === targetName) {
      matches.push(ancestors);
    }
    if (name !== null) {
      nextAncestors = [...ancestors, name];
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    collectJsxAncestors(value, targetName, nextAncestors, matches);
  }
  return matches;
}

function collectTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of NodeFS.readdirSync(dir)) {
    const filePath = NodePath.join(dir, entry);
    if (NodeFS.statSync(filePath).isDirectory()) {
      collectTsxFiles(filePath, out);
    } else if (filePath.endsWith(".tsx") && !filePath.includes(".test.")) {
      out.push(filePath);
    }
  }
  return out;
}

describe("I18nProvider", () => {
  it("initializes GT after Intl and before the saved catalog starts [control:ios-cold-start]", async () => {
    const entry = NodeFS.readFileSync(NodePath.join(mobileRoot, "index.ts"), "utf8");
    const imports = Array.from(
      entry.matchAll(/^import (?:.* from )?"(.+)";$/gm),
      (match) => match[1],
    );
    const initialize = imports.indexOf("./src/i18n/initializeI18n");
    expect(imports.indexOf("./src/i18n/intl-polyfills")).toBeGreaterThanOrEqual(0);
    expect(initialize).toBeGreaterThan(imports.indexOf("./src/i18n/intl-polyfills"));
    expect(imports.indexOf("./src/startup")).toBeGreaterThan(initialize);

    const initializer = NodeFS.readFileSync(NodePath.join(__dirname, "initializeI18n.ts"), "utf8");
    expect(initializer).toContain("initializeGT(I18N_GT_CONFIG)");
    expect(I18N_GT_CONFIG).toMatchObject({
      defaultLocale: "en",
      locales: ["en"],
      cacheExpiryTime: null,
    });
    expect(await I18N_GT_CONFIG.loadTranslations()).toEqual({});

    const providerAst = parseSource(NodePath.join(srcRoot, "i18n/I18nProvider.tsx"));
    const gtProviders = collectJsxAncestors(providerAst, "GTProvider");
    expect(gtProviders).toHaveLength(1);
  });

  it("wraps AppContent once at the mobile app root", () => {
    const appPath = NodePath.join(srcRoot, "App.tsx");
    const appContentAncestors = collectJsxAncestors(parseSource(appPath), "AppContent");
    expect(appContentAncestors).toHaveLength(1);
    expect(appContentAncestors[0]).toContain("I18nProvider");

    const filesMountingProvider = collectTsxFiles(srcRoot)
      .filter((filePath) => collectJsxAncestors(parseSource(filePath), "I18nProvider").length > 0)
      .map((filePath) => NodePath.relative(srcRoot, filePath).split(NodePath.sep).join("/"))
      .sort();
    expect(filesMountingProvider).toEqual(["App.tsx"]);
  });
});
