import type { ThreadId } from "@cocode/contracts";
import type {
  AccountRevision,
  CoverageGapReason,
  LinkGeneration,
  MaskedRange,
  ProjectLink,
  SharedProjectId,
  SourceClass,
} from "@cocode/contracts/sharedContext";

export interface DispatchFacts {
  readonly origin?: "committed-dispatch" | "provider-import" | "unknown";
  readonly createdBy: "user" | "agent" | "system";
  readonly guest: boolean;
  readonly senderThreadId: ThreadId | null;
  readonly scheduledTrigger: "schedule" | "webhook" | null;
  readonly providerSubagent: boolean;
}

export const classifyDispatch = (facts: DispatchFacts): SourceClass => {
  if (facts.origin === "provider-import") return "imported-artifact";
  if (facts.origin !== "committed-dispatch") return "unknown";
  if (facts.providerSubagent) return "provider-subagent";
  if (facts.scheduledTrigger === "webhook") return "webhook";
  if (facts.scheduledTrigger === "schedule") return "scheduled-task";
  if (facts.senderThreadId !== null || facts.createdBy === "agent") return "agent-sender";
  if (facts.guest) return "guest";
  return facts.createdBy === "user" ? "owner-input" : "unknown";
};

export type ToolOutputOrigin =
  | "workspace-command"
  | "workspace-file"
  | "web-fetch"
  | "external-mcp"
  | "shared-context-retrieval"
  | "unknown";

export type TurnSegment =
  | { readonly kind: "dispatch-text"; readonly text: string }
  | { readonly kind: "assistant-text"; readonly text: string }
  | { readonly kind: "tool-call"; readonly tool: string; readonly input: string }
  | {
      readonly kind: "tool-result";
      readonly tool: string;
      readonly output: string;
      readonly origin: ToolOutputOrigin;
    }
  | { readonly kind: "runtime-wrapper"; readonly adapter: string; readonly text: string }
  | { readonly kind: "unavailable"; readonly reason: "truncated-upstream" | "unavailable-source" };

export const classifySegment = (dispatchClass: SourceClass, segment: TurnSegment): SourceClass => {
  if (segment.kind === "runtime-wrapper") return "runtime-guidance";
  if (segment.kind === "unavailable") return "unknown";
  if (segment.kind === "tool-result" && segment.origin === "shared-context-retrieval")
    return "echo";

  const text =
    segment.kind === "tool-call"
      ? segment.input
      : segment.kind === "tool-result"
        ? segment.output
        : segment.text;
  if (/<\/?cocode-shared-context-(?:data|receipt)\b/i.test(text)) return "echo";
  if (/<system-reminder\b|<external_[\w-]+\b|# CoCode orchestration\b|<acp[\s_-]/i.test(text)) {
    return "unknown";
  }
  if (dispatchClass === "imported-artifact") return "imported-artifact";

  switch (segment.kind) {
    case "dispatch-text":
      return dispatchClass;
    case "assistant-text":
    case "tool-call":
      return "agent-output";
    case "tool-result":
      switch (segment.origin) {
        case "workspace-command":
        case "workspace-file":
          return "repository-observation";
        case "web-fetch":
        case "external-mcp":
          return "fetched-external";
        case "unknown":
          return "unknown";
        case "shared-context-retrieval":
          return "echo";
        default: {
          const unhandled: never = segment.origin;
          return unhandled;
        }
      }
    default: {
      const unhandled: never = segment;
      return unhandled;
    }
  }
};

export interface ThreadCaptureFence {
  readonly excluded: boolean;
  readonly changedAt: AccountRevision;
  readonly lastExcludedAt: AccountRevision;
}

/**
 * Relay and local upload fence for one captured thread. A null fence means the thread was never excluded.
 * After re-enable, a unit stamped before `changedAt` still fails, so a legacy server that kept
 * capturing during the exclusion cannot publish that work.
 */
export const acceptsThreadCapturedUnit = (input: {
  readonly policyRevision: AccountRevision;
  readonly fence: ThreadCaptureFence | null;
}): boolean =>
  input.fence === null ||
  (!input.fence.excluded &&
    input.policyRevision > input.fence.lastExcludedAt &&
    input.policyRevision >= input.fence.changedAt);

export interface CapturePolicyView {
  readonly capturePaused: boolean;
  readonly link: ProjectLink | null;
  readonly observedRevision: AccountRevision;
  readonly threadPolicy?: ThreadCaptureFence | null;
}

export type CaptureDecision =
  | {
      readonly kind: "capture";
      readonly sharedProjectId: SharedProjectId;
      readonly linkGeneration: LinkGeneration;
      readonly policyRevision: AccountRevision;
    }
  | {
      readonly kind: "gap";
      readonly reason: Extract<CoverageGapReason, "not-captured" | "capture-paused">;
    };

export const decideCapture = (policy: CapturePolicyView): CaptureDecision => {
  if (policy.capturePaused) return { kind: "gap", reason: "capture-paused" };
  if (
    policy.link === null ||
    policy.link.state !== "active" ||
    policy.observedRevision < policy.link.captureChangedAt
  ) {
    return { kind: "gap", reason: "not-captured" };
  }
  if (!policy.link.captureEnabled) return { kind: "gap", reason: "capture-paused" };
  if (
    policy.threadPolicy != null &&
    !acceptsThreadCapturedUnit({
      policyRevision: policy.observedRevision,
      fence: policy.threadPolicy,
    })
  ) {
    return { kind: "gap", reason: "capture-paused" };
  }
  return {
    kind: "capture",
    sharedProjectId: policy.link.sharedProjectId,
    linkGeneration: policy.link.generation,
    policyRevision: policy.observedRevision,
  };
};

export const acceptsCapturedUnit = (input: {
  readonly policyRevision: AccountRevision;
  readonly lastCaptureDisabledAt: AccountRevision | null;
}): boolean =>
  input.lastCaptureDisabledAt === null || input.policyRevision > input.lastCaptureDisabledAt;

const maskedTextBrand: unique symbol = Symbol("MaskedText");

/** Credential-masked text. Slicing preserves its masks and private brand. */
export interface MaskedText {
  readonly [maskedTextBrand]: true;
  readonly text: string;
  readonly ranges: ReadonlyArray<MaskedRange>;
}

export interface CredentialDetector {
  readonly name: string;
  readonly pattern: RegExp;
  readonly preservedPrefixGroup?: string;
}

export interface ExplicitMark {
  readonly start: number;
  readonly end: number;
}

export const CREDENTIAL_DETECTION_LIMITS = [
  "Default detectors recognize AWS access keys, GitHub tokens, PEM private keys, and common single-line credential assignments.",
  "Unknown, encoded, fragmented, or encrypted credentials can remain.",
  "Credential-like text can produce false matches. Masking does not prove complete removal.",
] as const;

const credentialWordStart = String.raw`(?:\b|(?<=\\[nrt]))`;
const credentialAssignment = String.raw`${credentialWordStart}(?:password|passwd|pwd|api[_-]?key|client[_-]?secret|access[_-]?token)(?:\\*["'])?[ \t]*[:=][ \t]*`;

const credentialDetectors: ReadonlyArray<CredentialDetector> = [
  {
    name: "aws-access-key",
    pattern: new RegExp(String.raw`${credentialWordStart}(?:AKIA|ASIA)[A-Z0-9]{16}\b`, "g"),
  },
  {
    name: "github-token",
    pattern: new RegExp(
      String.raw`${credentialWordStart}(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{20,255})\b`,
      "g",
    ),
  },
  {
    name: "pem-private-key",
    pattern:
      /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )?PRIVATE KEY-----/g,
  },
  {
    name: "credential-assignment",
    pattern: new RegExp(
      String.raw`(?<prefix>${credentialAssignment})(?:(?!\\+(?:["'nr]|$))[^\s"'\x60;,])+`,
      "gi",
    ),
    preservedPrefixGroup: "prefix",
  },
  {
    name: "credential-assignment",
    pattern: new RegExp(
      String.raw`(?<prefix>${credentialAssignment}(?<quote>\\*"))(?:(?!\k<quote>)[^\r\n])+`,
      "gi",
    ),
    preservedPrefixGroup: "prefix",
  },
  {
    name: "credential-assignment",
    pattern: new RegExp(String.raw`(?<prefix>${credentialAssignment}')[^'\r\n]+`, "gi"),
    preservedPrefixGroup: "prefix",
  },
];

const isInsideSurrogatePair = (text: string, offset: number): boolean =>
  text.charCodeAt(offset - 1) >= 0xd800 &&
  text.charCodeAt(offset - 1) <= 0xdbff &&
  text.charCodeAt(offset) >= 0xdc00 &&
  text.charCodeAt(offset) <= 0xdfff;

export const maskCredentials = (
  source: string | MaskedText,
  input: {
    readonly detectors: ReadonlyArray<CredentialDetector>;
    readonly marks: ReadonlyArray<ExplicitMark>;
  },
): MaskedText => {
  const text = typeof source === "string" ? source : source.text;
  const ranges: MaskedRange[] = typeof source === "string" ? [] : [...source.ranges];
  for (const mark of input.marks) {
    if (
      !Number.isSafeInteger(mark.start) ||
      !Number.isSafeInteger(mark.end) ||
      mark.start < 0 ||
      mark.start >= mark.end ||
      mark.end > text.length
    ) {
      if (text.length > 0) {
        ranges.push({
          start: 0,
          end: text.length,
          marker: "marked",
          detector: "invalid-explicit-range",
        });
      }
      continue;
    }
    ranges.push({ ...mark, marker: "marked", detector: "explicit-range" });
  }
  for (const detector of [...credentialDetectors, ...input.detectors]) {
    const pattern = new RegExp(
      detector.pattern.source,
      detector.pattern.flags.replace(/[gy]/g, "") + "g",
    );
    for (const match of text.matchAll(pattern)) {
      const prefix =
        detector.preservedPrefixGroup === undefined
          ? undefined
          : match.groups?.[detector.preservedPrefixGroup];
      const start = match.index + (prefix?.length ?? 0);
      const end = match.index + match[0].length;
      if (start === end) continue;
      ranges.push({
        start,
        end,
        marker: "detected",
        detector: detector.name,
      });
    }
  }
  const alignedRanges = ranges.map((range) => ({
    ...range,
    start: isInsideSurrogatePair(text, range.start) ? range.start - 1 : range.start,
    end: isInsideSurrogatePair(text, range.end) ? range.end + 1 : range.end,
  }));
  alignedRanges.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: MaskedRange[] = [];
  for (const range of alignedRanges) {
    const previous = merged.at(-1);
    if (previous === undefined || previous.end <= range.start) {
      merged.push(range);
      continue;
    }
    merged.pop();
    merged.push({
      start: previous.start,
      end: Math.max(previous.end, range.end),
      marker: previous.marker === "marked" || range.marker === "marked" ? "marked" : "detected",
      detector: [...new Set([...previous.detector.split(","), ...range.detector.split(",")])]
        .sort()
        .join(","),
    });
  }
  let masked = "";
  let through = 0;
  for (const range of merged) {
    masked += text.slice(through, range.start) + "*".repeat(range.end - range.start);
    through = range.end;
  }
  return Object.freeze({
    [maskedTextBrand]: true,
    text: masked + text.slice(through),
    ranges: Object.freeze(merged.map((range) => Object.freeze(range))),
  } satisfies MaskedText);
};

export const SOURCE_CHUNK_BYTES = 262_144;

export const sliceMaskedText = (source: MaskedText, start: number, end: number): MaskedText =>
  Object.freeze({
    [maskedTextBrand]: true,
    text: source.text.slice(start, end),
    ranges: Object.freeze(
      source.ranges
        .filter((range) => range.start < end && range.end > start)
        .map((range) =>
          Object.freeze({
            ...range,
            start: Math.max(range.start, start) - start,
            end: Math.min(range.end, end) - start,
          }),
        ),
    ),
  } satisfies MaskedText);

export interface ChunkPlan {
  readonly index: number;
  readonly bytes: Uint8Array;
}

export const planChunks = (masked: MaskedText): ReadonlyArray<ChunkPlan> => {
  const bytes = new TextEncoder().encode(masked.text);
  const chunks: ChunkPlan[] = [];
  for (let start = 0; start < bytes.length; start += SOURCE_CHUNK_BYTES) {
    chunks.push({ index: chunks.length, bytes: bytes.slice(start, start + SOURCE_CHUNK_BYTES) });
  }
  return chunks;
};
