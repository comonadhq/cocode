import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const { gtProviderProps, initializeGT } = vi.hoisted(() => ({
  gtProviderProps: [] as Array<Record<string, unknown>>,
  initializeGT: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { readonly children?: ReactNode }) => children ?? null,
}));

vi.mock("gt-react-native", () => ({
  initializeGT,
  GTProvider: (props: Record<string, unknown> & { readonly children?: ReactNode }) => {
    gtProviderProps.push(props);
    return props.children ?? null;
  },
}));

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
  it("initializes GT without cache expiry and wraps children in GTProvider", async () => {
    const { I18nProvider } = await import("./I18nProvider");
    const markup = renderToStaticMarkup(
      <I18nProvider>
        <span>ready</span>
      </I18nProvider>,
    );

    expect(initializeGT).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultLocale: "en",
        locales: ["en"],
        cacheExpiryTime: null,
        loadTranslations: expect.any(Function),
      }),
    );
    expect(gtProviderProps).toContainEqual(expect.objectContaining({ locale: "en" }));
    expect(markup).toBe("<span>ready</span>");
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
