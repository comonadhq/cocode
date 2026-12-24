import type { ThreadId } from "@cocode/contracts/baseSchemas";
import type {
  AccountRevision,
  CoverageGapReason,
  LinkGeneration,
  MaskedRange,
  ProjectLink,
  SharedProjectId,
  SourceClass,
  SourceUnitManifest,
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

interface TextSpan {
  readonly start: number;
  readonly end: number;
}

const keyMarker = (edge: "BEGIN" | "END") =>
  new RegExp(`-----${edge} (?:[A-Z0-9]+ )?PRIVATE KEY-----`, "g");
const linePrefix = String.raw`(?:\\+t|[ \t<>|-]){0,64}(?:\d{1,9}(?:\\+t|[\t:|→]) ?)?`;
const lineBreaks = String.raw`(?:(?:\\+[nr]|[\r\n])${linePrefix}){1,8}`;
const lineStartBefore = new RegExp(String.raw`(?:[\r\n]|\\[nr])(${linePrefix})$`);
const longestLinePrefix = 80;
const keyHeader = `(?:${lineBreaks}[A-Za-z-]+: [^\\r\\n"\\\\]*){0,8}`;
const plainWord = /^[A-Za-z]?[a-z]*$/;
const longKeyPart = 16;

const endOfCutKey = (text: string, afterMarker: number): number => {
  const header = new RegExp(keyHeader, "y");
  header.lastIndex = afterMarker;
  header.test(text);
  const keyLine = new RegExp(
    String.raw`${lineBreaks}((?=[A-Za-z0-9+/=]{${longKeyPart}})[A-Za-z0-9+/=]+(?![A-Za-z0-9+/=.\-_:,(])|[A-Za-z0-9+/=]+(?=[\\"\r\n\u2026[]|$))`,
    "y",
  );
  let end = afterMarker;
  keyLine.lastIndex = header.lastIndex;
  for (let line = keyLine.exec(text); line !== null; line = keyLine.exec(text)) {
    if (plainWord.test(line[1] ?? "")) break;
    end = keyLine.lastIndex;
  }
  return end;
};

const startOfLineBreaks = (text: string, end: number): number => {
  let start = end;
  while (text[start - 1] === " " || text[start - 1] === "\t") start -= 1;
  for (;;) {
    const previous = text[start - 1];
    if (previous === "\n" || previous === "\r") start -= 1;
    else if ((previous === "n" || previous === "r") && text[start - 2] === "\\") {
      start -= 2;
      while (text[start - 1] === "\\") start -= 1;
    } else return start;
  }
};

const startOfPrintedLine = (text: string, end: number): number | undefined => {
  const from = Math.max(0, end - longestLinePrefix);
  const prefix = lineStartBefore.exec((from === 0 ? "\n" : "") + text.slice(from, end))?.[1];
  return prefix === undefined ? undefined : end - prefix.length;
};

const startOfCutKey = (text: string, marker: number): number => {
  let start = marker;
  let nextLine = startOfPrintedLine(text, marker) ?? marker;
  for (;;) {
    const lineEnd = startOfLineBreaks(text, nextLine);
    let lineStart = lineEnd;
    while (/[A-Za-z0-9+/=]/.test(text[lineStart - 1] ?? "")) lineStart -= 1;
    if (text[lineStart - 1] === "\\" && /[nr]/.test(text[lineStart] ?? "")) lineStart += 1;
    const keyPart = text.slice(lineStart, lineEnd);
    const before = text[lineStart - 1] ?? "\n";
    const printedLine = startOfPrintedLine(text, lineStart);
    const isKeyPart =
      printedLine !== undefined ||
      (keyPart.length < longKeyPart ? /["\u2026\]]/ : /[^.\-_:,(]/).test(before);
    if (!isKeyPart || plainWord.test(keyPart)) return start;
    start = printedLine ?? lineStart;
    nextLine = start;
  }
};

const privateKeysIn = (text: string): ReadonlyArray<MaskedRange> => {
  const spans = (edge: "BEGIN" | "END") =>
    [...text.matchAll(keyMarker(edge))].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    }));
  const ends = spans("END");
  const wholeKeyEnds = new Set<TextSpan>();
  const keys: TextSpan[] = [];
  let endIndex = 0;
  let through = 0;
  for (const begin of spans("BEGIN")) {
    if (begin.start < through) continue;
    while ((ends[endIndex]?.start ?? Infinity) < begin.end) endIndex += 1;
    const wholeKeyEnd = ends[endIndex];
    if (wholeKeyEnd !== undefined) wholeKeyEnds.add(wholeKeyEnd);
    through = wholeKeyEnd?.end ?? endOfCutKey(text, begin.end);
    if (through > begin.end) keys.push({ start: begin.start, end: through });
  }
  for (const end of ends) {
    if (wholeKeyEnds.has(end)) continue;
    const start = startOfCutKey(text, end.start);
    if (start < end.start) keys.push({ start, end: end.end });
  }
  return keys.map((key) => ({ ...key, marker: "detected", detector: "pem-private-key" }));
};

const credentialsIn = (
  text: string,
  detectors: ReadonlyArray<CredentialDetector>,
): ReadonlyArray<MaskedRange> => {
  const ranges: MaskedRange[] = [...privateKeysIn(text)];
  for (const detector of [...credentialDetectors, ...detectors]) {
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
      if (start !== end) ranges.push({ start, end, marker: "detected", detector: detector.name });
    }
  }
  return ranges;
};

const mergedRanges = (
  text: string,
  ranges: ReadonlyArray<MaskedRange>,
): ReadonlyArray<MaskedRange> => {
  const merged: MaskedRange[] = [];
  const aligned = ranges
    .map((range) => ({
      ...range,
      start: isInsideSurrogatePair(text, range.start) ? range.start - 1 : range.start,
      end: isInsideSurrogatePair(text, range.end) ? range.end + 1 : range.end,
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end);
  for (const range of aligned) {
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
  return merged;
};

const coveredText = (text: string, ranges: ReadonlyArray<MaskedRange>): string => {
  let covered = "";
  let through = 0;
  for (const range of ranges) {
    covered += text.slice(through, range.start) + "*".repeat(range.end - range.start);
    through = range.end;
  }
  return covered + text.slice(through);
};

const maskUntilStable = (
  source: string,
  known: ReadonlyArray<MaskedRange>,
  detectors: ReadonlyArray<CredentialDetector>,
): MaskedText => {
  let ranges = mergedRanges(source, [...known, ...credentialsIn(source, detectors)]);
  let text = coveredText(source, ranges);
  while (ranges.length > 0) {
    const next = mergedRanges(text, [...ranges, ...credentialsIn(text, detectors)]);
    const nextText = coveredText(text, next);
    if (nextText === text) break;
    ranges = next;
    text = nextText;
  }
  return Object.freeze({
    [maskedTextBrand]: true,
    text,
    ranges: Object.freeze(ranges.map((range) => Object.freeze(range))),
  } satisfies MaskedText);
};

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
  return maskUntilStable(text, ranges, input.detectors);
};

const base64FileSignatures = {
  png: "iVBORw0KGgo",
  jpeg: String.raw`\\*/9j\\*/`,
  gif: "R0lGOD",
  riff: "UklGR",
  heif: "AAAA[A-Za-z0-9+/]{2}Z0eX",
  tiff: "SUkqA",
  pdf: "JVBERi0",
  zip: "UEsDB",
  gzip: "H4sI",
} as const;
const base64Start = String.raw`(?:(?<![A-Za-z0-9+/\\])|(?<=\\[nrt])|(?<=\\u[0-9a-fA-F]{4}))`;
const mixedBase64 = "(?=[a-z0-9+/]*[A-Z])(?=[A-Z0-9+/]*[a-z])(?=[A-Za-z+/]*[0-9])";
const hasBase64 = (minimumLength: number) =>
  String.raw`(?=(?:[A-Za-z0-9+/]|\\+/){${minimumLength}})`;

const longestPrintedLine = 200;
const noHexHash = `(?![A-Za-z0-9+/]{0,${longestPrintedLine - 32}}[0-9a-f]{32})`;
const fewestUnsignedLines = 8;
const lineBreak = String.raw`(?:(?:\\+r|\r)?(?:\\+n|\n)|\\*",\\*")`;
const lineEnd = String.raw`(?=\\+[nr]|\\*"(?!\s*:)|[\r\n]|$)`;
const nextPrintedLine = `${lineBreak}${linePrefix}${noHexHash}([A-Za-z0-9+/]{1,${longestPrintedLine}}={0,2})${lineEnd}`;

const encodedFileStart = [
  `(?<=;base64,)${hasBase64(60)}`,
  String.raw`${base64Start}(?=\+{0,2}(?:${Object.values(base64FileSignatures).join("|")}))${hasBase64(60)}`,
  `${base64Start}${mixedBase64}${hasBase64(512)}`,
  `(?<unsignedLine>${base64Start}${mixedBase64}(?=[A-Za-z0-9+/]{60,${longestPrintedLine}}${lineBreak}))`,
].join("|");

const endOfBase64 = (text: string, start: number): number => {
  const piece = /(?:[A-Za-z0-9+/]|\\+\/){1,4096}/y;
  const padding = /={0,2}/y;
  piece.lastIndex = start;
  while (piece.test(text)) padding.lastIndex = piece.lastIndex;
  padding.test(text);
  return padding.lastIndex;
};

const readEncodedFile = (text: string, start: number, mostLines = Infinity) => {
  let end = endOfBase64(text, start);
  const lines = [text.slice(start, end)];
  const width = end - start;
  if (width > longestPrintedLine || text[end - 1] === "=") return { end, lines };
  const nextLine = new RegExp(nextPrintedLine, "y");
  nextLine.lastIndex = end;
  while (lines.length < mostLines) {
    const line = nextLine.exec(text)?.[1];
    if (line?.length !== width) break;
    end = nextLine.lastIndex;
    lines.push(line);
    if (line.endsWith("=")) break;
  }
  return { end, lines };
};

const longestDiffSign = 2;
const canBePath = (line: string): boolean =>
  line.includes("/") && !line.includes("+", longestDiffSign);

const isCutFile = (text: string, start: number): boolean => {
  const { lines } = readEncodedFile(text, start, fewestUnsignedLines);
  return lines.length === fewestUnsignedLines && !lines.every(canBePath);
};

const encodedFilesIn = (text: string) => {
  const files: TextSpan[] = [];
  const fileStart = new RegExp(encodedFileStart, "g");
  for (let match = fileStart.exec(text); match !== null; match = fileStart.exec(text)) {
    if (match.groups?.["unsignedLine"] !== undefined && !isCutFile(text, match.index)) {
      fileStart.lastIndex = match.index + 1;
      continue;
    }
    const { end } = readEncodedFile(text, match.index);
    files.push({ start: match.index, end });
    fileStart.lastIndex = end;
  }
  return files;
};

const encodedFileMark = "[encoded-file-removed]";

const withoutEncodedFiles = (source: MaskedText, files: ReadonlyArray<TextSpan>): MaskedText => {
  let text = "";
  let through = 0;
  for (const file of files) {
    text += `${source.text.slice(through, file.start)}${encodedFileMark}`;
    through = file.end;
  }
  let fileIndex = 0;
  let removedLength = 0;
  const ranges = source.ranges.map((range) => {
    for (
      let file = files[fileIndex];
      file !== undefined && file.end <= range.start;
      file = files[fileIndex]
    ) {
      removedLength += file.end - file.start - encodedFileMark.length;
      fileIndex += 1;
    }
    return Object.freeze({
      ...range,
      start: range.start - removedLength,
      end: range.end - removedLength,
    });
  });
  return Object.freeze({
    [maskedTextBrand]: true,
    text: text + source.text.slice(through),
    ranges: Object.freeze(ranges),
  } satisfies MaskedText);
};

export const capturedSpanMasker = (text: string) => {
  const masked = maskCredentials(text, { detectors: [], marks: [] });
  const files = encodedFilesIn(masked.text);
  return (span: TextSpan): MaskedText =>
    withoutEncodedFiles(
      sliceMaskedText(masked, span.start, span.end),
      files
        .filter((file) => file.start < span.end && file.end > span.start)
        .map((file) => ({
          start: Math.max(file.start - span.start, 0),
          end: file.end - span.start,
        })),
    );
};

export const maskCapturedText = (text: string): MaskedText =>
  capturedSpanMasker(text)({ start: 0, end: text.length });

export const rehydrateMaskedText = (input: {
  readonly text: string;
  readonly ranges: ReadonlyArray<MaskedRange>;
}): MaskedText => {
  const within = (position: number) => Math.max(0, Math.min(input.text.length, position));
  const known = input.ranges
    .map((range) => ({ ...range, start: within(range.start), end: within(range.end) }))
    .filter((range) => range.start < range.end);
  return maskUntilStable(input.text, known, []);
};

export type TypedToolResult =
  | { readonly kind: "file-read" }
  | { readonly kind: "check"; readonly passed: boolean }
  | { readonly kind: "repository-state" }
  | { readonly kind: "pull-request"; readonly confirmed: boolean }
  | { readonly kind: "untyped" };

export const observationOf = (
  result: TypedToolResult,
): NonNullable<SourceUnitManifest["observation"]> => {
  switch (result.kind) {
    case "file-read":
      return "file-content";
    case "check":
      return result.passed ? "check-passed" : "unknown";
    case "repository-state":
      return "repository-state";
    case "pull-request":
      return result.confirmed ? "pull-request-state" : "unknown";
    case "untyped":
      return "unknown";
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
};

export type DispatchSegment =
  | { readonly kind: "authored"; readonly text: string }
  | {
      readonly kind: "injected";
      readonly source: "runtime-guidance" | "retrieval-echo" | "shared-context-brief";
      readonly text: string;
    };

export const segmentClass = (
  dispatchClass: SourceClass,
  segment: DispatchSegment,
): SourceClass | "skip" => {
  switch (segment.kind) {
    case "authored":
      return dispatchClass;
    case "injected":
      return segment.source === "runtime-guidance" ? "runtime-guidance" : "skip";
    default: {
      const unhandled: never = segment;
      return unhandled;
    }
  }
};

export const SOURCE_CHUNK_BYTES = 262_144;
export const CAPTURE_MAX_FRAGMENTS = 8;

const sliceMaskedText = (source: MaskedText, start: number, end: number): MaskedText =>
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

/** Splits masked text at UTF-8 byte boundaries, never inside a surrogate pair, so each fragment fits one chunk. */
export const planFragments = (
  masked: MaskedText,
  maxBytes: number = SOURCE_CHUNK_BYTES,
): ReadonlyArray<MaskedText> => {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 4) {
    throw new RangeError("Fragment byte limit must be a safe integer of at least 4 bytes.");
  }
  const text = masked.text;
  if (text.length === 0) return [masked];
  const fragments: Array<MaskedText> = [];
  let start = 0;
  let bytes = 0;
  for (let index = 0; index < text.length;) {
    const code = text.charCodeAt(index);
    let step = 1;
    let charBytes = 3;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        charBytes = 4;
      }
    }
    if (bytes + charBytes > maxBytes && index > start) {
      fragments.push(sliceMaskedText(masked, start, index));
      start = index;
      bytes = 0;
    }
    bytes += charBytes;
    index += step;
  }
  fragments.push(sliceMaskedText(masked, start, text.length));
  return fragments;
};

export const captureFragments = (
  masked: MaskedText,
  maxBytes: number = SOURCE_CHUNK_BYTES,
): { readonly kept: ReadonlyArray<MaskedText>; readonly droppedFragments: number } => {
  const fragments = planFragments(masked, maxBytes);
  return {
    kept: fragments.slice(0, CAPTURE_MAX_FRAGMENTS),
    droppedFragments: Math.max(0, fragments.length - CAPTURE_MAX_FRAGMENTS),
  };
};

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
