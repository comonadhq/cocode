#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as YAML from "yaml";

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

const LOCAL_WORKFLOW_REF = /^\.\/(\.github\/workflows\/[^/\s]+\.ya?ml)$/;
const IDENT_START = /[A-Za-z_]/;
const IDENT_CHAR = /[A-Za-z0-9_-]/;

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

const normalizePath = (filePath) => filePath.replaceAll("\\", "/").replace(/^\.\//, "");

function nodeLine(node, lineCounter) {
  const offset = node?.range?.[0];
  return typeof offset === "number" ? lineCounter.linePos(offset).line : 1;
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
        refs.push({
          line: offsetToLine(start, lower),
          context: lower,
          key: null,
          raw: `${lower}.*`,
        });
        index = cursor + 1;
        continue;
      }
      if (cursor < expr.length && IDENT_START.test(expr[cursor])) {
        const keyStart = cursor;
        cursor += 1;
        while (cursor < expr.length && IDENT_CHAR.test(expr[cursor])) cursor += 1;
        const key = expr.slice(keyStart, cursor);
        refs.push({
          line: offsetToLine(start, lower),
          context: lower,
          key,
          raw: `${lower}.${key}`,
        });
        index = cursor;
        continue;
      }
    } else if (expr[cursor] === "[") {
      const closeIndex = findMatchingDelimiter(expr, cursor, "[", "]");
      if (closeIndex !== -1) {
        const inner = expr.slice(cursor + 1, closeIndex);
        const key = parseBracketKey(inner);
        refs.push({
          line: offsetToLine(start, lower),
          context: lower,
          key,
          raw: `${lower}[${inner.trim().replace(/\s+/g, " ")}]`,
        });
        index = key !== null ? closeIndex + 1 : cursor + 1;
        continue;
      }
    }

    refs.push({ line: offsetToLine(start, lower), context: lower, key: null, raw: lower });
  }
  return refs;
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

function buildScalarOffsetToLine(node, sourceText, lineCounter) {
  const startOffset = node.range?.[0] ?? 0;
  const endOffset = node.range?.[1] ?? startOffset;
  const startLine = lineCounter.linePos(startOffset).line;
  const endLine = lineCounter.linePos(Math.max(startOffset, endOffset - 1)).line;
  if (startLine === endLine) return () => startLine;

  if (node.type === "BLOCK_LITERAL") {
    return (absOffset) => {
      let newlines = 0;
      for (let pos = 0; pos < absOffset && pos < node.value.length; pos += 1) {
        if (node.value[pos] === "\n") newlines += 1;
      }
      return startLine + 1 + newlines;
    };
  }

  const rawSlice = sourceText.slice(startOffset, endOffset);
  const rawPositionsByContext = { secrets: [], vars: [] };
  for (const match of rawSlice.matchAll(/\b(secrets|vars)\b/gi)) {
    rawPositionsByContext[match[1].toLowerCase()].push(startOffset + match.index);
  }
  const seenCounts = { secrets: 0, vars: 0 };

  return (_absOffset, context) => {
    const positions = rawPositionsByContext[context];
    const occurrence = seenCounts[context];
    seenCounts[context] = occurrence + 1;
    const rawOffset = positions?.[occurrence];
    return typeof rawOffset === "number" ? lineCounter.linePos(rawOffset).line : startLine;
  };
}

function scanScalarTemplateRefs(node, ctx, out) {
  if (!YAML.isScalar(node) || typeof node.value !== "string") return;
  const spans = findTemplateSpans(node.value);
  if (spans.length === 0) return;
  const offsetToLine = buildScalarOffsetToLine(node, ctx.sourceText, ctx.lineCounter);
  for (const span of spans) {
    const body = node.value.slice(span.bodyStart, span.bodyEnd);
    for (const ref of scanExpressionReferences(body, (rel, context) =>
      offsetToLine(span.bodyStart + rel, context),
    )) {
      out.refs.push({ ...ref, job: ctx.job, inCallerSecrets: ctx.inCallerSecrets });
    }
  }
}

function scanScalarIfRefs(node, ctx, out) {
  if (!YAML.isScalar(node) || typeof node.value !== "string") return;
  const masked = maskTemplateSpans(node.value);
  const offsetToLine = buildScalarOffsetToLine(node, ctx.sourceText, ctx.lineCounter);
  for (const ref of scanExpressionReferences(masked, (rel, context) =>
    offsetToLine(rel, context),
  )) {
    out.refs.push({ ...ref, job: ctx.job, inCallerSecrets: ctx.inCallerSecrets });
  }
}

function scalarKeyText(keyNode) {
  if (!YAML.isScalar(keyNode) || keyNode.value === null || keyNode.value === undefined) return null;
  return String(keyNode.value);
}

function scalarValueText(valNode) {
  if (!YAML.isScalar(valNode) || valNode.value === null || valNode.value === undefined) return null;
  return String(valNode.value);
}

function findMapPair(mapNode, targetKey) {
  if (!YAML.isMap(mapNode)) return null;
  return mapNode.items.find((pair) => scalarKeyText(pair.key) === targetKey) ?? null;
}

function checkNodeUnsupported(node, ctx, out) {
  if (YAML.isAlias(node)) {
    out.unsupported.push({
      line: nodeLine(node, ctx.lineCounter),
      job: ctx.job,
      kind: "alias",
      token: `*${node.source}`,
    });
    return true;
  }
  if (YAML.isNode(node)) {
    if (node.anchor) {
      out.unsupported.push({
        line: nodeLine(node, ctx.lineCounter),
        job: ctx.job,
        kind: "anchor",
        token: `&${node.anchor}`,
      });
    }
    if (node.tag) {
      out.unsupported.push({
        line: nodeLine(node, ctx.lineCounter),
        job: ctx.job,
        kind: "tag",
        token: node.tag,
      });
    }
  }
  return false;
}

function walkNode(node, ctx, out, isJobRoot = false) {
  if (node === null || node === undefined) return;
  if (checkNodeUnsupported(node, ctx, out)) return;

  if (YAML.isScalar(node)) {
    scanScalarTemplateRefs(node, ctx, out);
    return;
  }

  if (YAML.isSeq(node)) {
    for (const item of node.items) walkNode(item, ctx, out);
    return;
  }

  if (!YAML.isMap(node)) return;

  for (const pair of node.items) {
    if (!YAML.isScalar(pair.key)) {
      out.unsupported.push({
        line: nodeLine(pair.key, ctx.lineCounter),
        job: ctx.job,
        kind: "complex mapping key",
        token: "?",
      });
      walkNode(pair.key, ctx, out);
      walkNode(pair.value, ctx, out);
      continue;
    }

    if (pair.key.value === "<<" && pair.key.type === "PLAIN") {
      out.unsupported.push({
        line: nodeLine(pair.key, ctx.lineCounter),
        job: ctx.job,
        kind: "merge key",
        token: "<<",
      });
      if (YAML.isAlias(pair.value)) continue;
    }

    walkNode(pair.key, ctx, out);
    const key = scalarKeyText(pair.key);
    const childCtx = isJobRoot && key === "secrets" ? { ...ctx, inCallerSecrets: true } : ctx;
    if (key === "if") scanScalarIfRefs(pair.value, childCtx, out);
    walkNode(pair.value, childCtx, out);
  }
}

function parseYamlDocument(file) {
  const lineCounter = new YAML.LineCounter();
  const docs = YAML.parseAllDocuments(file.text, {
    lineCounter,
    schema: "core",
    strict: true,
    uniqueKeys: true,
    merge: false,
  });
  const parseViolations = [];

  if (docs.length !== 1) {
    parseViolations.push({
      path: file.path,
      line: 1,
      job: null,
      rule: "invalid-yaml",
      detail: `expected 1 YAML document (got ${docs.length})`,
    });
  }

  for (const doc of docs) {
    if (doc.directives?.yaml?.explicit) {
      parseViolations.push({
        path: file.path,
        line: 1,
        job: null,
        rule: "unsupported-yaml-feature",
        detail: `YAML directive "%YAML ${doc.directives.yaml.version}" is disallowed`,
      });
    }
    for (const handle of Object.keys(doc.directives?.tags ?? {})) {
      if (handle !== "!!") {
        parseViolations.push({
          path: file.path,
          line: 1,
          job: null,
          rule: "unsupported-yaml-feature",
          detail: `YAML directive "%TAG ${handle}" is disallowed`,
        });
      }
    }
    for (const err of doc.errors) {
      parseViolations.push({
        path: file.path,
        line: err.linePos?.[0]?.line ?? 1,
        job: null,
        rule: "invalid-yaml",
        detail: err.message.split("\n")[0],
      });
    }
    for (const warn of doc.warnings) {
      parseViolations.push({
        path: file.path,
        line: warn.linePos?.[0]?.line ?? 1,
        job: null,
        rule: "unsupported-yaml-feature",
        detail: warn.message.split("\n")[0],
      });
    }
  }

  const root = docs[0]?.contents ?? null;
  if (docs.length === 1 && docs[0].errors.length === 0 && !YAML.isMap(root)) {
    parseViolations.push({
      path: file.path,
      line: 1,
      job: null,
      rule: "invalid-yaml",
      detail: "workflow root must be a YAML mapping",
    });
  }

  return { root, lineCounter, parseViolations };
}

function extractTriggers(onNode, workflowCallSecretsLines, lineCounter) {
  const triggers = [];
  if (YAML.isScalar(onNode)) {
    const name = scalarValueText(onNode)?.trim() ?? "";
    if (name !== "") triggers.push(name);
    return triggers;
  }
  if (YAML.isSeq(onNode)) {
    for (const item of onNode.items) {
      const name = scalarValueText(item)?.trim() ?? "";
      if (name !== "") triggers.push(name);
    }
    return triggers;
  }
  if (YAML.isMap(onNode)) {
    for (const pair of onNode.items) {
      const name = scalarKeyText(pair.key)?.trim() ?? "";
      if (name === "") continue;
      triggers.push(name);
      if (name === "workflow_call" && YAML.isMap(pair.value)) {
        const secretsPair = findMapPair(pair.value, "secrets");
        if (secretsPair) workflowCallSecretsLines.push(nodeLine(secretsPair.key, lineCounter));
      }
    }
  }
  return triggers;
}

function extractJob(jobId, jobNode, lineCounter) {
  const usesPair = findMapPair(jobNode, "uses");
  const envPair = findMapPair(jobNode, "environment");
  const secretsPair = findMapPair(jobNode, "secrets");

  const usesText = usesPair ? (scalarValueText(usesPair.value)?.trim() ?? "") : "";
  let environment = null;
  if (envPair) {
    if (YAML.isMap(envPair.value)) {
      const namePair = findMapPair(envPair.value, "name");
      environment = {
        line: nodeLine(namePair?.key ?? envPair.key, lineCounter),
        name: namePair ? scalarValueText(namePair.value)?.trim() || null : null,
      };
    } else {
      environment = {
        line: nodeLine(envPair.key, lineCounter),
        name: scalarValueText(envPair.value)?.trim() || null,
      };
    }
  }

  let secrets = null;
  if (secretsPair) {
    const isInherit =
      YAML.isScalar(secretsPair.value) && scalarValueText(secretsPair.value)?.trim() === "inherit";
    secrets = {
      line: nodeLine(secretsPair.key, lineCounter),
      mode: isInherit ? "inherit" : "mapping",
    };
  }

  return {
    id: jobId,
    uses: usesText !== "" ? usesText : null,
    usesLine: usesPair ? nodeLine(usesPair.key, lineCounter) : null,
    environment,
    secrets,
  };
}

function parseWorkflow(file) {
  const { root, lineCounter, parseViolations } = parseYamlDocument(file);
  const triggers = [];
  const workflowCallSecretsLines = [];
  const jobs = [];
  const out = { refs: [], unsupported: [] };
  const baseCtx = { job: null, inCallerSecrets: false, sourceText: file.text, lineCounter };

  if (YAML.isMap(root)) {
    checkNodeUnsupported(root, baseCtx, out);
    for (const pair of root.items) {
      if (!YAML.isScalar(pair.key)) {
        out.unsupported.push({
          line: nodeLine(pair.key, lineCounter),
          job: null,
          kind: "complex mapping key",
          token: "?",
        });
        walkNode(pair.key, baseCtx, out);
        walkNode(pair.value, baseCtx, out);
        continue;
      }

      if (pair.key.value === "<<" && pair.key.type === "PLAIN") {
        out.unsupported.push({
          line: nodeLine(pair.key, lineCounter),
          job: null,
          kind: "merge key",
          token: "<<",
        });
        if (YAML.isAlias(pair.value)) continue;
      }

      walkNode(pair.key, baseCtx, out);
      const section = scalarKeyText(pair.key);

      if (section === "on") {
        triggers.push(...extractTriggers(pair.value, workflowCallSecretsLines, lineCounter));
        walkNode(pair.value, baseCtx, out);
        continue;
      }

      if (section === "jobs" && YAML.isMap(pair.value)) {
        checkNodeUnsupported(pair.value, baseCtx, out);
        for (const jobPair of pair.value.items) {
          if (!YAML.isScalar(jobPair.key)) {
            out.unsupported.push({
              line: nodeLine(jobPair.key, lineCounter),
              job: null,
              kind: "complex mapping key",
              token: "?",
            });
            walkNode(jobPair.key, baseCtx, out);
            walkNode(jobPair.value, baseCtx, out);
            continue;
          }
          if (jobPair.key.value === "<<" && jobPair.key.type === "PLAIN") {
            out.unsupported.push({
              line: nodeLine(jobPair.key, lineCounter),
              job: null,
              kind: "merge key",
              token: "<<",
            });
            if (YAML.isAlias(jobPair.value)) continue;
          }
          const jobId = scalarKeyText(jobPair.key) ?? "<unnamed>";
          const jobCtx = { ...baseCtx, job: jobId };
          walkNode(jobPair.key, jobCtx, out);
          if (YAML.isMap(jobPair.value)) {
            jobs.push(extractJob(jobId, jobPair.value, lineCounter));
            walkNode(jobPair.value, jobCtx, out, true);
          } else {
            walkNode(jobPair.value, jobCtx, out);
          }
        }
        continue;
      }

      if (section === "if") scanScalarIfRefs(pair.value, baseCtx, out);
      walkNode(pair.value, baseCtx, out);
    }
  } else if (root !== null) {
    walkNode(root, baseCtx, out);
  }

  return {
    path: file.path,
    normalizedPath: normalizePath(file.path),
    triggers,
    workflowCallSecretsLines,
    jobs,
    refs: out.refs,
    unsupportedYamlFeatures: out.unsupported,
    parseViolations,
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
  const localViolations = [...workflow.parseViolations];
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
        if (ref.inCallerSecrets) continue;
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
      const { root, lineCounter, parseViolations } = parseYamlDocument(file);
      violations.push(...parseViolations);
      const out = { refs: [], unsupported: [] };
      walkNode(
        root,
        { job: null, inCallerSecrets: false, sourceText: file.text, lineCounter },
        out,
      );
      for (const feature of out.unsupported) {
        add(
          file.path,
          feature.line,
          null,
          "unsupported-yaml-feature",
          `YAML ${feature.kind} "${feature.token}" is disallowed; expand declarations inline`,
        );
      }
      for (const ref of out.refs) {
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
