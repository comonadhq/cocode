import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { SourceUnitId } from "@cocode/contracts/sharedContext";
import type {
  AccountId,
  ArtifactKey,
  BindingId,
  ContentDigest,
  ImportGrant,
  ImportGeneration,
  ImportPreviewId,
  ImportSelection,
  ProviderRootId,
  ProviderRootKind,
  SharedProjectId,
  SourceUnitManifest,
  UnitRange,
} from "@cocode/contracts/sharedContext";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { capturedSpanMasker, type MaskedText } from "./capture.ts";

const decodeSourceUnitId = Schema.decodeSync(SourceUnitId);

export const ARTIFACT_FORMATS = [
  "claude-memory-index",
  "claude-memory-topic",
  "claude-plan",
  "claude-session-jsonl",
  "codex-memory-v1",
  "codex-memory-v2",
  "codex-rollout-jsonl",
  "codex-rollout-zstd",
  "markdown",
] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];

export const MAX_IMPORT_ARTIFACT_BYTES = 8_388_608;
export const MAX_IMPORT_RECORD_BYTES = 1_048_576;
const MAX_IMPORT_LINES = 65_536;

export type PathClass =
  | { readonly kind: "candidate"; readonly format: ArtifactFormat; readonly parserVersion: string }
  | {
      readonly kind: "excluded";
      readonly reason:
        | "auth-store"
        | "runtime-config"
        | "executable-hook"
        | "provider-internal"
        | "outside-root";
    }
  | { readonly kind: "ignored" };

export interface ArtifactRoot {
  readonly kind: ProviderRootKind;
  readonly layout?: "home" | "memory" | "plans" | "markdown";
}

const parserVersions = {
  "claude-memory-index": "claude-memory-v1",
  "claude-memory-topic": "claude-memory-v1",
  "claude-plan": "claude-plan-v1",
  "claude-session-jsonl": "claude-session-v1",
  "codex-memory-v1": "codex-memory-v1",
  "codex-memory-v2": "codex-memory-v2",
  "codex-rollout-jsonl": "codex-rollout-v1",
  "codex-rollout-zstd": "codex-rollout-v1",
  markdown: "selected-markdown-v1",
} satisfies Record<ArtifactFormat, string>;

const candidatePath = (format: ArtifactFormat): PathClass => ({
  kind: "candidate",
  format,
  parserVersion: parserVersions[format],
});

export const classifyPath = (root: ArtifactRoot, relativePath: string): PathClass => {
  const path = relativePath.replaceAll("\\", "/");
  const segments = path.split("/");
  if (
    /^[A-Za-z]:/.test(path) ||
    [...path].some((character) => character.charCodeAt(0) < 32) ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    return { kind: "excluded", reason: "outside-root" };
  }
  const normalizedSegments = segments.map((segment) => segment.toLowerCase());
  if (
    normalizedSegments.some((segment) =>
      /^(?:\.?credentials?(?:\..+)?|auth\.json|accounts\.json|\.claude\.json|\.netrc|\.npmrc|secrets?(?:\..+)?)$/.test(
        segment,
      ),
    )
  ) {
    return { kind: "excluded", reason: "auth-store" };
  }
  if (
    normalizedSegments.some((segment) =>
      /^(?:config\.(?:json|toml|yaml|yml)|settings(?:\.local)?\.json|\.?mcp\.json|claude\.md|agents\.md|rules)$/.test(
        segment,
      ),
    )
  ) {
    return { kind: "excluded", reason: "runtime-config" };
  }
  if (normalizedSegments.some((segment) => ["hooks", "scripts", "commands"].includes(segment))) {
    return { kind: "excluded", reason: "executable-hook" };
  }
  if (
    normalizedSegments.some((segment) =>
      [".git", "skills", "plugins", "extensions", "node_modules"].includes(segment),
    )
  ) {
    return { kind: "excluded", reason: "provider-internal" };
  }
  const layout = root.layout ?? (root.kind === "configured" ? "markdown" : "home");
  if (layout === "markdown")
    return /\.md$/i.test(path) ? candidatePath("markdown") : { kind: "ignored" };
  if (layout === "plans") {
    return /^[^/]+\.md$/i.test(path)
      ? candidatePath(root.kind === "claude" ? "claude-plan" : "markdown")
      : { kind: "ignored" };
  }
  if (layout === "memory") {
    if (!/^[^/]+\.md$/i.test(path)) return { kind: "ignored" };
    return candidatePath(
      root.kind === "claude"
        ? path === "MEMORY.md"
          ? "claude-memory-index"
          : "claude-memory-topic"
        : "markdown",
    );
  }
  switch (root.kind) {
    case "claude":
      if (/^projects\/[^/]+\/memory\/[^/]+\.md$/.test(path)) {
        return candidatePath(
          path.endsWith("/MEMORY.md") ? "claude-memory-index" : "claude-memory-topic",
        );
      }
      if (/^plans\/[^/]+\.md$/.test(path)) return candidatePath("claude-plan");
      if (/^projects\/[^/]+\/[^/]+\.jsonl$/.test(path))
        return candidatePath("claude-session-jsonl");
      return { kind: "ignored" };
    case "codex":
      if (
        /^memories\/(?:MEMORY\.md|memory_summary\.md|raw_memories\.md|rollout_summaries\/[^/]+\.md)$/.test(
          path,
        )
      ) {
        return candidatePath("codex-memory-v1");
      }
      if (/^memories_v2\/(?:memory_summary\.md|rollout_summaries\/[^/]+\.md)$/.test(path)) {
        return candidatePath("codex-memory-v2");
      }
      if (
        /^(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions(?:\/\d{4}\/\d{2}\/\d{2})?)\/rollout-[^/]+\.jsonl(?:\.zst)?$/.test(
          path,
        )
      ) {
        return candidatePath(path.endsWith(".zst") ? "codex-rollout-zstd" : "codex-rollout-jsonl");
      }
      return { kind: "ignored" };
    case "configured":
      return { kind: "ignored" };
    default: {
      const unhandled: never = root.kind;
      return unhandled;
    }
  }
};

export interface DiscoveredArtifact {
  readonly artifactKey: ArtifactKey;
  readonly rootId: ProviderRootId;
  readonly relativePath: string;
  readonly format: ArtifactFormat;
  readonly parserVersion: string;
  readonly byteLength: number;
  readonly revision: ContentDigest;
  readonly sourceKind?: "memory" | "plan" | "project-reference" | "transcript";
}

export type DiscoveryOutcome =
  | { readonly kind: "artifact"; readonly artifact: DiscoveredArtifact }
  | {
      readonly kind: "excluded";
      readonly relativePath: string;
      readonly reason: Extract<PathClass, { kind: "excluded" }>["reason"] | "outside-root";
    }
  | {
      readonly kind: "unreadable";
      readonly relativePath: string;
      readonly reason: "permission" | "busy" | "changed-during-read" | "too-large";
    }
  | {
      readonly kind: "unsupported";
      readonly relativePath: string;
      readonly reason: "unknown-format" | "no-bounded-decoder" | "malformed";
    };

export type ParsedImportCandidate =
  | {
      readonly kind: "memory";
      readonly entries: ReadonlyArray<{
        readonly range: UnitRange;
        readonly title: string | null;
        readonly providerType: string | null;
        readonly text: string;
      }>;
    }
  | {
      readonly kind: "plan";
      readonly sections: ReadonlyArray<{ readonly range: UnitRange; readonly text: string }>;
    }
  | {
      readonly kind: "project-reference";
      readonly workingDirectory: string | null;
      readonly branch: string | null;
      readonly sessionKey: string;
    }
  | {
      readonly kind: "transcript";
      readonly turns: ReadonlyArray<{
        readonly range: UnitRange;
        readonly role: string;
        readonly text: string;
        readonly sourceClass: "imported-artifact";
      }>;
    }
  | {
      readonly kind: "unsupported";
      readonly reason:
        | "malformed"
        | "unknown-schema"
        | "invalid-utf8"
        | "no-bounded-decoder"
        | "revision-mismatch"
        | "unsupported-history"
        | "too-large";
    };

export const parseArtifact = (
  artifact: DiscoveredArtifact,
  bytes: Uint8Array,
): ParsedImportCandidate => {
  if (bytes.length > MAX_IMPORT_ARTIFACT_BYTES) return { kind: "unsupported", reason: "too-large" };
  if (artifact.parserVersion !== parserVersions[artifact.format]) {
    return { kind: "unsupported", reason: "unknown-schema" };
  }
  if (artifact.format === "codex-rollout-zstd") {
    return { kind: "unsupported", reason: "no-bounded-decoder" };
  }
  if (artifact.byteLength !== bytes.length || artifact.revision !== Hex.encode(sha256(bytes))) {
    return { kind: "unsupported", reason: "revision-mismatch" };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { kind: "unsupported", reason: "invalid-utf8" };
  }
  if (
    (artifact.format === "codex-memory-v1" || artifact.format === "codex-memory-v2") &&
    artifact.relativePath.endsWith("/memory_summary.md") &&
    !/^\uFEFF?v1(?:\r\n|\r|\n|$)/.test(text)
  ) {
    return { kind: "unsupported", reason: "unknown-schema" };
  }
  const lines = sourceLines(text);
  if (lines === undefined) return { kind: "unsupported", reason: "too-large" };
  const range = { first: 0, last: Math.max(0, lines.length - 1) };
  switch (artifact.format) {
    case "claude-memory-index":
    case "claude-memory-topic":
    case "codex-memory-v1":
    case "codex-memory-v2":
      return {
        kind: "memory",
        entries: [
          {
            range,
            title: frontmatterField(text, "name"),
            providerType: frontmatterField(text, "type"),
            text,
          },
        ],
      };
    case "claude-plan":
      return { kind: "plan", sections: [{ range, text }] };
    case "markdown":
      if (artifact.sourceKind === "plan") return { kind: "plan", sections: [{ range, text }] };
      if (artifact.sourceKind === "memory") {
        return { kind: "memory", entries: [{ range, title: null, providerType: null, text }] };
      }
      return { kind: "unsupported", reason: "unknown-schema" };
    case "claude-session-jsonl":
    case "codex-rollout-jsonl":
      return parseNativeSession(artifact, lines);
    default: {
      const unhandled: never = artifact.format;
      return unhandled;
    }
  }
};

const sourceLines = (text: string): ReadonlyArray<string> | undefined => {
  const lines: string[] = [];
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (match[0].length === 0) continue;
    if (lines.length === MAX_IMPORT_LINES) return undefined;
    lines.push(match[0]);
  }
  return lines;
};

const frontmatterField = (text: string, field: string): string | null => {
  const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (frontmatter === undefined) return null;
  const value = frontmatter
    .split(/\r?\n/)
    .find((line) => line.startsWith(`${field}:`))
    ?.slice(field.length + 1)
    .trim();
  return value === undefined || value.length === 0
    ? null
    : value.replace(/^(["'])([\s\S]*)\1$/, "$2");
};

const NativeRecord = Schema.Struct({
  type: Schema.String,
  cwd: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  message: Schema.optional(Schema.Unknown),
  payload: Schema.optional(Schema.Unknown),
});
const NativeContent = Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]);
const NativeMessage = Schema.Struct({
  role: Schema.optional(Schema.String),
  content: Schema.optional(NativeContent),
});
const NativePayload = Schema.Struct({
  id: Schema.optional(Schema.String),
  session_id: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  forked_from_id: Schema.optional(Schema.NullOr(Schema.String)),
  git: Schema.optional(Schema.Struct({ branch: Schema.optional(Schema.String) })),
  type: Schema.optional(Schema.String),
  role: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  content: Schema.optional(NativeContent),
});
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeNativeRecord = Schema.decodeUnknownOption(NativeRecord);
const decodeNativeMessage = Schema.decodeUnknownOption(NativeMessage);
const decodeNativePayload = Schema.decodeUnknownOption(NativePayload);
const decodeTextBlock = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.String, text: Schema.String }),
);

const nativeContentText = (content: typeof NativeContent.Type | undefined, raw: string): string => {
  if (typeof content === "string") return content;
  if (content === undefined) return raw;
  const blocks: string[] = [];
  for (const value of content) {
    const block = Option.getOrUndefined(decodeTextBlock(value));
    if (block === undefined || !["text", "input_text", "output_text"].includes(block.type))
      return raw;
    blocks.push(block.text);
  }
  return blocks.join("\n");
};

const parseNativeSession = (
  artifact: DiscoveredArtifact,
  lines: ReadonlyArray<string>,
): ParsedImportCandidate => {
  let workingDirectory: string | null = null;
  let branch: string | null = null;
  let sessionKey: string | null = null;
  const turns: Extract<ParsedImportCandidate, { kind: "transcript" }>["turns"][number][] = [];
  for (const [index, line] of lines.entries()) {
    if (new TextEncoder().encode(line).length > MAX_IMPORT_RECORD_BYTES) {
      return { kind: "unsupported", reason: "too-large" };
    }
    if (line.trim().length === 0) continue;
    const json = decodeJson(line);
    if (Option.isNone(json)) return { kind: "unsupported", reason: "malformed" };
    const record = Option.getOrUndefined(decodeNativeRecord(json.value));
    if (record === undefined) return { kind: "unsupported", reason: "unknown-schema" };
    const payload = Option.getOrUndefined(decodeNativePayload(record.payload));
    if (artifact.format === "claude-session-jsonl") {
      if (
        sessionKey !== null &&
        record.sessionId !== undefined &&
        record.sessionId !== sessionKey
      ) {
        return { kind: "unsupported", reason: "unsupported-history" };
      }
      sessionKey ??= record.sessionId?.trim() || null;
      workingDirectory ??= record.cwd?.trim() || null;
      branch ??= record.gitBranch?.trim() || null;
    } else if (record.type === "session_meta") {
      if (payload === undefined) return { kind: "unsupported", reason: "unknown-schema" };
      const nextSessionKey = payload.id?.trim() || payload.session_id?.trim() || null;
      if (
        (payload.forked_from_id !== undefined && payload.forked_from_id !== null) ||
        (sessionKey !== null && nextSessionKey !== null && sessionKey !== nextSessionKey)
      ) {
        return { kind: "unsupported", reason: "unsupported-history" };
      }
      sessionKey ??= nextSessionKey;
      workingDirectory ??= payload.cwd?.trim() || null;
      branch ??= payload.git?.branch?.trim() || null;
      continue;
    }
    if (record.type === "event_msg" && payload?.type === "thread_rolled_back") {
      return { kind: "unsupported", reason: "unsupported-history" };
    }
    if (artifact.sourceKind !== "transcript") continue;
    let role = "provider-record";
    let content = line;
    if (artifact.format === "claude-session-jsonl" && ["user", "assistant"].includes(record.type)) {
      const message = Option.getOrUndefined(decodeNativeMessage(record.message));
      role = record.type;
      content = nativeContentText(message?.content, line);
    } else if (record.type === "response_item" && payload?.type === "message") {
      role = payload.role ?? "provider-record";
      content = nativeContentText(payload.content, line);
    }
    turns.push({
      range: { first: index, last: index },
      role,
      text: content,
      sourceClass: "imported-artifact",
    });
  }
  if (sessionKey === null) return { kind: "unsupported", reason: "unknown-schema" };
  return artifact.sourceKind === "transcript"
    ? { kind: "transcript", turns }
    : { kind: "project-reference", workingDirectory, branch, sessionKey };
};

export interface PreviewEntry {
  readonly previewId: ImportPreviewId;
  readonly environmentId: EnvironmentId;
  readonly bindingId: BindingId;
  readonly accountId: AccountId;
  readonly sharedProjectId: SharedProjectId;
  readonly generation: ImportGeneration;
  readonly reviewedText: string;
  readonly artifact: DiscoveredArtifact;
  readonly parsed: ParsedImportCandidate;
  readonly fingerprint: ContentDigest;
}

export interface ImportUnitPlan {
  readonly sourceUnitId: SourceUnitId;
  readonly artifactKey: ArtifactKey;
  readonly range: UnitRange;
  readonly body: MaskedText;
  readonly fingerprint: ContentDigest;
  readonly revision: ContentDigest;
}

export type BindOutcome =
  | { readonly kind: "bound"; readonly units: ReadonlyArray<ImportUnitPlan> }
  | { readonly kind: "new-preview-required"; readonly artifactKeys: ReadonlyArray<ArtifactKey> };

const importUnitId = (
  grant: ImportGrant,
  selection: ImportSelection,
  range: UnitRange,
): SourceUnitId => {
  const identity = JSON.stringify([
    "shared-context-import-v1",
    grant.grantedBy,
    grant.environmentId,
    grant.bindingId,
    grant.rootId,
    grant.sharedProjectId,
    selection.artifactKey,
    selection.revision,
    selection.fingerprint,
    range.first,
    range.last,
    grant.generation,
  ]);
  return decodeSourceUnitId(`import:${Hex.encode(sha256(new TextEncoder().encode(identity)))}`);
};

export const bindGrant = (
  preview: ReadonlyArray<PreviewEntry>,
  grant: ImportGrant,
): BindOutcome => {
  const unitsByArtifact = new Map<ArtifactKey, ImportUnitPlan[]>();
  const invalid = new Set<ArtifactKey>();
  for (const selection of grant.selections) {
    const matches = preview.filter((entry) => entry.artifact.artifactKey === selection.artifactKey);
    const entry = matches[0];
    if (entry === undefined || matches.length !== 1) {
      invalid.add(selection.artifactKey);
      continue;
    }
    if (
      grant.state === "revoked" ||
      entry.previewId !== grant.previewId ||
      entry.bindingId !== grant.bindingId ||
      entry.environmentId !== grant.environmentId ||
      entry.accountId !== grant.grantedBy ||
      entry.sharedProjectId !== grant.sharedProjectId ||
      entry.generation !== grant.generation ||
      entry.artifact.rootId !== grant.rootId ||
      entry.artifact.revision !== selection.revision ||
      entry.fingerprint !== selection.fingerprint
    ) {
      invalid.add(selection.artifactKey);
      continue;
    }
    const bytes = new TextEncoder().encode(entry.reviewedText);
    const parsed = parseArtifact(entry.artifact, bytes);
    if (
      Hex.encode(sha256(bytes)) !== entry.fingerprint ||
      parsed.kind !== selection.sourceKind ||
      JSON.stringify(parsed) !== JSON.stringify(entry.parsed)
    ) {
      invalid.add(selection.artifactKey);
      continue;
    }
    const lines = sourceLines(entry.reviewedText);
    if (lines === undefined) {
      invalid.add(selection.artifactKey);
      continue;
    }
    const maskSpan = capturedSpanMasker(entry.reviewedText);
    let length = 0;
    const lineSpans = lines.map((line) => ({ start: length, end: (length += line.length) }));
    const artifactUnits = unitsByArtifact.get(selection.artifactKey) ?? [];
    unitsByArtifact.set(selection.artifactKey, artifactUnits);
    for (const range of selection.ranges) {
      const firstLine = lineSpans[range.first];
      const lastLine = lineSpans[range.last];
      if (range.first > range.last || firstLine === undefined || lastLine === undefined) {
        invalid.add(selection.artifactKey);
        continue;
      }
      if (
        artifactUnits.some(
          (unit) => unit.range.first === range.first && unit.range.last === range.last,
        )
      )
        continue;
      if (
        artifactUnits.some(
          (unit) => unit.range.first <= range.last && unit.range.last >= range.first,
        )
      ) {
        invalid.add(selection.artifactKey);
        continue;
      }
      artifactUnits.push({
        sourceUnitId: importUnitId(grant, selection, range),
        artifactKey: selection.artifactKey,
        range,
        body: maskSpan({ start: firstLine.start, end: lastLine.end }),
        fingerprint: selection.fingerprint,
        revision: selection.revision,
      });
    }
  }
  return invalid.size > 0
    ? { kind: "new-preview-required", artifactKeys: [...invalid].sort() }
    : {
        kind: "bound",
        units: [...unitsByArtifact.values()]
          .flat()
          .sort(
            (left, right) =>
              (left.artifactKey < right.artifactKey
                ? -1
                : left.artifactKey > right.artifactKey
                  ? 1
                  : 0) ||
              left.range.first - right.range.first ||
              left.range.last - right.range.last,
          ),
      };
};

export const verifyImportManifest = (
  grant: ImportGrant,
  manifest: SourceUnitManifest,
): "matches" | "grant-mismatch" => {
  const origin = manifest.origin;
  if (
    grant.state === "revoked" ||
    origin._tag !== "import" ||
    origin.environmentId !== grant.environmentId ||
    origin.importGrantId !== grant.importGrantId ||
    origin.previewId !== grant.previewId ||
    origin.rootId !== grant.rootId ||
    origin.importGeneration !== grant.generation ||
    manifest.sharedProjectId !== grant.sharedProjectId ||
    manifest.sourceClass !== "imported-artifact" ||
    manifest.range.first > manifest.range.last
  )
    return "grant-mismatch";
  const selection = grant.selections.find(
    (item) =>
      item.artifactKey === origin.artifactKey &&
      item.revision === origin.artifactRevision &&
      item.fingerprint === origin.sourceFingerprint &&
      item.ranges.some(
        (range) => range.first === manifest.range.first && range.last === manifest.range.last,
      ),
  );
  return selection !== undefined &&
    manifest.sourceUnitId === importUnitId(grant, selection, manifest.range)
    ? "matches"
    : "grant-mismatch";
};
