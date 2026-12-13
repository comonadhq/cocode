import {
  COMPOSER_CONTEXT_FENCE_LANGUAGE_MAX_CHARS,
  COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS,
  COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS,
  COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
  type ReviewCommentContextRecord,
} from "@cocode/contracts";
import { findDiffExcerpt, type DiffReviewLine } from "./diffExcerpt.ts";
import { sanitizeComposerContextLabel } from "./composerContextReferences.ts";

const LEGACY_SECTION_ID_MAX_CHARS = 255;
const TRUNCATION_MARKER = "\n… truncated …";

function sliceSurrogateSafe(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = Math.max(0, max);
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

export function clampContextText(value: string, max: number): string {
  if (value.length <= max) return value;
  const prefixMax = Math.max(0, max - TRUNCATION_MARKER.length);
  return `${sliceSurrogateSafe(value, prefixMax)}${TRUNCATION_MARKER}`;
}

export function isFileReviewSectionId(sectionId: string): boolean {
  return sectionId.startsWith("file:");
}

export function isFileQuoteReviewComment(comment: {
  readonly sectionId: string;
  readonly text: string;
}): boolean {
  return isFileReviewSectionId(comment.sectionId) && comment.text.trim().length === 0;
}

const FILE_COMMENT_TITLE = "File comment";

export function fileReviewSectionTitle(text: string) {
  return text.trim() ? FILE_COMMENT_TITLE : "File excerpt";
}

export function reviewCommentSectionTitle(
  comment: Pick<ReviewCommentContextRecord, "sectionId" | "sectionTitle" | "text">,
): string {
  return comment.sectionTitle === FILE_COMMENT_TITLE && isFileReviewSectionId(comment.sectionId)
    ? fileReviewSectionTitle(comment.text)
    : comment.sectionTitle;
}

export function inferReviewCommentFenceLanguage(filePath: string): string {
  const normalizedPath = filePath.replaceAll("\\", "/");
  const fileName = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1).toLowerCase();
  const extensionIndex = fileName.lastIndexOf(".");
  let rawLanguage = "text";
  if (extensionIndex > 0 && extensionIndex < fileName.length - 1) {
    rawLanguage = fileName.slice(extensionIndex + 1);
  } else if (fileName.startsWith(".") && fileName.length > 1) {
    rawLanguage = fileName.slice(1);
  }
  if (/[\s`]/.test(rawLanguage)) {
    return "text";
  }
  return sliceSurrogateSafe(rawLanguage, COMPOSER_CONTEXT_FENCE_LANGUAGE_MAX_CHARS) || "text";
}

export function boundedReviewCommentRecord(
  record: ReviewCommentContextRecord,
): ReviewCommentContextRecord {
  return {
    ...record,
    label: sanitizeComposerContextLabel(record.label, "review-comment"),
    sectionId: sliceSurrogateSafe(record.sectionId, LEGACY_SECTION_ID_MAX_CHARS),
    sectionTitle: sliceSurrogateSafe(record.sectionTitle, COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS),
    filePath: sliceSurrogateSafe(record.filePath, COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS),
    rangeLabel: sliceSurrogateSafe(record.rangeLabel, COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS),
    text: clampContextText(record.text, COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS),
    diff: clampContextText(record.diff, COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS),
    ...(record.fenceLanguage === undefined
      ? {}
      : {
          fenceLanguage: sliceSurrogateSafe(
            record.fenceLanguage,
            COMPOSER_CONTEXT_FENCE_LANGUAGE_MAX_CHARS,
          ),
        }),
  };
}

const PULL_REQUEST_GENERATED_ID_PREFIXES = [
  "pull-request-context",
  "pull-request-finding",
  "pull-request-guide-stop",
  "pr-comment",
  "pr-reference",
];

const PULL_REQUEST_USER_SELECTION_ID_PREFIX = "pull-request-selection";

function hasProducerIdPrefix(id: string, prefix: string): boolean {
  return id.startsWith(`${prefix}:`) || id.startsWith(`${prefix}-`);
}

export function isUserAuthoredReviewComment(comment: {
  readonly id?: string | undefined;
  readonly contextId?: string | undefined;
  readonly sectionId: string;
  readonly diff: string;
  readonly pullRequest?: unknown;
}): boolean {
  if (comment.pullRequest !== undefined) return false;
  if (!comment.sectionId.startsWith("pull-request:")) return true;
  const rawId = comment.id ?? comment.contextId ?? "";
  const normalizedId = rawId.startsWith("review-comment_")
    ? rawId.slice("review-comment_".length)
    : rawId;
  if (
    PULL_REQUEST_GENERATED_ID_PREFIXES.some((prefix) => hasProducerIdPrefix(normalizedId, prefix))
  ) {
    return false;
  }
  if (hasProducerIdPrefix(normalizedId, PULL_REQUEST_USER_SELECTION_ID_PREFIX)) {
    return true;
  }
  return comment.diff.trim().length > 0;
}

export { getDiffChangeMarker, type DiffReviewLine } from "./diffExcerpt.ts";

export function findReviewCommentRange(
  lines: ReadonlyArray<DiffReviewLine>,
  comment: {
    readonly sectionId: string;
    readonly diff: string;
    readonly startIndex: number;
    readonly fenceLanguage?: string | undefined;
    readonly id?: string | undefined;
    readonly contextId?: string | undefined;
    readonly pullRequest?: unknown;
  },
) {
  if (
    isFileReviewSectionId(comment.sectionId) ||
    (comment.fenceLanguage ?? "diff") !== "diff" ||
    !isUserAuthoredReviewComment(comment)
  )
    return null;
  return findDiffExcerpt(lines, comment.diff, comment.startIndex);
}
