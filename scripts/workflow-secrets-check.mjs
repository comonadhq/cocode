#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const DEFAULT_WORKFLOW_SECRETS_POLICY = Object.freeze({
  allowedEnvironments: Object.freeze(["production", "testflight"]),
  untrustedTriggers: Object.freeze([
    "pull_request",
    "pull_request_target",
    "pull_request_review",
    "pull_request_review_comment",
    "issue_comment",
    "workflow_run",
    "issues",
    "discussion",
    "discussion_comment",
  ]),
  allowedSecrets: Object.freeze(["GITHUB_TOKEN"]),
});

const BLOCK_SCALAR_HEADER = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;
const SEQ_BLOCK_SCALAR = /^([ ]*)-\s+[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;
const SEQ_SCALAR_ITEM = /^[ ]*-\s+(.+)$/;
const LOCAL_WORKFLOW_REF = /^\.\/(\.github\/workflows\/[^/\s]+\.ya?ml)$/;
const IDENT_START = /[A-Za-z_]/;
const IDENT_CHAR = /[A-Za-z0-9_-]/;
const QUOTE_START_BEFORE = /[\s:,[({=!&|<>+*/-]/;
const YAML_ANCHOR = /^&([^\s,[\]{}]+)/;
const YAML_ALIAS = /^\*([^\s,[\]{}]+)/;
const YAML_TAG = /^!(?:![^\s,[\]{}]+|<[^>]+>|[^\s,[\]{}]*)(?=$|[\s,[\]{}])/;
const YAML_MERGE_KEY = /^[ ]*(?:-\s+)?<<\s*:(?=\s|$)/;
const YAML_EXPLICIT_KEY = /^[ ]*(?:-\s+)?\?(?=\s|$)/;
const SIMPLE_YAML_ESCAPES = Object.freeze({
  n: "\n",
  r: "\r",
  t: "\t",
  '"': '"',
  "\\": "\\",
  "/": "/",
});

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

const normalizePath = (filePath) => filePath.replaceAll("\\", "/").replace(/^\.\//, "");

function countLeadingSpaces(line) {
  let index = 0;
  while (index < line.length && line[index] === " ") index += 1;
  return index;
}

function skipSingleQuoted(text, openIndex) {
  let index = openIndex + 1;
  while (index < text.length) {
    if (text[index] !== "'") index += 1;
    else if (text[index + 1] === "'") index += 2;
    else return index + 1;
  }
  return text.length;
}

function skipDoubleQuoted(text, openIndex) {
  let index = openIndex + 1;
  while (index < text.length) {
    if (text[index] === "\\") index += 2;
    else if (text[index] === '"') return index + 1;
    else index += 1;
  }
  return text.length;
}

function decodeYamlQuotedScalar(text, openIndex) {
  const quote = text[openIndex];
  if (quote !== "'" && quote !== '"') return null;
  let out = "";
  const offsets = [];
  for (let index = openIndex + 1; index < text.length;) {
    const ch = text[index];
    if (quote === "'") {
      if (ch === "'") {
        if (text[index + 1] === "'") {
          out += "'";
          offsets.push(index);
          index += 2;
          continue;
        }
        return { text: out, offsets, endIndex: index + 1 };
      }
      out += ch;
      offsets.push(index);
      index += 1;
      continue;
    }

    if (ch === '"') return { text: out, offsets, endIndex: index + 1 };
    if (ch === "\\" && index + 1 < text.length) {
      const next = text[index + 1];
      if (next === "\n") {
        index += 2;
        while (index < text.length && (text[index] === " " || text[index] === "\t")) index += 1;
        continue;
      }
      if (next === "x" || next === "u" || next === "U") {
        const hexLen = next === "x" ? 2 : next === "u" ? 4 : 8;
        const hex = text.slice(index + 2, index + 2 + hexLen);
        if (hex.length === hexLen && /^[0-9A-Fa-f]+$/.test(hex)) {
          const codePoint = Number.parseInt(hex, 16);
          if (codePoint <= 0x10ffff) {
            const decoded = String.fromCodePoint(codePoint);
            for (let unit = 0; unit < decoded.length; unit += 1) offsets.push(index);
            out += decoded;
            index += 2 + hexLen;
            continue;
          }
        }
      }
      out += SIMPLE_YAML_ESCAPES[next] ?? next;
      offsets.push(index);
      index += 2;
      continue;
    }

    out += ch;
    offsets.push(index);
    index += 1;
  }
  return null;
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  const decoded = decodeYamlQuotedScalar(trimmed, 0);
  return decoded && decoded.endIndex === trimmed.length ? decoded.text : trimmed;
}

function unwrapFullYamlQuotedScalar(text) {
  const leading = text.length - text.trimStart().length;
  const trimmed = text.trim();
  const decoded = decodeYamlQuotedScalar(trimmed, 0);
  if (decoded && decoded.endIndex === trimmed.length) {
    return {
      text: decoded.text,
      mapOffset: (rel) => leading + (decoded.offsets[rel] ?? trimmed.length - 1),
    };
  }
  return { text, mapOffset: (offset) => offset };
}

function stripYamlComment(line) {
  let inExpr = false;
  for (let index = 0; index < line.length;) {
    const ch = line[index];
    if (ch === "$" && line[index + 1] === "{" && line[index + 2] === "{") {
      inExpr = true;
      index += 3;
    } else if (inExpr && ch === "}" && line[index + 1] === "}") {
      inExpr = false;
      index += 2;
    } else if (ch === "'" && (inExpr || index === 0 || QUOTE_START_BEFORE.test(line[index - 1]))) {
      index = skipSingleQuoted(line, index);
    } else if (ch === '"' && (index === 0 || QUOTE_START_BEFORE.test(line[index - 1]))) {
      index = skipDoubleQuoted(line, index);
    } else if (ch === "#" && (index === 0 || line[index - 1] === " " || line[index - 1] === "\t")) {
      return line.slice(0, index);
    } else {
      index += 1;
    }
  }
  return line;
}

function parseMappingEntry(code) {
  let prefixLen = countLeadingSpaces(code);
  let isSequenceItem = false;
  if (code[prefixLen] === "-" && code[prefixLen + 1] === " ") {
    isSequenceItem = true;
    prefixLen += 1;
    while (prefixLen < code.length && code[prefixLen] === " ") prefixLen += 1;
  }
  if (prefixLen >= code.length) return null;

  let key;
  let cursor;
  const first = code[prefixLen];
  if (first === "'" || first === '"') {
    const decoded = decodeYamlQuotedScalar(code, prefixLen);
    if (!decoded) return null;
    key = decoded.text;
    cursor = decoded.endIndex;
  } else {
    const plainMatch = /^[A-Za-z0-9_.-]+/.exec(code.slice(prefixLen));
    if (!plainMatch) return null;
    key = plainMatch[0];
    cursor = prefixLen + key.length;
  }

  while (cursor < code.length && (code[cursor] === " " || code[cursor] === "\t")) cursor += 1;
  if (code[cursor] !== ":") return null;
  const afterColon = cursor + 1;
  if (afterColon < code.length && !/[\s[{]/.test(code[afterColon])) return null;
  const rawTail = code.slice(afterColon);
  return {
    keyIndent: prefixLen,
    key,
    value: rawTail.trim(),
    valueStart: afterColon,
    isSequenceItem,
  };
}

function findMatchingDelimiter(text, openIndex, openChar, closeChar) {
  let depth = 0;
  for (let index = openIndex; index < text.length;) {
    const ch = text[index];
    if (ch === "'") index = skipSingleQuoted(text, index);
    else if (ch === '"') index = skipDoubleQuoted(text, index);
    else {
      if (ch === openChar) depth += 1;
      else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) return index;
      }
      index += 1;
    }
  }
  return -1;
}

function parseFlowEntries(text) {
  const trimmed = text.trim();
  const open = trimmed[0];
  const close = open === "[" ? "]" : open === "{" ? "}" : null;
  if (close === null || trimmed.length < 2) return [];
  const end = findMatchingDelimiter(trimmed, 0, open, close);
  const body = end === -1 ? trimmed.slice(1) : trimmed.slice(1, end);

  const parts = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < body.length;) {
    const ch = body[index];
    if (ch === "'") index = skipSingleQuoted(body, index);
    else if (ch === '"') index = skipDoubleQuoted(body, index);
    else {
      if (ch === "[" || ch === "{" || ch === "(") depth += 1;
      else if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
      else if (ch === "," && depth === 0) {
        parts.push(body.slice(start, index).trim());
        start = index + 1;
      }
      index += 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail !== "") parts.push(tail);
  return parts;
}

function parseFlowMapping(text) {
  return parseFlowEntries(text).flatMap((part) => {
    const entry = parseMappingEntry(part);
    return entry ? [{ key: entry.key, value: entry.value }] : [];
  });
}

function parseWorkflowLines(text) {
  const parsed = [];
  let blockBaseIndent = -1;

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const rawTrimmed = raw.trim();
    const rawIndent = rawTrimmed === "" ? -1 : countLeadingSpaces(raw);
    if (blockBaseIndent >= 0 && rawTrimmed !== "" && rawIndent <= blockBaseIndent) {
      blockBaseIndent = -1;
    }
    if (blockBaseIndent >= 0) {
      parsed.push({
        lineNo: index + 1,
        code: raw,
        indent: rawIndent,
        inBlockScalar: true,
        startsBlockScalar: false,
        mapping: null,
      });
      continue;
    }

    const code = stripYamlComment(raw);
    const trimmed = code.trim();
    const indent = trimmed === "" ? -1 : countLeadingSpaces(code);
    const mapping =
      trimmed === "" || trimmed === "---" || trimmed === "..." ? null : parseMappingEntry(code);
    const startsBlockScalar =
      (mapping !== null && BLOCK_SCALAR_HEADER.test(mapping.value)) ||
      SEQ_BLOCK_SCALAR.test(code.trimEnd());
    if (startsBlockScalar) blockBaseIndent = mapping ? mapping.keyIndent : indent;

    parsed.push({
      lineNo: index + 1,
      code,
      indent,
      inBlockScalar: false,
      startsBlockScalar,
      mapping,
    });
  }

  return parsed;
}

function parseBracketKey(inner) {
  const trimmed = inner.trim();
  const doubleSingle = /^''((?:[^']|'''')*)''$/.exec(trimmed);
  if (doubleSingle) return doubleSingle[1].replaceAll("''''", "'");
  const single = /^'((?:[^']|'')*)'$/.exec(trimmed);
  if (single) return single[1].replaceAll("''", "'");
  const dbl = /^(?:"|\\")([^"\\]*)(?:"|\\")$/.exec(trimmed);
  return dbl ? dbl[1] : null;
}

function isPrecededByPropertyDot(text, index) {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(text[cursor])) cursor -= 1;
  return cursor >= 0 && text[cursor] === ".";
}

function scanExpressionReferences(expr, offsetToLine) {
  const refs = [];
  for (let index = 0; index < expr.length;) {
    const ch = expr[index];
    if (ch === "'") {
      index = skipSingleQuoted(expr, index);
      continue;
    }
    if (!IDENT_START.test(ch)) {
      index += 1;
      continue;
    }

    const start = index;
    index += 1;
    while (index < expr.length && IDENT_CHAR.test(expr[index])) index += 1;
    if ((start > 0 && IDENT_CHAR.test(expr[start - 1])) || isPrecededByPropertyDot(expr, start)) {
      continue;
    }

    const lower = expr.slice(start, index).toLowerCase();
    if (lower !== "secrets" && lower !== "vars") continue;

    let cursor = index;
    while (cursor < expr.length && /\s/.test(expr[cursor])) cursor += 1;

    if (expr[cursor] === ".") {
      cursor += 1;
      while (cursor < expr.length && /\s/.test(expr[cursor])) cursor += 1;
      if (expr[cursor] === "*") {
        refs.push({ line: offsetToLine(start), context: lower, key: null, raw: `${lower}.*` });
        index = cursor + 1;
        continue;
      }
      if (cursor < expr.length && IDENT_START.test(expr[cursor])) {
        const keyStart = cursor;
        cursor += 1;
        while (cursor < expr.length && IDENT_CHAR.test(expr[cursor])) cursor += 1;
        const key = expr.slice(keyStart, cursor);
        refs.push({ line: offsetToLine(start), context: lower, key, raw: `${lower}.${key}` });
        index = cursor;
        continue;
      }
    } else if (expr[cursor] === "[") {
      const closeIndex = findMatchingDelimiter(expr, cursor, "[", "]");
      if (closeIndex !== -1) {
        const inner = expr.slice(cursor + 1, closeIndex);
        const key = parseBracketKey(inner);
        refs.push({
          line: offsetToLine(start),
          context: lower,
          key,
          raw: `${lower}[${inner.trim().replace(/\s+/g, " ")}]`,
        });
        index = key !== null ? closeIndex + 1 : cursor + 1;
        continue;
      }
    }

    refs.push({ line: offsetToLine(start), context: lower, key: null, raw: lower });
  }
  return refs;
}

function buildOffsetToLine(lines, lineStarts) {
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (lineStarts[mid] <= offset) low = mid + 1;
      else high = mid - 1;
    }
    return lines[Math.max(0, high)].lineNo;
  };
}

function findTemplateSpans(text) {
  const spans = [];
  for (let index = 0; index < text.length - 2;) {
    if (text[index] !== "$" || text[index + 1] !== "{" || text[index + 2] !== "{") {
      index += 1;
      continue;
    }
    const bodyStart = index + 3;
    let cursor = bodyStart;
    let closeStart = -1;
    while (cursor < text.length - 1) {
      if (text[cursor] === "'") cursor = skipSingleQuoted(text, cursor);
      else if (text[cursor] === "}" && text[cursor + 1] === "}") {
        closeStart = cursor;
        break;
      } else cursor += 1;
    }
    if (closeStart === -1) break;
    spans.push({ fullStart: index, fullEnd: closeStart + 2, bodyStart, bodyEnd: closeStart });
    index = closeStart + 2;
  }
  return spans;
}

function maskTemplateSpans(text) {
  const spans = findTemplateSpans(text);
  if (spans.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const span of spans) {
    result += text.slice(cursor, span.fullStart);
    result += text.slice(span.fullStart, span.fullEnd).replace(/[^\n]/g, " ");
    cursor = span.fullEnd;
  }
  return result + text.slice(cursor);
}

function joinWithOffsets(parts) {
  const lineStarts = [];
  let offset = 0;
  for (const part of parts) {
    lineStarts.push(offset);
    offset += part.length + 1;
  }
  return { joined: parts.join("\n"), lineStarts };
}

function findValueStartOffset(line, lineStart, joined) {
  const lineEnd = lineStart + line.code.length;
  let cursor;
  if (line.mapping) {
    cursor = lineStart + line.mapping.valueStart;
  } else {
    cursor = lineStart;
    while (cursor < lineEnd && joined[cursor] === " ") cursor += 1;
    if (joined[cursor] === "-" && (cursor + 1 === lineEnd || joined[cursor + 1] === " ")) {
      cursor += 1;
    }
  }
  while (cursor < lineEnd && (joined[cursor] === " " || joined[cursor] === "\t")) cursor += 1;
  return cursor < lineEnd ? cursor : -1;
}

function decodeChunkYamlScalars(chunkLines, joined, lineStarts) {
  let out = "";
  const offsets = [];
  let cursor = 0;

  const appendRaw = (from, to) => {
    for (let pos = from; pos < to; pos += 1) {
      out += joined[pos];
      offsets.push(pos);
    }
  };

  const appendDecoded = (openIndex) => {
    const decoded = decodeYamlQuotedScalar(joined, openIndex);
    if (!decoded) return openIndex;
    out += decoded.text;
    for (const off of decoded.offsets) offsets.push(off);
    return decoded.endIndex;
  };

  for (let lineIndex = 0; lineIndex < chunkLines.length; lineIndex += 1) {
    const lineStart = lineStarts[lineIndex];
    const lineEnd = lineStart + chunkLines[lineIndex].code.length;
    if (lineEnd <= cursor) continue;

    const valStart = findValueStartOffset(chunkLines[lineIndex], lineStart, joined);
    if (valStart === -1 || valStart < cursor) continue;

    const ch = joined[valStart];
    if (ch === "'" || ch === '"') {
      appendRaw(cursor, valStart);
      cursor = appendDecoded(valStart);
    } else if (ch === "{" || ch === "[") {
      const closeChar = ch === "{" ? "}" : "]";
      const matchEnd = findMatchingDelimiter(joined, valStart, ch, closeChar);
      const flowEnd = matchEnd === -1 ? joined.length : matchEnd + 1;
      appendRaw(cursor, valStart);
      let pos = valStart;
      while (pos < flowEnd) {
        if (joined[pos] === "'" || joined[pos] === '"') {
          const nextPos = appendDecoded(pos);
          if (nextPos > pos) {
            pos = nextPos;
            continue;
          }
        }
        out += joined[pos];
        offsets.push(pos);
        pos += 1;
      }
      cursor = flowEnd;
    }
  }

  appendRaw(cursor, joined.length);
  return {
    text: out,
    mapOffset: (rel) => offsets[rel] ?? Math.max(0, joined.length - 1),
  };
}

function collectFileReferences(parsedLines, lineJobs = null) {
  const refs = [];
  const jobAt = (lineNo) => (lineJobs ? lineJobs[lineNo - 1] : null);

  const scanChunk = (chunkLines) => {
    if (chunkLines.length === 0) return;
    const { joined, lineStarts } = joinWithOffsets(chunkLines.map((line) => line.code));
    const offsetToLine = buildOffsetToLine(chunkLines, lineStarts);
    const { text: scanText, mapOffset } = chunkLines[0].inBlockScalar
      ? { text: joined, mapOffset: (rel) => rel }
      : decodeChunkYamlScalars(chunkLines, joined, lineStarts);
    for (const span of findTemplateSpans(scanText)) {
      const body = scanText.slice(span.bodyStart, span.bodyEnd);
      for (const ref of scanExpressionReferences(body, (rel) =>
        offsetToLine(mapOffset(span.bodyStart + rel)),
      )) {
        refs.push({ ...ref, job: jobAt(ref.line) });
      }
    }
  };

  let chunk = [];
  for (const line of parsedLines) {
    const prev = chunk.at(-1);
    if (
      prev &&
      (prev.inBlockScalar !== line.inBlockScalar || jobAt(prev.lineNo) !== jobAt(line.lineNo))
    ) {
      scanChunk(chunk);
      chunk = [];
    }
    chunk.push(line);
  }
  scanChunk(chunk);

  for (let index = 0; index < parsedLines.length; index += 1) {
    const line = parsedLines[index];
    if (line.inBlockScalar || line.mapping?.key !== "if") continue;

    const ifLines = [];
    const ifParts = [];
    if (line.startsBlockScalar) {
      for (
        let cursor = index + 1;
        cursor < parsedLines.length && parsedLines[cursor].inBlockScalar;
        cursor += 1
      ) {
        ifLines.push(parsedLines[cursor]);
        ifParts.push(parsedLines[cursor].code);
      }
    } else {
      ifLines.push(line);
      ifParts.push(line.code.slice(line.mapping.valueStart));
      for (let cursor = index + 1; cursor < parsedLines.length; cursor += 1) {
        const nextLine = parsedLines[cursor];
        if (nextLine.inBlockScalar) break;
        if (nextLine.indent === -1) {
          ifLines.push(nextLine);
          ifParts.push("");
          continue;
        }
        if (nextLine.indent <= line.mapping.keyIndent) break;
        ifLines.push(nextLine);
        ifParts.push(nextLine.code);
      }
    }

    if (ifLines.length === 0) continue;
    const { joined, lineStarts } = joinWithOffsets(ifParts);
    const { text: unwrapped, mapOffset } = unwrapFullYamlQuotedScalar(joined);
    const expr = maskTemplateSpans(unwrapped);
    const offsetToLine = buildOffsetToLine(ifLines, lineStarts);
    for (const ref of scanExpressionReferences(expr, (rel) => offsetToLine(mapOffset(rel)))) {
      refs.push({ ...ref, job: jobAt(ref.line) });
    }
  }

  return refs;
}

function flowDepthDelta(fragment) {
  let delta = 0;
  for (let index = 0; index < fragment.length;) {
    const ch = fragment[index];
    if (ch === "'") index = skipSingleQuoted(fragment, index);
    else if (ch === '"') index = skipDoubleQuoted(fragment, index);
    else {
      if (ch === "[" || ch === "{") delta += 1;
      else if (ch === "]" || ch === "}") delta -= 1;
      index += 1;
    }
  }
  return delta;
}

function collectFlowText(parsedLines, startIndex, initialValue) {
  let combined = initialValue;
  let depth = flowDepthDelta(initialValue);
  let cursor = startIndex + 1;
  while (depth > 0 && cursor < parsedLines.length) {
    const nextLine = parsedLines[cursor];
    if (!nextLine.inBlockScalar && nextLine.indent !== -1) {
      combined += `\n${nextLine.code.trim()}`;
      depth += flowDepthDelta(nextLine.code);
    }
    cursor += 1;
  }
  return { text: combined, endIndex: cursor - 1 };
}

function collectBlockScalarValue(parsedLines, headerIndex) {
  const parts = [];
  for (
    let cursor = headerIndex + 1;
    cursor < parsedLines.length && parsedLines[cursor].inBlockScalar;
    cursor += 1
  ) {
    const trimmed = parsedLines[cursor].code.trim();
    if (trimmed !== "") parts.push(trimmed);
  }
  return parts.join(" ");
}

function addFlowArrayTriggers(triggers, flowText) {
  for (const item of parseFlowEntries(flowText)) {
    const name = unquoteYamlScalar(item);
    if (name !== "") triggers.push(name);
  }
}

function hasFlowSecretsKey(flowText) {
  return (
    flowText.startsWith("{") && parseFlowMapping(flowText).some((sub) => sub.key === "secrets")
  );
}

function addFlowMappingTriggers(triggers, workflowCallSecretsLines, flowText, lineNo) {
  for (const entry of parseFlowMapping(flowText)) {
    triggers.push(entry.key);
    if (entry.key === "workflow_call" && hasFlowSecretsKey(entry.value)) {
      workflowCallSecretsLines.push(lineNo);
    }
  }
}

function matchYamlFeatureAt(text, index) {
  const slice = text.slice(index);
  const anchor = YAML_ANCHOR.exec(slice);
  if (anchor) return { kind: "anchor", token: `&${anchor[1]}`, length: anchor[0].length };
  const alias = YAML_ALIAS.exec(slice);
  if (alias) return { kind: "alias", token: `*${alias[1]}`, length: alias[0].length };
  const tag = YAML_TAG.exec(slice);
  if (tag) return { kind: "tag", token: tag[0], length: tag[0].length };
  return null;
}

function scanFlowYamlFeatures(code, startIndex, lineNo, job, found) {
  let expectNode = true;
  for (let pos = startIndex; pos < code.length;) {
    const ch = code[pos];
    if (ch === " " || ch === "\t") {
      pos += 1;
      continue;
    }
    if (ch === "$" && code[pos + 1] === "{" && code[pos + 2] === "{") {
      let cursor = pos + 3;
      while (cursor < code.length - 1) {
        if (code[cursor] === "'") cursor = skipSingleQuoted(code, cursor);
        else if (code[cursor] === "}" && code[cursor + 1] === "}") {
          cursor += 2;
          break;
        } else cursor += 1;
      }
      pos = cursor;
      expectNode = false;
      continue;
    }
    if (ch === "'") {
      pos = skipSingleQuoted(code, pos);
      expectNode = false;
      continue;
    }
    if (ch === '"') {
      pos = skipDoubleQuoted(code, pos);
      expectNode = false;
      continue;
    }
    if (
      ch === "[" ||
      ch === "{" ||
      ch === "," ||
      (ch === ":" && (pos + 1 === code.length || /[\s,[\]{}]/.test(code[pos + 1])))
    ) {
      expectNode = true;
      pos += 1;
      continue;
    }
    if (ch === "]" || ch === "}") {
      expectNode = false;
      pos += 1;
      continue;
    }
    if (expectNode) {
      if (code[pos] === "?" && (pos + 1 === code.length || /[\s,[\]{}]/.test(code[pos + 1]))) {
        found.push({ line: lineNo, job, kind: "explicit mapping key", token: "?" });
        pos += 1;
        continue;
      }
      if (code.startsWith("<<", pos) && /^\s*:/.test(code.slice(pos + 2))) {
        found.push({ line: lineNo, job, kind: "merge key", token: "<<" });
        expectNode = false;
        pos += 2;
        continue;
      }
      const feature = matchYamlFeatureAt(code, pos);
      if (feature) {
        found.push({ line: lineNo, job, kind: feature.kind, token: feature.token });
        pos += feature.length;
        continue;
      }
      expectNode = false;
    }
    pos += 1;
  }
}

function scanUnsupportedYamlFeatures(parsedLines, lineJobs = null) {
  const found = [];
  let flowDepth = 0;

  for (let index = 0; index < parsedLines.length; index += 1) {
    const line = parsedLines[index];
    if (line.inBlockScalar || line.indent === -1) continue;
    const job = lineJobs ? lineJobs[index] : null;

    if (flowDepth > 0) {
      scanFlowYamlFeatures(line.code, 0, line.lineNo, job, found);
      flowDepth = Math.max(0, flowDepth + flowDepthDelta(line.code));
      continue;
    }

    if (YAML_MERGE_KEY.test(line.code)) {
      found.push({ line: line.lineNo, job, kind: "merge key", token: "<<" });
      const colonIndex = line.code.indexOf(":");
      const tail = line.code.slice(colonIndex + 1).trimStart();
      if (tail.startsWith("[") || tail.startsWith("{")) {
        flowDepth = Math.max(0, flowDepthDelta(tail));
      }
      continue;
    }

    if (YAML_EXPLICIT_KEY.test(line.code)) {
      found.push({ line: line.lineNo, job, kind: "explicit mapping key", token: "?" });
      continue;
    }

    const trimmed = line.code.trim();
    if (line.indent === 0 && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
      found.push({ line: line.lineNo, job, kind: "flow-style root document", token: trimmed[0] });
      scanFlowYamlFeatures(line.code, 0, line.lineNo, job, found);
      flowDepth = Math.max(0, flowDepthDelta(line.code));
      continue;
    }

    const valStart = findValueStartOffset(line, 0, line.code);
    if (valStart === -1) continue;

    if (line.mapping?.key === "steps" && line.mapping.value.startsWith("[")) {
      const flow = collectFlowText(parsedLines, index, line.mapping.value);
      if (flow.text.includes("{")) {
        found.push({
          line: line.lineNo,
          job,
          kind: "flow-style step mapping",
          token: "steps: [{",
        });
      }
    }

    let pos = valStart;
    while (pos < line.code.length) {
      const feature = matchYamlFeatureAt(line.code, pos);
      if (!feature) break;
      found.push({ line: line.lineNo, job, kind: feature.kind, token: feature.token });
      pos += feature.length;
      while (pos < line.code.length && (line.code[pos] === " " || line.code[pos] === "\t")) {
        pos += 1;
      }
    }

    if (line.code[pos] === "{" || line.code[pos] === "[") {
      scanFlowYamlFeatures(line.code, pos, line.lineNo, job, found);
      flowDepth = Math.max(0, flowDepthDelta(line.code.slice(pos)));
    }
  }

  return found;
}

function isUnclosedQuotedScalar(value) {
  if (value === "" || (value[0] !== "'" && value[0] !== '"')) return false;
  const decoded = decodeYamlQuotedScalar(value, 0);
  return !decoded || decoded.endIndex !== value.length;
}

function parseWorkflow(file) {
  const parsedLines = parseWorkflowLines(file.text);
  const lineJobs = Array.from({ length: parsedLines.length }, () => null);
  const triggers = [];
  const workflowCallSecretsLines = [];
  const jobs = [];
  const structuralUnsupported = [];

  let topSection = null;
  let onChildIndent = -1;
  let inWorkflowCall = false;
  let workflowCallChildIndent = -1;
  let jobsChildIndent = -1;
  let currentJob = null;
  let jobPropIndent = -1;
  let inEnvironmentBlock = false;
  let envChildIndent = -1;
  let inCallerSecretsBlock = false;
  let inStepsBlock = false;

  for (let index = 0; index < parsedLines.length; index += 1) {
    const line = parsedLines[index];
    if (line.inBlockScalar || line.indent === -1) {
      lineJobs[index] = currentJob ? currentJob.id : null;
      if (line.inBlockScalar && currentJob && inCallerSecretsBlock) {
        currentJob.secrets.endLine = line.lineNo;
      }
      continue;
    }

    const isZeroIndentOnSeq =
      topSection === "on" &&
      line.indent === 0 &&
      (onChildIndent === -1 || onChildIndent === 0) &&
      SEQ_SCALAR_ITEM.test(line.code);

    if (line.indent === 0 && !isZeroIndentOnSeq) {
      currentJob = null;
      inEnvironmentBlock = false;
      inCallerSecretsBlock = false;
      inStepsBlock = false;
      inWorkflowCall = false;
      onChildIndent = -1;
      workflowCallChildIndent = -1;
      jobsChildIndent = -1;
      jobPropIndent = -1;
      topSection = line.mapping ? line.mapping.key : null;

      if (topSection === "on" && line.mapping.value !== "") {
        const val = line.mapping.value;
        if (val.startsWith("[")) {
          const flow = collectFlowText(parsedLines, index, val);
          addFlowArrayTriggers(triggers, flow.text);
          index = flow.endIndex;
        } else if (val.startsWith("{")) {
          const flow = collectFlowText(parsedLines, index, val);
          addFlowMappingTriggers(triggers, workflowCallSecretsLines, flow.text, line.lineNo);
          index = flow.endIndex;
        } else if (isUnclosedQuotedScalar(val)) {
          structuralUnsupported.push({
            line: line.lineNo,
            job: null,
            kind: "multiline quoted scalar",
            token: "on",
          });
        } else {
          const name = line.startsBlockScalar
            ? collectBlockScalarValue(parsedLines, index)
            : unquoteYamlScalar(val);
          if (name !== "") triggers.push(name);
        }
      } else if (topSection === "jobs" && line.mapping.value.startsWith("{")) {
        structuralUnsupported.push({
          line: line.lineNo,
          job: null,
          kind: "flow-style jobs mapping",
          token: "jobs: {",
        });
      }
      continue;
    }

    if (topSection === "on") {
      if (onChildIndent === -1) onChildIndent = line.indent;
      if (line.indent === onChildIndent) {
        inWorkflowCall = false;
        workflowCallChildIndent = -1;
        const trimmed = line.code.trim();
        if (trimmed.startsWith("[")) {
          const flow = collectFlowText(parsedLines, index, trimmed);
          addFlowArrayTriggers(triggers, flow.text);
          index = flow.endIndex;
        } else if (trimmed.startsWith("{")) {
          const flow = collectFlowText(parsedLines, index, trimmed);
          addFlowMappingTriggers(triggers, workflowCallSecretsLines, flow.text, line.lineNo);
          index = flow.endIndex;
        } else if (line.mapping && !line.mapping.isSequenceItem) {
          triggers.push(line.mapping.key);
          if (line.mapping.key === "workflow_call") {
            inWorkflowCall = true;
            if (line.mapping.value.startsWith("{")) {
              const flow = collectFlowText(parsedLines, index, line.mapping.value);
              if (hasFlowSecretsKey(flow.text)) workflowCallSecretsLines.push(line.lineNo);
              index = flow.endIndex;
            }
          }
        } else {
          const seqMatch = SEQ_SCALAR_ITEM.exec(line.code);
          const rawItem = seqMatch ? seqMatch[1].trim() : trimmed;
          if (isUnclosedQuotedScalar(rawItem)) {
            structuralUnsupported.push({
              line: line.lineNo,
              job: null,
              kind: "multiline quoted scalar",
              token: "on",
            });
          } else {
            const name = unquoteYamlScalar(rawItem);
            if (name !== "") triggers.push(name);
          }
        }
      } else if (inWorkflowCall && line.indent > onChildIndent) {
        if (workflowCallChildIndent === -1) workflowCallChildIndent = line.indent;
        if (line.indent === workflowCallChildIndent) {
          const trimmed = line.code.trim();
          if (trimmed.startsWith("{")) {
            const flow = collectFlowText(parsedLines, index, trimmed);
            if (hasFlowSecretsKey(flow.text)) workflowCallSecretsLines.push(line.lineNo);
            index = flow.endIndex;
          } else if (
            line.mapping &&
            !line.mapping.isSequenceItem &&
            line.mapping.key === "secrets"
          ) {
            workflowCallSecretsLines.push(line.lineNo);
          }
        }
      }
      continue;
    }

    if (topSection !== "jobs") continue;
    if (jobsChildIndent === -1) jobsChildIndent = line.indent;

    if (line.indent === jobsChildIndent && line.code.trim().startsWith("{")) {
      structuralUnsupported.push({
        line: line.lineNo,
        job: null,
        kind: "flow-style jobs mapping",
        token: "{",
      });
      continue;
    }

    if (line.indent === jobsChildIndent && line.mapping && !line.mapping.isSequenceItem) {
      currentJob = {
        id: line.mapping.key,
        uses: null,
        usesLine: null,
        environment: null,
        secrets: null,
      };
      jobs.push(currentJob);
      jobPropIndent = -1;
      inEnvironmentBlock = false;
      envChildIndent = -1;
      inCallerSecretsBlock = false;
      inStepsBlock = false;
      lineJobs[index] = currentJob.id;
      if (line.mapping.value.startsWith("{")) {
        structuralUnsupported.push({
          line: line.lineNo,
          job: currentJob.id,
          kind: "flow-style job mapping",
          token: `${currentJob.id}: {`,
        });
      }
      continue;
    }

    if (!currentJob) continue;
    lineJobs[index] = currentJob.id;
    if (jobPropIndent === -1 && line.indent > jobsChildIndent) jobPropIndent = line.indent;
    if (line.indent <= jobPropIndent) {
      inEnvironmentBlock = false;
      envChildIndent = -1;
      inCallerSecretsBlock = false;
      if (line.indent < jobPropIndent || (line.mapping && !line.mapping.isSequenceItem)) {
        inStepsBlock = false;
      }
    }

    if (line.indent === jobPropIndent && line.code.trim().startsWith("{")) {
      structuralUnsupported.push({
        line: line.lineNo,
        job: currentJob.id,
        kind: "flow-style job mapping",
        token: "{",
      });
      continue;
    }

    if (inStepsBlock && /^\s*-\s*\{/.test(line.code)) {
      structuralUnsupported.push({
        line: line.lineNo,
        job: currentJob.id,
        kind: "flow-style step mapping",
        token: "- {",
      });
      continue;
    }

    if (line.indent === jobPropIndent && line.mapping && !line.mapping.isSequenceItem) {
      const { key, value } = line.mapping;
      if (key === "steps") {
        inStepsBlock = true;
      } else if (key === "uses") {
        if (isUnclosedQuotedScalar(value)) {
          structuralUnsupported.push({
            line: line.lineNo,
            job: currentJob.id,
            kind: "multiline quoted scalar",
            token: "uses",
          });
        } else {
          currentJob.uses = line.startsBlockScalar
            ? collectBlockScalarValue(parsedLines, index)
            : unquoteYamlScalar(value);
          currentJob.usesLine = line.lineNo;
        }
      } else if (key === "environment") {
        if (line.startsBlockScalar) {
          currentJob.environment = {
            line: line.lineNo,
            name: collectBlockScalarValue(parsedLines, index) || null,
          };
        } else if (value === "") {
          currentJob.environment = { line: line.lineNo, name: null };
          inEnvironmentBlock = true;
          envChildIndent = -1;
        } else if (value.startsWith("{")) {
          const flow = collectFlowText(parsedLines, index, value);
          const nameEntry = parseFlowMapping(flow.text).find((entry) => entry.key === "name");
          currentJob.environment = {
            line: line.lineNo,
            name: nameEntry ? unquoteYamlScalar(nameEntry.value) || null : null,
          };
          for (let cursor = index + 1; cursor <= flow.endIndex; cursor += 1) {
            lineJobs[cursor] = currentJob.id;
          }
          index = flow.endIndex;
        } else if (isUnclosedQuotedScalar(value)) {
          structuralUnsupported.push({
            line: line.lineNo,
            job: currentJob.id,
            kind: "multiline quoted scalar",
            token: "environment",
          });
        } else {
          currentJob.environment = { line: line.lineNo, name: unquoteYamlScalar(value) || null };
        }
      } else if (key === "secrets") {
        if (isUnclosedQuotedScalar(value)) {
          structuralUnsupported.push({
            line: line.lineNo,
            job: currentJob.id,
            kind: "multiline quoted scalar",
            token: "secrets",
          });
        } else {
          const isInherit =
            value !== "" && !value.startsWith("{") && unquoteYamlScalar(value) === "inherit";
          currentJob.secrets = {
            line: line.lineNo,
            mode: isInherit ? "inherit" : "mapping",
            startLine: line.lineNo,
            endLine: line.lineNo,
          };
          if (!isInherit && value === "") inCallerSecretsBlock = true;
        }
      }
      continue;
    }

    if (inEnvironmentBlock && line.indent > jobPropIndent) {
      if (envChildIndent === -1) envChildIndent = line.indent;
      if (
        line.indent === envChildIndent &&
        line.mapping &&
        !line.mapping.isSequenceItem &&
        line.mapping.key === "name"
      ) {
        if (isUnclosedQuotedScalar(line.mapping.value)) {
          structuralUnsupported.push({
            line: line.lineNo,
            job: currentJob.id,
            kind: "multiline quoted scalar",
            token: "environment.name",
          });
        } else {
          const name = line.startsBlockScalar
            ? collectBlockScalarValue(parsedLines, index)
            : unquoteYamlScalar(line.mapping.value);
          currentJob.environment = { line: line.lineNo, name: name || null };
        }
      }
    } else if (inCallerSecretsBlock && line.indent > jobPropIndent && currentJob.secrets) {
      currentJob.secrets.endLine = line.lineNo;
    }
  }

  return {
    path: file.path,
    normalizedPath: normalizePath(file.path),
    triggers,
    workflowCallSecretsLines,
    jobs,
    refs: collectFileReferences(parsedLines, lineJobs),
    unsupportedYamlFeatures: [
      ...structuralUnsupported,
      ...scanUnsupportedYamlFeatures(parsedLines, lineJobs),
    ],
  };
}

function compilePolicy(policy) {
  return {
    allowedEnvironments: new Set(policy.allowedEnvironments),
    allowedEnvironmentsLabel: policy.allowedEnvironments.join(", "),
    untrustedTriggers: new Set(policy.untrustedTriggers.map((trigger) => trigger.toLowerCase())),
    allowedSecrets: new Set(policy.allowedSecrets.map((secret) => secret.toUpperCase())),
  };
}

function isAllowedSecretRef(ref, allowedSecrets) {
  return ref.context === "secrets" && ref.key !== null && allowedSecrets.has(ref.key.toUpperCase());
}

function summarizeRefs(refs) {
  const unique = [...new Set(refs.map((ref) => ref.raw))];
  return unique.length <= 3
    ? unique.join(", ")
    : `${unique.slice(0, 3).join(", ")} (+${unique.length - 3} more)`;
}

function evaluateWorkflowLocal(workflow, compiledPolicy) {
  const localViolations = [];
  const add = (line, job, rule, detail) =>
    localViolations.push({ path: workflow.path, line, job, rule, detail });
  const matchedUntrusted = [
    ...new Set(
      workflow.triggers.filter((trigger) =>
        compiledPolicy.untrustedTriggers.has(trigger.toLowerCase()),
      ),
    ),
  ];
  const customRefs = workflow.refs.filter(
    (ref) => !isAllowedSecretRef(ref, compiledPolicy.allowedSecrets),
  );
  const hasUntrusted = matchedUntrusted.length > 0;
  const untrustedList = matchedUntrusted.join(", ");
  let allowedEnvironmentJobCount = 0;

  for (const feature of workflow.unsupportedYamlFeatures) {
    add(
      feature.line,
      feature.job,
      "unsupported-yaml-feature",
      `YAML ${feature.kind} "${feature.token}" is disallowed; expand declarations inline`,
    );
  }

  for (const line of workflow.workflowCallSecretsLines) {
    add(
      line,
      null,
      "workflow-call-secrets",
      "on.workflow_call.secrets is disallowed; bind secrets through job environments",
    );
  }

  const refsByJob = new Map();
  for (const ref of customRefs) {
    if (ref.job === null) {
      add(
        ref.line,
        null,
        "top-level-secret-or-var",
        `top-level reference to ${ref.raw} is outside an environment-bound job`,
      );
      if (hasUntrusted) {
        add(
          ref.line,
          null,
          "untrusted-trigger-secret-or-var",
          `workflow triggered by ${untrustedList} references ${ref.raw}`,
        );
      }
      continue;
    }
    const list = refsByJob.get(ref.job);
    if (list) list.push(ref);
    else refsByJob.set(ref.job, [ref]);
  }

  for (const job of workflow.jobs) {
    const jobRefs = refsByJob.get(job.id) ?? [];

    if (job.environment !== null) {
      const envName = job.environment.name;
      const isDynamic = envName !== null && envName.includes("${{");
      if (envName === null || isDynamic || !compiledPolicy.allowedEnvironments.has(envName)) {
        const label = envName ?? "<empty>";
        const detail = isDynamic
          ? `dynamic environment "${label}" is disallowed`
          : `environment "${label}" is not in allowed environments (${compiledPolicy.allowedEnvironmentsLabel})`;
        add(job.environment.line, job.id, "disallowed-environment", detail);
      } else {
        allowedEnvironmentJobCount += 1;
      }
    }

    if (hasUntrusted && jobRefs.length > 0) {
      for (const ref of jobRefs) {
        add(
          ref.line,
          job.id,
          "untrusted-trigger-secret-or-var",
          `workflow triggered by ${untrustedList} references ${ref.raw}`,
        );
      }
    }

    if (hasUntrusted && job.secrets?.mode === "inherit") {
      add(
        job.secrets.line,
        job.id,
        "untrusted-trigger-secret-or-var",
        `workflow triggered by ${untrustedList} uses secrets: inherit`,
      );
    }

    if (job.uses !== null) {
      for (const ref of jobRefs) {
        if (job.secrets && ref.line >= job.secrets.startLine && ref.line <= job.secrets.endLine) {
          continue;
        }
        add(
          ref.line,
          job.id,
          "caller-secrets-block",
          `caller job references ${ref.raw} outside an environment-bound job`,
        );
      }

      if (job.secrets?.mode === "mapping") {
        add(
          job.secrets.line,
          job.id,
          "caller-secrets-block",
          "explicit secrets mapping on caller job is disallowed",
        );
      } else if (job.secrets?.mode === "inherit" && !LOCAL_WORKFLOW_REF.test(job.uses)) {
        add(
          job.secrets.line,
          job.id,
          "caller-secrets-block",
          `secrets: inherit requires a local ./.github/workflows/ callee (got ${job.uses})`,
        );
      }
      continue;
    }

    if (jobRefs.length > 0 && job.environment === null) {
      add(
        jobRefs[0].line,
        job.id,
        "missing-environment",
        `references ${summarizeRefs(jobRefs)} without an allowed environment`,
      );
    }
  }

  return {
    workflow,
    matchedUntrusted,
    customRefs,
    allowedEnvironmentJobCount,
    localViolations,
  };
}

function workflowExposesCustomRefs(workflowPath, evaluationByPath, visited = new Set()) {
  if (visited.has(workflowPath)) return false;
  visited.add(workflowPath);
  const entry = evaluationByPath.get(workflowPath);
  if (!entry) return false;
  if (entry.customRefs.length > 0) return true;
  for (const job of entry.workflow.jobs) {
    if (job.uses === null) continue;
    const localMatch = LOCAL_WORKFLOW_REF.exec(job.uses);
    if (localMatch && workflowExposesCustomRefs(localMatch[1], evaluationByPath, visited)) {
      return true;
    }
  }
  return false;
}

function evaluateLocalCalleeLinks(evaluation, evaluationByPath, add) {
  const { workflow, matchedUntrusted } = evaluation;
  const hasUntrusted = matchedUntrusted.length > 0;
  const untrustedList = matchedUntrusted.join(", ");

  for (const job of workflow.jobs) {
    if (job.uses === null) continue;
    const localMatch = LOCAL_WORKFLOW_REF.exec(job.uses);
    if (!localMatch) continue;

    if (job.secrets?.mode === "inherit") {
      const callee = evaluationByPath.get(localMatch[1]);
      if (!callee) {
        add(
          workflow.path,
          job.secrets.line,
          job.id,
          "caller-secrets-block",
          `secrets: inherit references missing local callee ${job.uses}`,
        );
      } else if (callee.allowedEnvironmentJobCount === 0 || callee.localViolations.length > 0) {
        add(
          workflow.path,
          job.secrets.line,
          job.id,
          "caller-secrets-block",
          `secrets: inherit callee ${job.uses} does not bind custom secrets to an allowed environment`,
        );
      }
      continue;
    }

    if (hasUntrusted && workflowExposesCustomRefs(localMatch[1], evaluationByPath)) {
      add(
        workflow.path,
        job.usesLine,
        job.id,
        "untrusted-trigger-secret-or-var",
        `workflow triggered by ${untrustedList} calls ${job.uses} which references custom secrets or vars`,
      );
    }
  }
}

export function findWorkflowSecretViolations(files, policy = DEFAULT_WORKFLOW_SECRETS_POLICY) {
  const compiledPolicy = compilePolicy(policy);
  const violations = [];
  const add = (path, line, job, rule, detail) => violations.push({ path, line, job, rule, detail });
  const evaluations = [];
  const evaluationByPath = new Map();

  for (const file of files) {
    if (normalizePath(file.path).startsWith(".github/actions/")) {
      const parsedLines = parseWorkflowLines(file.text);
      for (const feature of scanUnsupportedYamlFeatures(parsedLines)) {
        add(
          file.path,
          feature.line,
          null,
          "unsupported-yaml-feature",
          `YAML ${feature.kind} "${feature.token}" is disallowed; expand declarations inline`,
        );
      }
      for (const ref of collectFileReferences(parsedLines)) {
        add(
          file.path,
          ref.line,
          null,
          "composite-action-secret-or-var",
          `composite action references ${ref.raw}; pass explicit inputs instead`,
        );
      }
      continue;
    }
    const evaluation = evaluateWorkflowLocal(parseWorkflow(file), compiledPolicy);
    evaluations.push(evaluation);
    evaluationByPath.set(evaluation.workflow.normalizedPath, evaluation);
    violations.push(...evaluation.localViolations);
  }

  for (const evaluation of evaluations) {
    evaluateLocalCalleeLinks(evaluation, evaluationByPath, add);
  }

  return violations.toSorted(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      a.line - b.line ||
      compareStrings(a.job ?? "", b.job ?? "") ||
      compareStrings(a.rule, b.rule) ||
      compareStrings(a.detail, b.detail),
  );
}

function readDirectoryYamlFiles(root, dir, recursive) {
  const absolute = NodePath.join(root, dir);
  if (!NodeFS.existsSync(absolute)) return [];
  return NodeFS.readdirSync(absolute, { recursive, encoding: "utf8" }).flatMap((entry) => {
    if (!/\.ya?ml$/.test(entry)) return [];
    const full = NodePath.join(absolute, entry);
    if (!NodeFS.statSync(full).isFile()) return [];
    return [NodePath.posix.join(dir, entry.split(NodePath.sep).join("/"))];
  });
}

function readWorkflowFiles(root) {
  return [
    ...readDirectoryYamlFiles(root, ".github/workflows", false),
    ...readDirectoryYamlFiles(root, ".github/actions", true),
  ]
    .toSorted(compareStrings)
    .map((path) => ({ path, text: NodeFS.readFileSync(NodePath.join(root, path), "utf8") }));
}

function main() {
  const root = NodePath.resolve(
    process.argv[2] ??
      NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), ".."),
  );
  const violations = findWorkflowSecretViolations(readWorkflowFiles(root));
  if (violations.length === 0) {
    process.stdout.write("workflow-secrets-check: clean\n");
    process.exit(0);
  }
  process.stderr.write(`workflow-secrets-check: ${violations.length} violation(s)\n`);
  for (const { path, line, job, rule, detail } of violations) {
    process.stderr.write(`${path}:${line}: [${rule}] ${job ?? "<top-level>"}: ${detail}\n`);
  }
  process.exit(1);
}

const invokedPath = process.argv[1] ? NodePath.resolve(process.argv[1]) : "";
if (invokedPath === NodeURL.fileURLToPath(import.meta.url)) {
  main();
}
