#!/usr/bin/env node
// Deterministic, idempotent rewrite of T3 Code identifiers to CoCode.
// Rules live in cocode-rename.rules.json. Re-running on a clean tree is a no-op.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");
const RULES_PATH = path.join(SCRIPT_DIR, "cocode-rename.rules.json");

export function loadRules(rulesPath = RULES_PATH) {
  return JSON.parse(fs.readFileSync(rulesPath, "utf8"));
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

function compileForbidden(rules) {
  return rules.forbidden.map((entry) => ({
    ...entry,
    regex: new RegExp(entry.pattern, withGlobal(entry.flags)),
  }));
}

/** Replace preserved spans with tokens the replacement rules cannot match. */
export function maskPreserved(text, rules) {
  const compiled = compilePreserve(rules);
  const hits = [];
  for (const entry of compiled) {
    entry.regex.lastIndex = 0;
    for (const match of text.matchAll(entry.regex)) {
      const start = match.index ?? 0;
      hits.push({ start, end: start + match[0].length, text: match[0] });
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

export function rewriteText(text, rules = loadRules()) {
  const masked = maskPreserved(text, rules);
  let next = masked.text;
  for (const rule of rules.replacements) {
    next = applyReplacement(next, rule);
  }
  next = dedupeServerBin(next);
  return unmask(next, masked.slots);
}

function toPosix(relativePath) {
  return relativePath.split(path.sep).join("/");
}

function isExempt(relativePosix, rules) {
  return rules.exemptPaths.includes(relativePosix);
}

function hasSkippedSuffix(filePath, rules) {
  const lower = filePath.toLowerCase();
  return rules.skipPathSuffixes.some((suffix) => lower.endsWith(suffix));
}

function looksBinary(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(8192);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytes).includes(0);
  } finally {
    fs.closeSync(fd);
  }
}

export function walkFiles(root, rules) {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (rules.skipDirectoryNames.includes(entry.name)) continue;
        visit(path.join(directory, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      files.push(path.join(directory, entry.name));
    }
  };
  visit(root);
  return files;
}

function relativeOf(root, filePath) {
  return toPosix(path.relative(root, filePath));
}

export function rewriteTree(root, rules = loadRules()) {
  const changed = [];
  const renamed = [];
  for (const filePath of walkFiles(root, rules)) {
    const relative = relativeOf(root, filePath);
    if (isExempt(relative, rules) || hasSkippedSuffix(filePath, rules) || looksBinary(filePath)) {
      continue;
    }
    const original = fs.readFileSync(filePath, "utf8");
    const next = rewriteText(original, rules);
    if (next !== original) {
      fs.writeFileSync(filePath, next);
      changed.push(relative);
    }
  }

  const paths = [];
  const collect = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (rules.skipDirectoryNames.includes(entry.name) && entry.isDirectory()) continue;
      const full = path.join(directory, entry.name);
      paths.push(full);
      if (entry.isDirectory()) collect(full);
    }
  };
  collect(root);
  paths.sort((left, right) => right.split(path.sep).length - left.split(path.sep).length);

  for (const full of paths) {
    if (!fs.existsSync(full)) continue;
    const relative = relativeOf(root, full);
    if (isExempt(relative, rules) || relative.split("/").some((part) => rules.skipDirectoryNames.includes(part))) {
      continue;
    }
    const directory = path.dirname(full);
    const nextName = rewriteText(path.basename(full), rules);
    if (nextName === path.basename(full)) continue;
    const target = path.join(directory, nextName);
    if (fs.existsSync(target)) {
      throw new Error(`Rename collision: ${relative} -> ${relativeOf(root, target)}`);
    }
    fs.renameSync(full, target);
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

export function findViolations(root, rules = loadRules()) {
  const forbidden = compileForbidden(rules);
  const violations = [];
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
    const text = fs.readFileSync(filePath, "utf8");
    const spans = preservedSpans(text, rules);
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

  const directories = [];
  const collect = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (rules.skipDirectoryNames.includes(entry.name)) continue;
      const full = path.join(directory, entry.name);
      directories.push(full);
      collect(full);
    }
  };
  collect(root);
  for (const directory of directories) considerPath(relativeOf(root, directory));
  return violations;
}

function main() {
  const root = path.resolve(process.argv[2] ?? DEFAULT_ROOT);
  const rules = loadRules();
  const { changed, renamed } = rewriteTree(root, rules);
  process.stdout.write(
    `cocode-rename: ${changed.length} files rewritten, ${renamed.length} paths renamed\n`,
  );
  for (const entry of renamed) process.stdout.write(`  ${entry}\n`);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
