import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "vite-plus/test";

import { findUnpinnedUses } from "./action-pins-check.mjs";

const SHA = "d23441a48e516b6c34aea4fa41551a30e30af803";
const PATH = ".github/workflows/x.yml";
const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");

it("[control:ci-pins-lint] the CI Lint job fails a workflow that names a tag ref", () => {
  const ci = NodeFS.readFileSync(NodePath.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
  const lintJob = /^ {2}lint:\n([\s\S]*?)^ {2}\S/m.exec(ci)?.[1] ?? "";
  const script = /^\s+run: node (scripts\/action-pins-check\.mjs)$/m.exec(lintJob)?.[1];
  NodeAssert.equal(script, "scripts/action-pins-check.mjs", "Lint runs no action pin check");

  const fixture = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "action-pins-"));
  try {
    NodeFS.mkdirSync(NodePath.join(fixture, "scripts"));
    NodeFS.mkdirSync(NodePath.join(fixture, ".github/workflows"), { recursive: true });
    NodeFS.copyFileSync(NodePath.join(REPO_ROOT, script), NodePath.join(fixture, script));
    NodeFS.writeFileSync(NodePath.join(fixture, PATH), "steps:\n  - uses: actions/checkout@v6\n");
    const run = NodeChildProcess.spawnSync(process.execPath, [script], {
      cwd: fixture,
      encoding: "utf8",
    });
    NodeAssert.deepEqual(
      { status: run.status, stderr: run.stderr },
      {
        status: 1,
        stderr:
          "action-pins-check: 1 remote uses: ref(s) not pinned as <40-hex sha> # <version>\n" +
          `${PATH}:2: actions/checkout@v6\n`,
      },
    );
  } finally {
    NodeFS.rmSync(fixture, { recursive: true, force: true });
  }
});

it.each([
  ["a tag ref", "      - uses: actions/checkout@v6", "actions/checkout@v6"],
  [
    "a commit without its version comment",
    `        uses: actions/checkout@${SHA}`,
    `actions/checkout@${SHA}`,
  ],
  [
    "a 39-character ref",
    `        uses: actions/checkout@${SHA.slice(1)} # v6`,
    `actions/checkout@${SHA.slice(1)} # v6`,
  ],
  ["a commit with its version comment", `        uses: actions/checkout@${SHA} # v6`, undefined],
  ["a local action", "        uses: ./.github/actions/setup-ci-deps", undefined],
  ["a key that only ends in uses", "  statuses: write", undefined],
])("[control:ci-pins-parser] reads %s", (_case, line, ref) => {
  NodeAssert.deepEqual(
    findUnpinnedUses([{ path: PATH, text: `steps:\n${line}\n` }]),
    ref === undefined ? [] : [{ path: PATH, line: 2, ref }],
  );
});
