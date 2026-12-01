#!/usr/bin/env node
// Fails when a T3/t3code identifier remains outside the allow-list in
// scripts/cocode-rename.rules.json.

import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { findViolations, loadRules } from "./cocode-rename.mjs";

const DEFAULT_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

function parseArgs(argv) {
  let mode = "fork";
  let targetDir;
  for (const arg of argv) {
    if (arg === "--mirror") {
      mode = "mirror";
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`cocode-rename-check: unknown option: ${arg}\n`);
      process.exit(2);
    }
    if (targetDir !== undefined) {
      process.stderr.write(`cocode-rename-check: unexpected argument: ${arg}\n`);
      process.exit(2);
    }
    targetDir = arg;
  }
  return { root: NodePath.resolve(targetDir ?? DEFAULT_ROOT), mode };
}

const { root, mode } = parseArgs(process.argv.slice(2));
const violations = findViolations(root, loadRules(), { mode });
if (violations.length === 0) {
  process.stdout.write("cocode-rename-check: clean\n");
  process.exit(0);
}

const shown = violations.slice(0, 80);
process.stderr.write(`cocode-rename-check: ${violations.length} violation(s)\n`);
for (const violation of shown) process.stderr.write(`${violation}\n`);
if (violations.length > shown.length) {
  process.stderr.write(`… ${violations.length - shown.length} more\n`);
}
process.exit(1);
