#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const DEFAULT_WORKFLOW_SECRETS_POLICY = Object.freeze({
  allowedEnvironments: Object.freeze(["production", "testflight"]),
  untrustedTriggers: Object.freeze([
    "pull_request",
    "pull_request_target",
    "issue_comment",
    "workflow_run",
    "issues",
    "discussion",
    "discussion_comment",
  ]),
  allowedSecrets: Object.freeze(["GITHUB_TOKEN"]),
});

const BLOCK_SCALAR_HEADER = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;
const MAPPING_ENTRY =
  /^([ ]*)(?:'([^']+)'|"([^"]+)"|([A-Za-z0-9_.-]+))\s*:(?:(?=\s|[[{])(.*)|\s*)$/;
const SEQ_MAPPING_ENTRY =
  /^([ ]*-\s+)(?:'([^']+)'|"([^"]+)"|([A-Za-z0-9_.-]+))\s*:(?:(?=\s|[[{])(.*)|\s*)$/;
const SEQ_BLOCK_SCALAR = /^([ ]*)-\s+[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;
const SEQ_SCALAR_ITEM = /^[ ]*-\s+(.+)$/;
const LOCAL_WORKFLOW_REF = /^\.\/(\.github\/workflows\/[^/\s]+\.ya?ml)$/;
const IDENT_START = /[A-Za-z_]/;
const IDENT_CHAR = /[A-Za-z0-9_-]/;
const QUOTE_START_BEFORE = /[\s:,[({=!&|<>+*/-]/;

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

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed.at(-1) === "'") {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed.at(-1) === '"') {
    return trimmed.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  }
  return trimmed;
}

function unwrapFullYamlQuotedScalar(text) {
  const leading = text.length - text.trimStart().length;
  const trimmed = text.trim();
  const identity = (offset) => offset;
  const quote = trimmed[0];
  if (trimmed.length < 2 || (quote !== "'" && quote !== '"') || trimmed.at(-1) !== quote) {
    return { text, mapOffset: identity };
  }

  let out = "";
  const offsets = [];
  for (let index = 1; index < trimmed.length;) {
    const ch = trimmed[index];
    if (quote === "'" && ch === "'") {
      if (trimmed[index + 1] === "'") {
        out += "'";
        offsets.push(leading + index);
        index += 2;
        continue;
      }
      return index === trimmed.length - 1
        ? { text: out, mapOffset: (rel) => offsets[rel] ?? leading + index }
        : { text, mapOffset: identity };
    }
    if (quote === '"' && ch === "\\" && index + 1 < trimmed.length) {
      out += trimmed[index + 1];
      offsets.push(leading + index);
      index += 2;
      continue;
    }
    if (quote === '"' && ch === '"') {
      return index === trimmed.length - 1
        ? { text: out, mapOffset: (rel) => offsets[rel] ?? leading + index }
        : { text, mapOffset: identity };
    }
    out += ch;
    offsets.push(leading + index);
    index += 1;
  }
  return { text, mapOffset: identity };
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
  const seqMatch = SEQ_MAPPING_ENTRY.exec(code);
  const match = seqMatch ?? MAPPING_ENTRY.exec(code);
  if (!match) return null;
  const prefix = match[1];
  return {
    keyIndent: prefix.length,
    key: match[2] ?? match[3] ?? match[4],
    value: (match[5] ?? "").trim(),
    valueStart: code.indexOf(":", prefix.length) + 1,
    isSequenceItem: seqMatch !== null,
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
        job: null,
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
      job: null,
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
    let cursor = index;
    while (cursor < expr.length && /\s/.test(expr[cursor])) cursor += 1;

    if (lower === "tojson" && expr[cursor] === "(") {
      cursor += 1;
      while (cursor < expr.length && /\s/.test(expr[cursor])) cursor += 1;
      const argStart = cursor;
      while (cursor < expr.length && IDENT_CHAR.test(expr[cursor])) cursor += 1;
      const arg = expr.slice(argStart, cursor).toLowerCase();
      while (cursor < expr.length && /\s/.test(expr[cursor])) cursor += 1;
      if ((arg === "secrets" || arg === "vars") && expr[cursor] === ")") {
        refs.push({ line: offsetToLine(start), context: arg, key: null, raw: `toJSON(${arg})` });
        index = cursor + 1;
      }
      continue;
    }

    if (lower !== "secrets" && lower !== "vars") continue;

    if (expr[cursor] === ".") {
      cursor += 1;
      while (cursor < expr.length && /\s/.test(expr[cursor])) cursor += 1;
      const keyStart = cursor;
      if (keyStart < expr.length && IDENT_START.test(expr[keyStart])) {
        cursor += 1;
        while (cursor < expr.length && IDENT_CHAR.test(expr[cursor])) cursor += 1;
        const key = expr.slice(keyStart, cursor);
        refs.push({ line: offsetToLine(start), context: lower, key, raw: `${lower}.${key}` });
        index = cursor;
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
      }
    }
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

function collectFileReferences(parsedLines) {
  const refs = [];
  const scanChunk = (chunkLines) => {
    if (chunkLines.length === 0) return;
    const { joined, lineStarts } = joinWithOffsets(chunkLines.map((line) => line.code));
    const offsetToLine = buildOffsetToLine(chunkLines, lineStarts);
    for (const span of findTemplateSpans(joined)) {
      const body = joined.slice(span.bodyStart, span.bodyEnd);
      for (const ref of scanExpressionReferences(body, (rel) =>
        offsetToLine(span.bodyStart + rel),
      )) {
        refs.push({ ...ref, job: parsedLines[ref.line - 1].job });
      }
    }
  };

  let chunk = [];
  for (const line of parsedLines) {
    const prev = chunk.at(-1);
    if (prev && (prev.inBlockScalar !== line.inBlockScalar || prev.job !== line.job)) {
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
    const { text: expr, mapOffset } = unwrapFullYamlQuotedScalar(maskTemplateSpans(joined));
    const offsetToLine = buildOffsetToLine(ifLines, lineStarts);
    for (const ref of scanExpressionReferences(expr, (rel) => offsetToLine(mapOffset(rel)))) {
      refs.push({ ...ref, job: parsedLines[ref.line - 1].job });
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
      combined += ` ${nextLine.code.trim()}`;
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

function parseWorkflow(file) {
  const parsedLines = parseWorkflowLines(file.text);
  const triggers = [];
  const workflowCallSecretsLines = [];
  const jobs = [];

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

  for (let index = 0; index < parsedLines.length; index += 1) {
    const line = parsedLines[index];
    if (line.inBlockScalar || line.indent === -1) {
      line.job = currentJob ? currentJob.id : null;
      if (line.inBlockScalar && currentJob && inCallerSecretsBlock) {
        currentJob.secrets.endLine = line.lineNo;
      }
      continue;
    }

    if (line.indent === 0) {
      currentJob = null;
      inEnvironmentBlock = false;
      inCallerSecretsBlock = false;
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
          for (const entry of parseFlowMapping(flow.text)) {
            triggers.push(entry.key);
            if (entry.key === "workflow_call" && hasFlowSecretsKey(entry.value)) {
              workflowCallSecretsLines.push(line.lineNo);
            }
          }
          index = flow.endIndex;
        } else {
          const name = unquoteYamlScalar(val);
          if (name !== "") triggers.push(name);
        }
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
          const name = seqMatch ? unquoteYamlScalar(seqMatch[1]) : "";
          if (name !== "") triggers.push(name);
        }
      } else if (inWorkflowCall && line.indent > onChildIndent) {
        if (workflowCallChildIndent === -1) workflowCallChildIndent = line.indent;
        if (
          line.indent === workflowCallChildIndent &&
          line.mapping &&
          !line.mapping.isSequenceItem &&
          line.mapping.key === "secrets"
        ) {
          workflowCallSecretsLines.push(line.lineNo);
        }
      }
      continue;
    }

    if (topSection !== "jobs") continue;
    if (jobsChildIndent === -1) jobsChildIndent = line.indent;

    if (line.indent === jobsChildIndent && line.mapping && !line.mapping.isSequenceItem) {
      currentJob = { id: line.mapping.key, uses: null, environment: null, secrets: null };
      jobs.push(currentJob);
      jobPropIndent = -1;
      inEnvironmentBlock = false;
      envChildIndent = -1;
      inCallerSecretsBlock = false;
      line.job = currentJob.id;
      continue;
    }

    if (!currentJob) continue;
    line.job = currentJob.id;
    if (jobPropIndent === -1 && line.indent > jobsChildIndent) jobPropIndent = line.indent;
    if (line.indent <= jobPropIndent) {
      inEnvironmentBlock = false;
      envChildIndent = -1;
      inCallerSecretsBlock = false;
    }

    if (line.indent === jobPropIndent && line.mapping && !line.mapping.isSequenceItem) {
      const { key, value } = line.mapping;
      if (key === "uses") {
        currentJob.uses = line.startsBlockScalar
          ? collectBlockScalarValue(parsedLines, index)
          : unquoteYamlScalar(value);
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
            parsedLines[cursor].job = currentJob.id;
          }
          index = flow.endIndex;
        } else {
          currentJob.environment = { line: line.lineNo, name: unquoteYamlScalar(value) || null };
        }
      } else if (key === "secrets") {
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
        const name = line.startsBlockScalar
          ? collectBlockScalarValue(parsedLines, index)
          : unquoteYamlScalar(line.mapping.value);
        currentJob.environment = { line: line.lineNo, name: name || null };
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
    refs: collectFileReferences(parsedLines),
    matchedUntrusted: [],
    customRefs: [],
    allowedEnvironmentJobCount: 0,
    hasCalleeDisqualifyingViolation: false,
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

function evaluateWorkflowBase(
  workflow,
  policy,
  allowedEnvironments,
  untrustedTriggers,
  allowedSecrets,
  add,
) {
  workflow.matchedUntrusted = [
    ...new Set(workflow.triggers.filter((trigger) => untrustedTriggers.has(trigger.toLowerCase()))),
  ];
  workflow.customRefs = workflow.refs.filter((ref) => !isAllowedSecretRef(ref, allowedSecrets));
  const hasUntrusted = workflow.matchedUntrusted.length > 0;
  const untrustedList = workflow.matchedUntrusted.join(", ");

  for (const line of workflow.workflowCallSecretsLines) {
    workflow.hasCalleeDisqualifyingViolation = true;
    add(
      workflow.path,
      line,
      null,
      "workflow-call-secrets",
      "on.workflow_call.secrets is disallowed; bind secrets through job environments",
    );
  }

  const refsByJob = new Map();
  for (const ref of workflow.customRefs) {
    if (ref.job === null) {
      workflow.hasCalleeDisqualifyingViolation = true;
      add(
        workflow.path,
        ref.line,
        null,
        "top-level-secret-or-var",
        `top-level reference to ${ref.raw} is outside an environment-bound job`,
      );
      if (hasUntrusted) {
        add(
          workflow.path,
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
      if (envName === null || isDynamic || !allowedEnvironments.has(envName)) {
        workflow.hasCalleeDisqualifyingViolation = true;
        const label = envName ?? "<empty>";
        const detail = isDynamic
          ? `dynamic environment "${label}" is disallowed`
          : `environment "${label}" is not in allowed environments (${policy.allowedEnvironments.join(", ")})`;
        add(workflow.path, job.environment.line, job.id, "disallowed-environment", detail);
      } else {
        workflow.allowedEnvironmentJobCount += 1;
      }
    }

    if (hasUntrusted && jobRefs.length > 0) {
      workflow.hasCalleeDisqualifyingViolation = true;
      for (const ref of jobRefs) {
        add(
          workflow.path,
          ref.line,
          job.id,
          "untrusted-trigger-secret-or-var",
          `workflow triggered by ${untrustedList} references ${ref.raw}`,
        );
      }
    }

    if (job.uses !== null) {
      const hasOutOfBlockRef = jobRefs.some(
        (ref) => !job.secrets || ref.line < job.secrets.startLine || ref.line > job.secrets.endLine,
      );
      if (
        job.secrets?.mode === "mapping" ||
        (job.secrets?.mode === "inherit" && !LOCAL_WORKFLOW_REF.test(job.uses)) ||
        hasOutOfBlockRef
      ) {
        workflow.hasCalleeDisqualifyingViolation = true;
      }
      continue;
    }

    if (jobRefs.length > 0 && job.environment === null) {
      workflow.hasCalleeDisqualifyingViolation = true;
      add(
        workflow.path,
        jobRefs[0].line,
        job.id,
        "missing-environment",
        `references ${summarizeRefs(jobRefs)} without an allowed environment`,
      );
    }
  }
}

function evaluateWorkflowCallers(workflow, workflowByPath, add) {
  const hasUntrusted = workflow.matchedUntrusted.length > 0;
  const untrustedList = workflow.matchedUntrusted.join(", ");

  for (const job of workflow.jobs) {
    if (job.uses === null) {
      if (job.secrets?.mode === "inherit" && hasUntrusted) {
        add(
          workflow.path,
          job.secrets.line,
          job.id,
          "untrusted-trigger-secret-or-var",
          `workflow triggered by ${untrustedList} uses secrets: inherit`,
        );
      }
      continue;
    }

    for (const ref of workflow.customRefs) {
      if (ref.job !== job.id) continue;
      if (job.secrets && ref.line >= job.secrets.startLine && ref.line <= job.secrets.endLine) {
        continue;
      }
      add(
        workflow.path,
        ref.line,
        job.id,
        "caller-secrets-block",
        `caller job references ${ref.raw} outside an environment-bound job`,
      );
    }

    if (job.secrets === null) continue;
    if (job.secrets.mode === "mapping") {
      add(
        workflow.path,
        job.secrets.line,
        job.id,
        "caller-secrets-block",
        "explicit secrets mapping on caller job is disallowed",
      );
      continue;
    }

    if (hasUntrusted) {
      add(
        workflow.path,
        job.secrets.line,
        job.id,
        "untrusted-trigger-secret-or-var",
        `workflow triggered by ${untrustedList} uses secrets: inherit`,
      );
    }

    const localMatch = LOCAL_WORKFLOW_REF.exec(job.uses);
    if (!localMatch) {
      add(
        workflow.path,
        job.secrets.line,
        job.id,
        "caller-secrets-block",
        `secrets: inherit requires a local ./.github/workflows/ callee (got ${job.uses})`,
      );
      continue;
    }

    const callee = workflowByPath.get(localMatch[1]);
    if (!callee) {
      add(
        workflow.path,
        job.secrets.line,
        job.id,
        "caller-secrets-block",
        `secrets: inherit references missing local callee ${job.uses}`,
      );
      continue;
    }

    if (callee.allowedEnvironmentJobCount === 0 || callee.hasCalleeDisqualifyingViolation) {
      add(
        workflow.path,
        job.secrets.line,
        job.id,
        "caller-secrets-block",
        `secrets: inherit callee ${job.uses} does not bind custom secrets to an allowed environment`,
      );
    }
  }
}

export function findWorkflowSecretViolations(files, policy = DEFAULT_WORKFLOW_SECRETS_POLICY) {
  const allowedEnvironments = new Set(policy.allowedEnvironments);
  const untrustedTriggers = new Set(
    policy.untrustedTriggers.map((trigger) => trigger.toLowerCase()),
  );
  const allowedSecrets = new Set(policy.allowedSecrets.map((secret) => secret.toUpperCase()));
  const violations = [];
  const add = (path, line, job, rule, detail) => violations.push({ path, line, job, rule, detail });
  const parsedWorkflows = [];
  const workflowByPath = new Map();

  for (const file of files) {
    if (normalizePath(file.path).startsWith(".github/actions/")) {
      for (const ref of collectFileReferences(parseWorkflowLines(file.text))) {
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
    const workflow = parseWorkflow(file);
    parsedWorkflows.push(workflow);
    workflowByPath.set(workflow.normalizedPath, workflow);
  }

  for (const workflow of parsedWorkflows) {
    evaluateWorkflowBase(
      workflow,
      policy,
      allowedEnvironments,
      untrustedTriggers,
      allowedSecrets,
      add,
    );
  }
  for (const workflow of parsedWorkflows) {
    evaluateWorkflowCallers(workflow, workflowByPath, add);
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
