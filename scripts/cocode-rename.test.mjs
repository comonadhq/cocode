import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { it } from "vite-plus/test";

import {
  findBoundedBlocks,
  findViolations,
  loadRules,
  rewriteText,
  rewriteTree,
} from "./cocode-rename.mjs";

const rules = loadRules();
const CHECK_SCRIPT = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "cocode-rename-check.mjs",
);
const VALID_CREDIT_BLOCK = [
  "<!-- upstream-credit -->",
  "Origin: T3 Code (https://github.com/pingdotgg/t3code).",
  "Legacy home `~/.t3` and `T3CODE_*` variables migrate automatically.",
  "<!-- /upstream-credit -->",
].join("\n");

function writeValidReadme(root) {
  NodeFS.writeFileSync(NodePath.join(root, "README.md"), `# CoCode\n\n${VALID_CREDIT_BLOCK}\n`);
}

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
    "const audioCppRelease = 't3-2026.11.30';",
    "const audioCppAsset = 'audio-t3-2026.11.30-espeak-ng-data.bin';",
    "const voiceClipRelease = 't3-2026.11.17';",
    "const voiceClipAsset = 'audio-t3-2026.11.17-voice-female-1.wav';",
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
  NodeAssert.match(once, /const audioCppRelease = 't3-2026\.11\.30'/);
  NodeAssert.match(once, /const audioCppAsset = 'audio-t3-2026\.11\.30-espeak-ng-data\.bin'/);
  NodeAssert.match(once, /const voiceClipRelease = 't3-2026\.11\.17'/);
  NodeAssert.match(once, /const voiceClipAsset = 'audio-t3-2026\.11\.17-voice-female-1\.wav'/);
});

it("renames files and is idempotent on a fixture tree", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    writeValidReadme(root);
    const gitPointer = NodePath.join(root, ".git");
    const gitPointerContents = "gitdir: /repos/cocode/.git/worktrees/t3-snapshot\n";
    NodeFS.writeFileSync(gitPointer, gitPointerContents);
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
    const cursorPatch = NodePath.join(root, "patches", "@cursor__sdk@1.5.5.patch");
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
    NodeAssert.equal(NodeFS.readFileSync(gitPointer, "utf8"), gitPointerContents);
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

it("[control:cocode-brand-wordmark] rejects the upstream T3 wordmark SVG path in fork mode and skips it in mirror mode", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    writeValidReadme(root);
    NodeFS.writeFileSync(
      NodePath.join(root, "wordmark.svg"),
      '<svg viewBox="15.5309 37 94.3941 56.96"><path d="M33.4509 93V47.56H15.5309V37"/></svg>\n',
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "drawable.xml"),
      '<path android:pathData="M33.4509,93V47.56H15.5309V37" />\n',
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "cocode.svg"),
      '<svg viewBox="0 0 32 32"><path d="M23 9A10 10 0 1 0 23 23"/><circle cx="18.5" cy="16" r="3"/></svg>\n',
    );
    NodeAssert.deepEqual(findViolations(root, rules), [
      "drawable.xml:1:25: upstream-t3-wordmark-svg: M33.4509,93V47.56H15.5309",
      "wordmark.svg:1:15: upstream-t3-wordmark-svg: 15.5309 37 94.3941 56.96",
      "wordmark.svg:1:50: upstream-t3-wordmark-svg: M33.4509 93V47.56H15.5309",
    ]);
    NodeAssert.deepEqual(findViolations(root, rules, { mode: "mirror" }), []);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects a discord reference", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    writeValidReadme(root);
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
    writeValidReadme(root);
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

it.each([
  ["allows one closed credit block", `# CoCode\n\n${VALID_CREDIT_BLOCK}\n`, 1, []],
  [
    "rejects zero credit blocks in fork mode",
    "# CoCode\n",
    0,
    [
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "too-few-blocks",
        detail: "found 0, expected at least 1",
      },
    ],
  ],
  [
    "rejects two credit blocks in fork mode",
    `${VALID_CREDIT_BLOCK}\n\n${VALID_CREDIT_BLOCK}\n`,
    2,
    [
      {
        path: "README.md",
        line: 6,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "too-many-blocks",
        detail: "found 2, allowed at most 1",
      },
    ],
  ],
  [
    "rejects an unclosed credit block start marker",
    "<!-- upstream-credit -->\nOrigin notes\n",
    0,
    [
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "unclosed-start",
        detail: "missing <!-- /upstream-credit -->",
      },
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "too-few-blocks",
        detail: "found 0, expected at least 1",
      },
    ],
  ],
  [
    "rejects a stray credit block end marker",
    `<!-- /upstream-credit -->\n${VALID_CREDIT_BLOCK}\n`,
    1,
    [
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "stray-end",
        detail: "<!-- /upstream-credit --> without matching <!-- upstream-credit -->",
      },
    ],
  ],
  [
    "rejects a nested credit block start marker",
    "<!-- upstream-credit -->\nfirst\n<!-- upstream-credit -->\nsecond\n<!-- /upstream-credit -->\n",
    0,
    [
      {
        path: "README.md",
        line: 3,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "nested-start",
        detail: "<!-- upstream-credit --> inside an open block",
      },
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "too-few-blocks",
        detail: "found 0, expected at least 1",
      },
    ],
  ],
  [
    "rejects an empty credit block",
    "<!-- upstream-credit -->\n   \n<!-- /upstream-credit -->\n",
    0,
    [
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "empty-block",
        detail: "<!-- upstream-credit --> block is empty",
      },
      {
        path: "README.md",
        line: 1,
        column: 1,
        ruleId: "readme-upstream-credit",
        kind: "too-few-blocks",
        detail: "found 0, expected at least 1",
      },
    ],
  ],
])("[control:readme-credit-bounded] %s", (_label, readme, spanCount, expectedViolations) => {
  const result = findBoundedBlocks(readme, "README.md", rules);
  NodeAssert.equal(result.spans.length, spanCount);
  NodeAssert.deepEqual(result.violations, expectedViolations);
});

it("allows T3 Code inside README.md credit block and rejects leaks outside it", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(NodePath.join(root, "README.md"), `# CoCode\n\n${VALID_CREDIT_BLOCK}\n`);
    NodeAssert.deepEqual(findViolations(root, rules), []);

    NodeFS.writeFileSync(NodePath.join(root, "README.md"), `# T3 Code\n\n${VALID_CREDIT_BLOCK}\n`);
    NodeAssert.deepEqual(findViolations(root, rules), [
      "README.md:1:3: t3-space-code: T3 Code",
      "README.md:1:3: bare-T3: T3",
    ]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("fails when README.md is missing in fork mode and passes in mirror mode", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(NodePath.join(root, "note.md"), "CoCode\n");
    NodeAssert.deepEqual(findViolations(root, rules), [
      "README.md:1:1: readme-upstream-credit: missing-file (expected at least 1 bounded block(s))",
    ]);
    NodeAssert.deepEqual(findViolations(root, rules, { mode: "mirror" }), []);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("skips fork-only rules in mirror mode while flagging upstream identifiers", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(NodePath.join(root, "README.md"), "# CoCode\n");
    NodeFS.writeFileSync(
      NodePath.join(root, "community.md"),
      "https://discord.gg/cocode\nnpx cocode serve\n",
    );
    NodeFS.writeFileSync(NodePath.join(root, "leak.md"), "T3 Code and @t3tools/shared\n");
    NodeAssert.deepEqual(findViolations(root, rules, { mode: "mirror" }), [
      "leak.md:1:13: scope: @t3tools/",
      "leak.md:1:1: t3-space-code: T3 Code",
      "leak.md:1:14: t3tools: t3tools",
      "leak.md:1:1: bare-T3: T3",
    ]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("preserves the README.md credit block idempotently in rewriteTree while rewriting outside it", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(
      NodePath.join(root, "README.md"),
      `# T3 Code\n\nRun T3 Code from ~/.t3.\n\n${VALID_CREDIT_BLOCK}\n`,
    );
    const first = rewriteTree(root, rules);
    NodeAssert.deepEqual(first, { changed: ["README.md"], renamed: [] });
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(root, "README.md"), "utf8"),
      `# CoCode\n\nRun CoCode from ~/.cocode.\n\n${VALID_CREDIT_BLOCK}\n`,
    );
    NodeAssert.deepEqual(rewriteTree(root, rules), { changed: [], renamed: [] });
    NodeAssert.deepEqual(findViolations(root, rules), []);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("cocode-rename-check CLI accepts --mirror in either position and exits 2 on invalid arguments", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-rename-"));
  try {
    NodeFS.writeFileSync(
      NodePath.join(root, "community.md"),
      "https://discord.gg/cocode\nnpx cocode serve\n",
    );

    const flagFirst = NodeChildProcess.spawnSync(
      process.execPath,
      [CHECK_SCRIPT, "--mirror", root],
      {
        encoding: "utf8",
      },
    );
    NodeAssert.deepEqual(
      { status: flagFirst.status, stdout: flagFirst.stdout, stderr: flagFirst.stderr },
      { status: 0, stdout: "cocode-rename-check: clean\n", stderr: "" },
    );

    const dirFirst = NodeChildProcess.spawnSync(
      process.execPath,
      [CHECK_SCRIPT, root, "--mirror"],
      {
        encoding: "utf8",
      },
    );
    NodeAssert.deepEqual(
      { status: dirFirst.status, stdout: dirFirst.stdout, stderr: dirFirst.stderr },
      { status: 0, stdout: "cocode-rename-check: clean\n", stderr: "" },
    );

    const unknownFlag = NodeChildProcess.spawnSync(process.execPath, [CHECK_SCRIPT, "--unknown"], {
      encoding: "utf8",
    });
    NodeAssert.deepEqual(
      { status: unknownFlag.status, stdout: unknownFlag.stdout, stderr: unknownFlag.stderr },
      { status: 2, stdout: "", stderr: "cocode-rename-check: unknown option: --unknown\n" },
    );

    const extraArg = NodeChildProcess.spawnSync(process.execPath, [CHECK_SCRIPT, root, root], {
      encoding: "utf8",
    });
    NodeAssert.deepEqual(
      { status: extraArg.status, stdout: extraArg.stdout, stderr: extraArg.stderr },
      { status: 2, stdout: "", stderr: `cocode-rename-check: unexpected argument: ${root}\n` },
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
