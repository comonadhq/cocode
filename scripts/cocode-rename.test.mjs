import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "vite-plus/test";

import { findViolations, loadRules, rewriteText, rewriteTree } from "./cocode-rename.mjs";

const rules = loadRules();

it("rewrites identifiers and keeps the allow-listed exceptions", () => {
  const source = [
    'import "@t3tools/shared/brand";',
    "const home = process.env.T3CODE_HOME ?? join(os.homedir(), '.t3');",
    "export class T3ProjectFileLoader {}",
    "export function useT3Connect() {}",
    "const file = 't3.json';",
    "const bin = 't3';",
    "const kebab = 't3-code';",
    "const snake = 't3_code_runtime';",
    "const title = 'T3 Code';",
    "const pascal = 'T3Code';",
    "const plugin = 'oxlint-plugin-t3code';",
    "const host = 'https://app.t3.codes';",
    "const guard = \"github.repository == 'pingdotgg/t3code'\";",
    "const remote = 'https://github.com/pingdotgg/t3code.git';",
    "const ssh = 'ssh://git@github.com:22/pingdotgg/t3code.git';",
    "const issue = 'https://github.com/pingdotgg/t3code/pull/1';",
    "const copy = 'Copyright (c) 2026 T3 Tools Inc.';",
    "const packed = 'react-native-screens-5.0.0-t3.43.tgz';",
    "const packedNext = 'react-native-screens-5.0.0-t3.45.tgz';",
    "const screensBranch = 't3-v5.0.0-t3.45';",
    "const screensMeta = 't3-fork.json pack:t3 t3Fork t3-screens-fork';",
    "const ghostty = 't3code/custom-io-ordered-feed';",
    "const pty = 't3_write_pty';",
    "const integrity = 'sha512-YlvmT3DwXa4jxZnQc==';",
    "const extensions = 'sha256-+v8ntounVLrYFu5whiqOiF5wsCM8sIM8cT3HaXVONag=';",
    '"bin": { "cocode": "./dist/bin.mjs", "t3": "./dist/bin.mjs" }',
    "await run(`${source}\\nt3McpExtension(pi)`);",
    'const tsv = "Apples green\\t3\\t";',
    'const win = "C:\\\\Users\\\\me\\\\t3";',
  ].join("\n");

  const once = rewriteText(source, rules);
  const twice = rewriteText(once, rules);
  NodeAssert.equal(twice, once);
  NodeAssert.match(once, /@cocode\/shared\/brand/);
  NodeAssert.match(once, /COCODE_HOME/);
  NodeAssert.match(once, /join\(os\.homedir\(\), '\.cocode'\)/);
  NodeAssert.match(once, /class CoCodeProjectFileLoader/);
  NodeAssert.match(once, /function useCoCodeConnect/);
  NodeAssert.match(once, /'cocode\.json'/);
  NodeAssert.match(once, /const bin = 'cocode'/);
  NodeAssert.match(once, /const kebab = 'cocode'/);
  NodeAssert.match(once, /cocode_runtime/);
  NodeAssert.match(once, /const title = 'CoCode'/);
  NodeAssert.match(once, /const pascal = 'CoCode'/);
  NodeAssert.match(once, /oxlint-plugin-cocode/);
  NodeAssert.match(once, /https:\/\/code\.comonad\.co\.uk/);
  NodeAssert.match(once, /github\.repository == 'pingdotgg\/t3code'/);
  NodeAssert.match(once, /https:\/\/github\.com\/pingdotgg\/t3code\.git/);
  NodeAssert.match(once, /ssh:\/\/git@github.com:22\/pingdotgg\/t3code\.git/);
  NodeAssert.match(once, /https:\/\/github\.com\/pingdotgg\/cocode\/pull\/1/);
  NodeAssert.match(once, /Copyright \(c\) 2026 T3 Tools Inc\./);
  NodeAssert.match(once, /react-native-screens-5\.0\.0-t3\.43\.tgz/);
  NodeAssert.match(once, /react-native-screens-5\.0\.0-t3\.45\.tgz/);
  NodeAssert.match(once, /t3-v5\.0\.0-t3\.45/);
  NodeAssert.match(once, /t3-fork\.json pack:t3 t3Fork t3-screens-fork/);
  NodeAssert.match(once, /t3code\/custom-io-ordered-feed/);
  NodeAssert.match(once, /const pty = 't3_write_pty'/);
  NodeAssert.match(once, /sha512-YlvmT3DwXa4jxZnQc==/);
  NodeAssert.match(once, /sha256-\+v8ntounVLrYFu5whiqOiF5wsCM8sIM8cT3HaXVONag=/);
  NodeAssert.equal(once.includes("@t3tools"), false);
  NodeAssert.equal(once.includes("T3CODE_"), false);
  NodeAssert.match(once, /"cocode": "\.\/dist\/bin\.mjs" \}/);
  NodeAssert.equal(once.match(/"cocode": "\.\/dist\/bin\.mjs"/g)?.length, 1);
  NodeAssert.match(once, /\\ncocodeMcpExtension\(pi\)/);
  NodeAssert.equal(once.includes("t3McpExtension"), false);
  NodeAssert.match(once, /"Apples green\\t3\\t"/);
  NodeAssert.match(once, /"C:\\\\Users\\\\me\\\\cocode"/);
});

it("renames files and is idempotent on a fixture tree", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(
      NodePath.join(root, "LICENSE"),
      "Copyright (c) 2026 T3 Tools Inc.\nT3 Code\n",
    );
    NodeFS.mkdirSync(NodePath.join(root, "oxlint-plugin-t3code"));
    NodeFS.writeFileSync(
      NodePath.join(root, "oxlint-plugin-t3code", "T3Wordmark.ts"),
      'export const name = "t3";\n',
    );
    NodeFS.writeFileSync(NodePath.join(root, "t3.json"), '{ "bin": "t3" }\n');
    NodeFS.mkdirSync(NodePath.join(root, "patches"));
    const cursorPatch = NodePath.join(root, "patches", "@cursor__sdk@1.5.2.patch");
    NodeFS.writeFileSync(cursorPatch, "-const t3=false;\n+const t3=options.enabled;\n");
    NodeFS.mkdirSync(NodePath.join(root, ".repos", "effect"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(root, ".repos", "effect", "keep.ts"),
      'export const id = "t3code";\n',
    );
    for (const directory of [".cocode", "Pods"]) {
      NodeFS.mkdirSync(NodePath.join(root, directory));
      NodeFS.writeFileSync(NodePath.join(root, directory, "cache.txt"), "T3 Code\n");
    }

    const first = rewriteTree(root, rules);
    NodeAssert.equal(
      NodeFS.readFileSync(cursorPatch, "utf8"),
      "-const t3=false;\n+const t3=options.enabled;\n",
    );
    NodeAssert.equal(first.changed.length > 0, true);
    NodeAssert.equal(
      NodeFS.existsSync(NodePath.join(root, "oxlint-plugin-cocode", "CoCodeWordmark.ts")),
      true,
    );
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(root, "cocode.json")), true);
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(root, "LICENSE"), "utf8").includes("T3 Code"),
      true,
    );
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(root, ".repos", "effect", "keep.ts"), "utf8").includes(
        "t3code",
      ),
      true,
    );
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(root, "oxlint-plugin-cocode", "CoCodeWordmark.ts"), "utf8"),
      'export const name = "cocode";\n',
    );
    for (const directory of [".cocode", "Pods"]) {
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(root, directory, "cache.txt"), "utf8"),
        "T3 Code\n",
      );
    }

    const second = rewriteTree(root, rules);
    NodeAssert.deepEqual(second, { changed: [], renamed: [] });
    NodeAssert.deepEqual(findViolations(root, rules), []);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects a discord reference", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(NodePath.join(root, "note.md"), "https://discord.gg/cocode\n");
    const violations = findViolations(root, rules);
    NodeAssert.equal(
      violations.some((violation) => violation.includes("discord")),
      true,
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects commands that run the unscoped cocode npm package", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(
      NodePath.join(root, "bad.md"),
      [
        "npx cocode triage",
        "pnpm dlx cocode@0.1.2 serve",
        "bunx --bun cocode",
        "bun x cocode",
        "npx -p cocode cocode serve",
        "npm install --global --prefix '/opt/node' cocode@0.1.2",
        "pnpm add -g cocode@1.2.3",
        "yarn global add cocode",
        "npm view cocode version",
        'spawn("npx", ["cocode@latest", "serve"])',
        "`${runner} cocode@${version}`",
        "deno run npm:cocode",
      ].join("\n"),
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "good.md"),
      [
        "npx @comonad/cocode triage",
        "npx --package=@comonad/cocode cocode serve",
        "npm install --global @comonad/cocode@0.1.2",
        "Run npm install, then cocode starts.",
        "`${runner} @comonad/cocode@${version}`",
        "Status: installed · cocode@0.1.2",
        "expect(output).toContain(`cocode@${version}`);",
        'GIT_AUTHOR_EMAIL: "cocode@users.noreply.github.com",',
        "cocode triage",
        "pnpm exec cocode serve",
        "/home/me/.npm/_npx/abc/node_modules/cocode/dist/bin.mjs",
      ].join("\n"),
    );
    NodeAssert.deepEqual(findViolations(root, rules), [
      "bad.md:1:1: unscoped-npm-run: npx cocode",
      "bad.md:2:1: unscoped-npm-run: pnpm dlx cocode",
      "bad.md:3:1: unscoped-npm-run: bunx --bun cocode",
      "bad.md:4:1: unscoped-npm-run: bun x cocode",
      "bad.md:5:1: unscoped-npm-run: npx -p cocode",
      "bad.md:6:1: unscoped-npm-install: npm install --global --prefix '/opt/node' cocode",
      "bad.md:7:1: unscoped-npm-install: pnpm add -g cocode",
      "bad.md:8:1: unscoped-npm-install: yarn global add cocode",
      "bad.md:9:1: unscoped-npm-install: npm view cocode",
      'bad.md:10:15: unscoped-npm-spec: "cocode@latest"',
      "bad.md:11:2: unscoped-npm-spec: ${runner} cocode@",
      "bad.md:12:10: unscoped-npm-spec: npm:cocode",
    ]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
