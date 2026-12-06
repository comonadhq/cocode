#!/usr/bin/env node
// Deterministic, idempotent rewrite of T3 Code identifiers to CoCode.
// Rules live in cocode-rename.rules.json. Re-running on a clean tree is a no-op.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const SCRIPT_DIR = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const DEFAULT_ROOT = NodePath.resolve(SCRIPT_DIR, "..");
const RULES_PATH = NodePath.join(SCRIPT_DIR, "cocode-rename.rules.json");

export function loadRules(rulesPath = RULES_PATH) {
  return JSON.parse(NodeFS.readFileSync(rulesPath, "utf8"));
}

function compilePreserve(rules) {
  return rules.preserve.map((entry) => ({
    ...entry,
    regex: new RegExp(entry.pattern, "g"),
  }));
}

function withGlobal(flags) {
  const value = flags ?? "";
  return value.includes("g") ? value : `${value}g`;
}

function resolveMode(options) {
  const mode = options?.mode ?? "fork";
  if (mode !== "fork" && mode !== "mirror") {
    throw new Error(`Unknown rename check mode: ${mode}`);
  }
  return mode;
}

function compileForbidden(rules, mode = "fork") {
  return rules.forbidden
    .filter((entry) => !(mode === "mirror" && entry.scope === "fork-only"))
    .map((entry) => ({
      ...entry,
      regex: new RegExp(entry.pattern, withGlobal(entry.flags)),
    }));
}

export function findBoundedBlocks(text, relativePath, rules = loadRules(), options = {}) {
  const mode = resolveMode(options);
  const spans = [];
  const violations = [];
  if (!relativePath) return { spans, violations };

  const entries = (rules.boundedBlocks ?? []).filter((entry) => entry.path === relativePath);
  for (const entry of entries) {
    if (!entry.start || !entry.end) {
      throw new Error(`Invalid bounded block rule ${entry.id}: start and end must be non-empty`);
    }
    const ruleSpans = [];
    let cursor = 0;
    let openStart = null;
    let hasNestedStart = false;

    while (cursor <= text.length) {
      const nextStart = text.indexOf(entry.start, cursor);
      const nextEnd = text.indexOf(entry.end, cursor);
      if (nextStart === -1 && nextEnd === -1) break;

      const isStart =
        nextStart !== -1 &&
        (nextEnd === -1 || nextStart < nextEnd || (nextStart === nextEnd && openStart === null));

      if (isStart) {
        if (openStart !== null) {
          const { line, column } = lineColumn(text, nextStart);
          violations.push({
            path: relativePath,
            line,
            column,
            ruleId: entry.id,
            kind: "nested-start",
            detail: `${entry.start} inside an open block`,
          });
          hasNestedStart = true;
        } else {
          openStart = nextStart;
          hasNestedStart = false;
        }
        cursor = nextStart + entry.start.length;
      } else {
        if (openStart === null) {
          const { line, column } = lineColumn(text, nextEnd);
          violations.push({
            path: relativePath,
            line,
            column,
            ruleId: entry.id,
            kind: "stray-end",
            detail: `${entry.end} without matching ${entry.start}`,
          });
        } else {
          const inner = text.slice(openStart + entry.start.length, nextEnd);
          if (inner.trim().length === 0) {
            const { line, column } = lineColumn(text, openStart);
            violations.push({
              path: relativePath,
              line,
              column,
              ruleId: entry.id,
              kind: "empty-block",
              detail: `${entry.start} block is empty`,
            });
          } else if (!hasNestedStart) {
            const span = [openStart, nextEnd + entry.end.length];
            ruleSpans.push(span);
            spans.push(span);
          }
          openStart = null;
          hasNestedStart = false;
        }
        cursor = nextEnd + entry.end.length;
      }
    }

    if (openStart !== null) {
      const { line, column } = lineColumn(text, openStart);
      violations.push({
        path: relativePath,
        line,
        column,
        ruleId: entry.id,
        kind: "unclosed-start",
        detail: `missing ${entry.end}`,
      });
    }

    const validCount = ruleSpans.length;
    if (mode !== "mirror" && validCount < entry.minCount) {
      violations.push({
        path: relativePath,
        line: 1,
        column: 1,
        ruleId: entry.id,
        kind: "too-few-blocks",
        detail: `found ${validCount}, expected at least ${entry.minCount}`,
      });
    }
    if (validCount > entry.maxCount) {
      const overflowStart = ruleSpans[entry.maxCount]?.[0] ?? 0;
      const { line, column } = lineColumn(text, overflowStart);
      violations.push({
        path: relativePath,
        line,
        column,
        ruleId: entry.id,
        kind: "too-many-blocks",
        detail: `found ${validCount}, allowed at most ${entry.maxCount}`,
      });
    }
  }

  return { spans, violations };
}

function formatBoundedViolation(violation) {
  return `${violation.path}:${violation.line}:${violation.column}: ${violation.ruleId}: ${violation.kind} (${violation.detail})`;
}

/** Replace preserved spans with tokens the replacement rules cannot match. */
export function maskPreserved(text, rules, relativePath = undefined) {
  const compiled = compilePreserve(rules);
  const hits = [];
  for (const entry of compiled) {
    entry.regex.lastIndex = 0;
    for (const match of text.matchAll(entry.regex)) {
      const start = match.index ?? 0;
      hits.push({ start, end: start + match[0].length, text: match[0] });
    }
  }
  if (relativePath) {
    const { spans } = findBoundedBlocks(text, relativePath, rules, { mode: "mirror" });
    for (const [start, end] of spans) {
      hits.push({ start, end, text: text.slice(start, end) });
    }
  }
  hits.sort((left, right) => left.start - right.start || right.end - left.end);
  const slots = [];
  let cursor = 0;
  let out = "";
  for (const hit of hits) {
    if (hit.start < cursor) continue;
    out += text.slice(cursor, hit.start);
    slots.push(hit.text);
    out += `\u0000P${slots.length - 1}\u0000`;
    cursor = hit.end;
  }
  out += text.slice(cursor);
  return { text: out, slots };
}

function unmask(text, slots) {
  return text.replace(/\u0000P(\d+)\u0000/g, (_match, index) => slots[Number(index)] ?? "");
}

function applyReplacement(text, rule) {
  if (rule.kind === "literal") {
    return text.includes(rule.from) ? text.split(rule.from).join(rule.to) : text;
  }
  if (rule.kind === "regex") {
    return text.replace(new RegExp(rule.pattern, "g"), rule.to);
  }
  throw new Error(`Unknown replacement kind: ${rule.kind}`);
}

function dedupeServerBin(text) {
  return text.replace(
    /"cocode": "\.\/dist\/bin\.mjs",(?:\r?\n[ \t]*|[ \t]*)"cocode": "\.\/dist\/bin\.mjs"/g,
    '"cocode": "./dist/bin.mjs"',
  );
}

export function rewriteText(text, rules = loadRules(), relativePath = undefined) {
  const masked = maskPreserved(text, rules, relativePath);
  let next = masked.text;
  for (const rule of rules.replacements) {
    next = applyReplacement(next, rule);
  }
  next = dedupeServerBin(next);
  return unmask(next, masked.slots);
}

function toPosix(relativePath) {
  return relativePath.split(NodePath.sep).join("/");
}

function isExempt(relativePosix, rules) {
  return rules.exemptPaths.includes(relativePosix);
}

function hasSkippedSuffix(filePath, rules) {
  const lower = filePath.toLowerCase();
  return rules.skipPathSuffixes.some((suffix) => lower.endsWith(suffix));
}

function looksBinary(filePath) {
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(8192);
    const bytes = NodeFS.readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytes).includes(0);
  } finally {
    NodeFS.closeSync(fd);
  }
}

export function walkFiles(root, rules) {
  const files = [];
  const visit = (directory) => {
    for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (rules.skipDirectoryNames.includes(entry.name)) continue;
        visit(NodePath.join(directory, entry.name));
        continue;
      }
      if (!entry.isFile() || entry.name === ".git") continue;
      files.push(NodePath.join(directory, entry.name));
    }
  };
  visit(root);
  return files;
}

function relativeOf(root, filePath) {
  return toPosix(NodePath.relative(root, filePath));
}

export function rewriteTree(root, rules = loadRules()) {
  const changed = [];
  const renamed = [];
  for (const filePath of walkFiles(root, rules)) {
    const relative = relativeOf(root, filePath);
    if (isExempt(relative, rules) || hasSkippedSuffix(filePath, rules) || looksBinary(filePath)) {
      continue;
    }
    const original = NodeFS.readFileSync(filePath, "utf8");
    const next = rewriteText(original, rules, relative);
    if (next !== original) {
      NodeFS.writeFileSync(filePath, next);
      changed.push(relative);
    }
  }

  const paths = [];
  const collect = (directory) => {
    for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (rules.skipDirectoryNames.includes(entry.name) && entry.isDirectory()) continue;
      const full = NodePath.join(directory, entry.name);
      paths.push(full);
      if (entry.isDirectory()) collect(full);
    }
  };
  collect(root);
  paths.sort((left, right) => right.split(NodePath.sep).length - left.split(NodePath.sep).length);

  for (const full of paths) {
    if (!NodeFS.existsSync(full)) continue;
    const relative = relativeOf(root, full);
    if (
      isExempt(relative, rules) ||
      relative.split("/").some((part) => rules.skipDirectoryNames.includes(part))
    ) {
      continue;
    }
    const directory = NodePath.dirname(full);
    const nextName = rewriteText(NodePath.basename(full), rules);
    if (nextName === NodePath.basename(full)) continue;
    const target = NodePath.join(directory, nextName);
    if (NodeFS.existsSync(target)) {
      throw new Error(`Rename collision: ${relative} -> ${relativeOf(root, target)}`);
    }
    NodeFS.renameSync(full, target);
    renamed.push(`${relative} -> ${relativeOf(root, target)}`);
  }

  return { changed, renamed };
}

function lineColumn(text, index) {
  let line = 1;
  let column = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function preservedSpans(text, rules) {
  const compiled = compilePreserve(rules);
  const spans = [];
  for (const entry of compiled) {
    entry.regex.lastIndex = 0;
    for (const match of text.matchAll(entry.regex)) {
      const start = match.index ?? 0;
      spans.push([start, start + match[0].length]);
    }
  }
  return spans;
}

function insideSpan(index, length, spans) {
  const end = index + length;
  return spans.some(([start, stop]) => index >= start && end <= stop);
}

export function findViolations(root, rules = loadRules(), options = {}) {
  const mode = resolveMode(options);
  const forbidden = compileForbidden(rules, mode);
  const violations = [];
  const seenFiles = new Set();
  const considerPath = (relative) => {
    if (isExempt(relative, rules)) return;
    if (relative.split("/").some((part) => rules.skipDirectoryNames.includes(part))) return;
    const rewritten = relative
      .split("/")
      .map((segment) => rewriteText(segment, rules))
      .join("/");
    if (rewritten !== relative) {
      violations.push(`${relative}: path would rename to ${rewritten}`);
    }
    const spans = preservedSpans(relative, rules);
    for (const rule of forbidden) {
      rule.regex.lastIndex = 0;
      for (const match of relative.matchAll(rule.regex)) {
        const index = match.index ?? 0;
        if (insideSpan(index, match[0].length, spans)) continue;
        violations.push(`${relative}: forbidden ${rule.id} in path`);
      }
    }
  };

  for (const filePath of walkFiles(root, rules)) {
    const relative = relativeOf(root, filePath);
    considerPath(relative);
    if (isExempt(relative, rules) || hasSkippedSuffix(filePath, rules) || looksBinary(filePath)) {
      continue;
    }
    seenFiles.add(relative);
    const text = NodeFS.readFileSync(filePath, "utf8");
    const bounded = findBoundedBlocks(text, relative, rules, { mode });
    violations.push(...bounded.violations.map(formatBoundedViolation));
    const spans = [...preservedSpans(text, rules), ...bounded.spans];
    for (const rule of forbidden) {
      rule.regex.lastIndex = 0;
      for (const match of text.matchAll(rule.regex)) {
        const index = match.index ?? 0;
        if (insideSpan(index, match[0].length, spans)) continue;
        const { line, column } = lineColumn(text, index);
        violations.push(`${relative}:${line}:${column}: ${rule.id}: ${match[0]}`);
      }
    }
  }

  if (mode !== "mirror") {
    for (const entry of rules.boundedBlocks ?? []) {
      if (entry.minCount > 0 && !seenFiles.has(entry.path)) {
        violations.push(
          `${entry.path}:1:1: ${entry.id}: missing-file (expected at least ${entry.minCount} bounded block(s))`,
        );
      }
    }
  }

  const directories = [];
  const collect = (directory) => {
    for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (rules.skipDirectoryNames.includes(entry.name)) continue;
      const full = NodePath.join(directory, entry.name);
      directories.push(full);
      collect(full);
    }
  };
  collect(root);
  for (const directory of directories) considerPath(relativeOf(root, directory));
  return violations;
}

function main() {
  const root = NodePath.resolve(process.argv[2] ?? DEFAULT_ROOT);
  const rules = loadRules();
  const { changed, renamed } = rewriteTree(root, rules);
  process.stdout.write(
    `cocode-rename: ${changed.length} files rewritten, ${renamed.length} paths renamed\n`,
  );
  for (const entry of renamed) process.stdout.write(`  ${entry}\n`);
}

const invokedPath = process.argv[1] ? NodePath.resolve(process.argv[1]) : "";
if (invokedPath === NodeURL.fileURLToPath(import.meta.url)) {
  main();
}
