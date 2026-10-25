import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { findViolations, loadRules, rewriteText, rewriteTree } from "./cocode-rename.mjs";

const rules = loadRules();

test("rewrites identifiers and keeps the allow-listed exceptions", () => {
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
    "const issue = 'https://github.com/pingdotgg/t3code/pull/1';",
    "const copy = 'Copyright (c) 2026 T3 Tools Inc.';",
    "const packed = 'react-native-screens-5.0.0-t3.43.tgz';",
    "const ghostty = 't3code/custom-io-ordered-feed';",
    '"bin": { "cocode": "./dist/bin.mjs", "t3": "./dist/bin.mjs" }',
  ].join("\n");

  const once = rewriteText(source, rules);
  const twice = rewriteText(once, rules);
  assert.equal(twice, once);
  assert.match(once, /@cocode\/shared\/brand/);
  assert.match(once, /COCODE_HOME/);
  assert.match(once, /join\(os\.homedir\(\), '\.cocode'\)/);
  assert.match(once, /class CoCodeProjectFileLoader/);
  assert.match(once, /function useCoCodeConnect/);
  assert.match(once, /'cocode\.json'/);
  assert.match(once, /const bin = 'cocode'/);
  assert.match(once, /const kebab = 'cocode'/);
  assert.match(once, /cocode_runtime/);
  assert.match(once, /const title = 'CoCode'/);
  assert.match(once, /const pascal = 'CoCode'/);
  assert.match(once, /oxlint-plugin-cocode/);
  assert.match(once, /https:\/\/code\.comonad\.co\.uk/);
  assert.match(once, /github\.repository == 'pingdotgg\/t3code'/);
  assert.match(once, /https:\/\/github\.com\/pingdotgg\/t3code\.git/);
  assert.match(once, /https:\/\/github\.com\/pingdotgg\/cocode\/pull\/1/);
  assert.match(once, /Copyright \(c\) 2026 T3 Tools Inc\./);
  assert.match(once, /react-native-screens-5\.0\.0-t3\.43\.tgz/);
  assert.match(once, /t3code\/custom-io-ordered-feed/);
  assert.equal(once.includes("@t3tools"), false);
  assert.equal(once.includes("T3CODE_"), false);
  assert.match(once, /"cocode": "\.\/dist\/bin\.mjs" \}/);
  assert.equal(once.match(/"cocode": "\.\/dist\/bin\.mjs"/g)?.length, 1);
});

test("renames files and is idempotent on a fixture tree", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cocode-rename-"));
  try {
    fs.writeFileSync(path.join(root, "LICENSE"), "Copyright (c) 2026 T3 Tools Inc.\nT3 Code\n");
    fs.mkdirSync(path.join(root, "oxlint-plugin-t3code"));
    fs.writeFileSync(
      path.join(root, "oxlint-plugin-t3code", "T3Wordmark.ts"),
      'export const name = "t3";\n',
    );
    fs.writeFileSync(path.join(root, "t3.json"), '{ "bin": "t3" }\n');
    fs.mkdirSync(path.join(root, ".repos", "effect"), { recursive: true });
    fs.writeFileSync(path.join(root, ".repos", "effect", "keep.ts"), 'export const id = "t3code";\n');

    const first = rewriteTree(root, rules);
    assert.equal(first.changed.length > 0, true);
    assert.equal(fs.existsSync(path.join(root, "oxlint-plugin-cocode", "CoCodeWordmark.ts")), true);
    assert.equal(fs.existsSync(path.join(root, "cocode.json")), true);
    assert.equal(fs.readFileSync(path.join(root, "LICENSE"), "utf8").includes("T3 Code"), true);
    assert.equal(
      fs.readFileSync(path.join(root, ".repos", "effect", "keep.ts"), "utf8").includes("t3code"),
      true,
    );
    assert.equal(
      fs.readFileSync(path.join(root, "oxlint-plugin-cocode", "CoCodeWordmark.ts"), "utf8"),
      'export const name = "cocode";\n',
    );

    const second = rewriteTree(root, rules);
    assert.deepEqual(second, { changed: [], renamed: [] });
    assert.deepEqual(findViolations(root, rules), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
