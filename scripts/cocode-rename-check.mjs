#!/usr/bin/env node
// Fails when a T3/t3code identifier remains outside the allow-list in
// scripts/cocode-rename.rules.json.

import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { findViolations, loadRules } from "./cocode-rename.mjs";

const root = NodePath.resolve(
  process.argv[2] ??
    NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), ".."),
);
const violations = findViolations(root, loadRules());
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
