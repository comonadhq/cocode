#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const TRACKING_PATTERNS = [
  {
    id: "posthog",
    regex: /posthog\.com\b|["'](?:posthog-(?:js|node|react-native)|@posthog\/)|POSTHOG_/i,
  },
  { id: "posthog-key", regex: /\bphc_[A-Za-z0-9]{20,}\b/ },
  { id: "t3-ingest-host", regex: /\bingest\.(?:t3\.codes|code\.comonad\.co\.uk)\b/ },
  { id: "t3-cloudflare-account", regex: /\bpinglabs\.workers\.dev\b/ },
  { id: "axiom-host", regex: /\baxiom\.co\b/i },
  { id: "axiom-sdk", regex: /@axiomhq\/|@alchemy\.run\/axiom|alchemy\/Axiom|x-axiom-dataset/ },
  { id: "axiom-credential", regex: /\bAXIOM_[A-Z_]+\b/ },
  { id: "expo-observe", regex: /\bexpo-observe\b/ },
  {
    id: "t3-chat",
    regex:
      /T3CHAT_|\bt3chat\b|\bt3\.chat\b|CoCodeChat(?:Accounts|Link|Plan|UserProfilePage|NotConfigured|Settings)|cocode\.chat\/(?:api|link|settings)/,
  },
  {
    id: "analytics-sdk",
    regex:
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:mixpanel[\w.-]*|@amplitude\/[\w.-]+|amplitude-js|@segment\/analytics[\w.-]*|analytics-node|@statsig\/[\w.-]+|statsig-(?:js|node|react)[\w-]*|@vercel\/analytics|@vercel\/speed-insights|@datadog\/browser-rum[\w-]*|logrocket[\w-]*|expo-insights)["'/]|["'](?:mixpanel[\w.-]*|@amplitude\/[\w.-]+|amplitude-js|@segment\/analytics[\w.-]*|analytics-node|@vercel\/analytics|@vercel\/speed-insights|@datadog\/browser-rum[\w-]*|logrocket[\w-]*|expo-insights)["']\s*:/,
  },
  {
    id: "telemetry-opt-out",
    regex: /\bCOCODE_TELEMETRY_(?:ENABLED|FLUSH_BATCH_SIZE|MAX_BUFFERED_EVENTS)\b/,
  },
  {
    id: "relay-trace-export",
    regex: /OTLP_TRACES_(?:DATASET|TOKEN)\b|RELAY_CLIENT_OTLP_TRACES|VITE_RELAY_OTLP_TRACES/,
  },
  {
    id: "analytics-symbol",
    regex:
      /\b(?:AnalyticsService|DelegatedTaskAnalytics|ProviderTurnAnalytics|AnalyticsDevice|hashTelemetryId|getTelemetryIdentity|withRelayClientTracing|getRelayTelemetryEnabled)\b/,
  },
  {
    id: "analytics-event",
    regex:
      /["'`](?:install\.owner_observed|server\.boot\.heartbeat|feature\.used|client\.turn\.requested|client\.thread\.started|provider\.turn\.completed|mcp\.tool\.invoked|mcp\.delegated_task\.finished)["'`]/,
  },
];

const EXEMPT_PATHS = new Set([
  "scripts/tracking-check.mjs",
  "scripts/tracking-check.test.mjs",
  "pnpm-lock.yaml",
  "apps/server/schema/expo.graphql",
]);
const EXEMPT_PREFIXES = [".repos/"];

const isExempt = (path) =>
  EXEMPT_PATHS.has(path) || EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix));

const cursorSdkPatchPath = /^patches\/@cursor__sdk@\d+\.\d+\.\d+\.patch$/;
const trackingOccurrences = TRACKING_PATTERNS.map(({ id, regex }) => ({
  id,
  regex: new RegExp(regex.source, `${regex.flags}g`),
}));

function trackingInVendorLine(line) {
  return trackingOccurrences.flatMap(({ id, regex }) =>
    Array.from(line.matchAll(regex), (match) => ({
      id,
      text: match[0],
      context: `${id}: ${line.slice(Math.max(0, match.index - 32), match.index + match[0].length + 32)}`,
    })),
  );
}

function findCursorSdkPatchViolations(path, lines) {
  const violations = [];
  let hunk;
  let sawHunk = false;

  const finishHunk = () => {
    if (!hunk) return;
    for (const { context, line, id, text } of hunk.added) {
      const unchanged = hunk.removed.get(context) ?? 0;
      if (unchanged > 0) hunk.removed.set(context, unchanged - 1);
      else violations.push({ path, line, id, text });
    }
    hunk = undefined;
  };

  lines.forEach((line, index) => {
    if (line.startsWith("diff --git ")) finishHunk();
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
      finishHunk();
      sawHunk = true;
      hunk = { removed: new Map(), added: [] };
      return;
    }
    if (!hunk) return;
    if (line.startsWith("-")) {
      for (const { context } of trackingInVendorLine(line.slice(1))) {
        hunk.removed.set(context, (hunk.removed.get(context) ?? 0) + 1);
      }
    } else if (line.startsWith("+")) {
      for (const match of trackingInVendorLine(line.slice(1))) {
        hunk.added.push({ ...match, line: index + 1 });
      }
    }
  });
  finishHunk();
  return sawHunk ? violations : undefined;
}

export function findTrackingViolations(files) {
  const violations = [];
  for (const { path, text } of files) {
    if (isExempt(path)) continue;
    const lines = text.split("\n");
    if (cursorSdkPatchPath.test(path)) {
      const changed = findCursorSdkPatchViolations(path, lines);
      if (changed) {
        violations.push(...changed);
        continue;
      }
    }
    lines.forEach((line, index) => {
      for (const { id, regex } of TRACKING_PATTERNS) {
        const match = regex.exec(line);
        if (match) violations.push({ path, line: index + 1, id, text: match[0] });
      }
    });
  }
  return violations;
}

function readRepoFiles(root) {
  const listed = NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, maxBuffer: 1 << 28 },
  );
  return listed
    .toString("utf8")
    .split("\0")
    .filter((path) => path.length > 0 && !isExempt(path))
    .flatMap((path) => {
      const absolute = NodePath.join(root, path);
      if (!NodeFS.existsSync(absolute) || !NodeFS.statSync(absolute).isFile()) return [];
      const buffer = NodeFS.readFileSync(absolute);
      if (buffer.subarray(0, 8192).includes(0)) return [];
      return [{ path, text: buffer.toString("utf8") }];
    });
}

function main() {
  const root = NodePath.resolve(
    process.argv[2] ??
      NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), ".."),
  );
  const violations = findTrackingViolations(readRepoFiles(root));
  if (violations.length === 0) {
    process.stdout.write("tracking-check: clean\n");
    process.exit(0);
  }
  process.stderr.write(`tracking-check: ${violations.length} T3 tracking reference(s)\n`);
  for (const { path, line, id, text } of violations.slice(0, 80)) {
    process.stderr.write(`${path}:${line}: ${id}: ${text}\n`);
  }
  if (violations.length > 80) process.stderr.write(`… ${violations.length - 80} more\n`);
  process.exit(1);
}

const invokedPath = process.argv[1] ? NodePath.resolve(process.argv[1]) : "";
if (invokedPath === NodeURL.fileURLToPath(import.meta.url)) {
  main();
}
