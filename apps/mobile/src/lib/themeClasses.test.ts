import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { __unstable__loadDesignSystem as loadDesignSystem } from "tailwindcss";
import { parseSync, Visitor } from "vite-plus";
import { expect, it } from "vite-plus/test";

import themeNames from "../../generated-uniwind-theme-names.json";

const mobileRoot = NodePath.resolve(import.meta.dirname, "../..");
const require = NodeModule.createRequire(import.meta.url);
const themesCss = NodeFS.readFileSync(
  NodePath.join(mobileRoot, "generated-uniwind-themes.css"),
  "utf8",
);
const themeTokens = new Set(themesCss.match(/--color-[\w-]+(?=:)/g));

// Metro writes these rules into `uniwind.css` when it starts, and Uniwind does not export that step.
function uniwindCss(tokens: ReadonlySet<string>) {
  const packaged = NodeFS.readFileSync(
    NodePath.join(NodePath.dirname(require.resolve("uniwind/package.json")), "uniwind.css"),
    "utf8",
  );
  return [
    packaged.replace(/@theme \{[^}]*\}/, ""),
    ...themeNames.map((name) => `@custom-variant ${name} (&:where(.${name}, .${name} *));`),
    `@theme { ${[...tokens].map((token) => `${token}: unset;`).join(" ")} }`,
  ].join("\n");
}

async function compileTheme(tokens: ReadonlySet<string>) {
  const readStylesheet = (id: string, base: string) => {
    if (id === "uniwind") return uniwindCss(tokens);
    const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : id;
    return NodeFS.readFileSync(NodePath.resolve(base, path), "utf8");
  };
  const design = await loadDesignSystem(
    NodeFS.readFileSync(NodePath.join(mobileRoot, "global.css"), "utf8"),
    {
      base: mobileRoot,
      loadStylesheet: async (id, base) => ({ path: id, base, content: readStylesheet(id, base) }),
    },
  );
  const utilities = design.utilities.keys("functional");
  const probes = design.candidatesToCss(utilities.map((utility) => `${utility}-foreground`));
  const colorUtilities = new Set(
    utilities.filter((_, index) => probes[index]?.includes("var(--color-foreground)")),
  );
  return {
    isColorClass: (name: string) =>
      design
        .parseCandidate(name)
        .some(
          (candidate) =>
            candidate.kind === "functional" &&
            candidate.value !== null &&
            colorUtilities.has(candidate.root),
        ),
    isDefined: (name: string) => design.candidatesToCss([name])[0] !== null,
  };
}

interface Word {
  readonly text: string;
  readonly inClassPosition: boolean;
}

interface Expression {
  readonly words: Word[];
  readonly inClassPosition: boolean;
}

const CLASS_POSITION = /^cn$|class(?:_?names?|es)?$/i;

function readExpressions(path: string, source: string): ReadonlyArray<ReadonlyArray<Word>> {
  const { program, errors } = parseSync(path, source);
  if (errors.length > 0) throw new Error(`Could not parse ${path}: ${errors[0]?.message}`);
  let current: Expression = { words: [], inClassPosition: false };
  const expressions = [current.words];
  const outer: Expression[] = [];
  const enter = (words: Word[], name = "") => {
    outer.push(current);
    current = { words, inClassPosition: current.inClassPosition || CLASS_POSITION.test(name) };
  };
  const enterExpression = (name?: string) => {
    const words: Word[] = [];
    expressions.push(words);
    enter(words, name);
  };
  const leave = () => {
    current = outer.pop() ?? current;
  };
  const addWords = (text: string) => {
    const { words, inClassPosition } = current;
    for (const word of text.split(/\s+/)) words.push({ text: word, inClassPosition });
  };
  new Visitor({
    ArrowFunctionExpression: () => enterExpression(),
    "ArrowFunctionExpression:exit": leave,
    FunctionDeclaration: ({ id }) => enterExpression(id?.name),
    "FunctionDeclaration:exit": leave,
    FunctionExpression: () => enterExpression(),
    "FunctionExpression:exit": leave,
    TaggedTemplateExpression: () => enterExpression(),
    "TaggedTemplateExpression:exit": leave,
    CallExpression: ({ callee }) =>
      enterExpression(callee.type === "Identifier" ? callee.name : undefined),
    "CallExpression:exit": leave,
    JSXAttribute: ({ name }) =>
      enterExpression(name.type === "JSXIdentifier" ? name.name : undefined),
    "JSXAttribute:exit": leave,
    VariableDeclarator: ({ id }) => enterExpression(id.type === "Identifier" ? id.name : undefined),
    "VariableDeclarator:exit": leave,
    Property: ({ key }) => enter(current.words, key.type === "Identifier" ? key.name : undefined),
    "Property:exit": leave,
    Literal: ({ value }) => {
      if (typeof value === "string") addWords(value);
    },
    TemplateElement: ({ value }) => addWords(value.cooked ?? ""),
  }).visit(program);
  return expressions;
}

type SourceFile = readonly [path: string, expressions: ReadonlyArray<ReadonlyArray<Word>>];

function undefinedColorClasses(
  theme: Awaited<ReturnType<typeof compileTheme>>,
  files: ReadonlyArray<SourceFile>,
) {
  return files.flatMap(([path, expressions]) =>
    expressions.flatMap((words) =>
      words
        .filter(({ text }) => theme.isColorClass(text) && !theme.isDefined(text))
        .filter(
          ({ inClassPosition }) =>
            inClassPosition || words.some(({ text }) => theme.isDefined(text)),
        )
        .map(({ text }) => `${path}: ${text}`),
    ),
  );
}

const mobileSource = NodeFS.globSync("src/**/*.{ts,tsx}", { cwd: mobileRoot })
  .filter((path) => !/\.test(?:-support)?\./.test(path))
  .map((path): SourceFile => [
    path,
    readExpressions(path, NodeFS.readFileSync(NodePath.join(mobileRoot, path), "utf8")),
  ]);

const PREFIXED = ["dark", "ios", "active", "ios:active"].map((prefix) => `${prefix}:bg-made-up/50`);

it.each<readonly [source: string, expected: ReadonlyArray<string>]>([
  [`<View className="flex-1 bg-made-up" />`, ["bg-made-up"]],
  [`<View className="${PREFIXED.join(" ")} active:bg-card/50" />`, PREFIXED],
  [`<Icon colorClassName="accent-made-up" />`, ["accent-made-up"]],
  [`<Icon tintColorClassName={String("accent-made-up")} />`, ["accent-made-up"]],
  [`<List contentContainerClassName={\`p-4 \${gap} bg-made-up\`} />`, ["bg-made-up"]],
  [`cn("border-made-up", active && "text-made-up")`, ["border-made-up", "text-made-up"]],
  [`const TONES = { up: "text-made-up", down: "text-danger-foreground" }`, ["text-made-up"]],
  [`const FIELD = "rounded-lg bg-made-up px-3"`, ["bg-made-up"]],
  [`function toneClassName() { return "bg-made-up"; }`, ["bg-made-up"]],
  [`const kind = "text-to-speech", type = "text/plain"`, []],
])("reports the undefined color classes of %s", async (source, expected) => {
  const theme = await compileTheme(themeTokens);
  const file: SourceFile = ["made-up.tsx", readExpressions("made-up.tsx", source)];
  expect(undefinedColorClasses(theme, [file])).toEqual(
    expected.map((name) => `made-up.tsx: ${name}`),
  );
});

it("gives each color class in the mobile source a theme token", async () => {
  expect(undefinedColorClasses(await compileTheme(themeTokens), mobileSource)).toEqual([]);
});

it("reports the source that uses a token after the theme drops it", async () => {
  const theme = await compileTheme(themeTokens.difference(new Set(["--color-chevron"])));
  expect(undefinedColorClasses(theme, mobileSource)).toContain(
    "src/components/ui/ListRow.tsx: accent-chevron",
  );
});
