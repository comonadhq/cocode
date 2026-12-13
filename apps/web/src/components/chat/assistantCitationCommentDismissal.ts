import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH, type AssistantCitation } from "@cocode/contracts";
import {
  collectAssistantCitations,
  formatAssistantCitationHref,
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@cocode/shared/assistantCitations";

type AssistantCitationCommentDismissal =
  | { kind: "commit"; comment: string }
  | { kind: "close" }
  | { kind: "confirm-discard" }
  | { kind: "keep-open" };

export function resolveAssistantCitationCommentDismissal({
  reason,
  draft,
  savedComment,
}: {
  reason: string;
  draft: string | null;
  savedComment: string | undefined;
}): AssistantCitationCommentDismissal {
  if (draft === null) return { kind: "close" };
  if (draft.trim() === (savedComment ?? "").trim()) return { kind: "close" };
  if (reason === "escape-key") return { kind: "confirm-discard" };
  if (draft.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH) return { kind: "keep-open" };
  return { kind: "commit", comment: draft };
}

function assistantCitationBaseHref(citation: AssistantCitation): string {
  return formatAssistantCitationHref(withAssistantCitationComment(citation, ""));
}

export type AssistantCitationOccurrence = {
  readonly baseHref: string;
  readonly index: number;
  readonly count: number;
};

function matchingCitations(prompt: string, baseHref: string) {
  return collectAssistantCitations(prompt).filter(
    (match) => assistantCitationBaseHref(match.citation) === baseHref,
  );
}

export function findAssistantCitationOccurrence(
  prompt: string,
  mdStart: number,
  citation: AssistantCitation,
): AssistantCitationOccurrence | null {
  const baseHref = assistantCitationBaseHref(citation);
  const matches = matchingCitations(prompt, baseHref);
  const index = matches.findIndex((match) => match.start === mdStart);
  return index === -1 ? null : { baseHref, index, count: matches.length };
}

function locateAssistantCitationOccurrence(
  prompt: string,
  occurrence: AssistantCitationOccurrence,
) {
  const matches = matchingCitations(prompt, occurrence.baseHref);
  return matches.length === occurrence.count ? (matches[occurrence.index] ?? null) : null;
}

export function readStoredAssistantCitationComment(
  prompt: string,
  occurrence: AssistantCitationOccurrence,
): string | null {
  const match = locateAssistantCitationOccurrence(prompt, occurrence);
  return match ? (match.citation.comment ?? "") : null;
}

export function writeStoredAssistantCitationComment(
  prompt: string,
  occurrence: AssistantCitationOccurrence,
  comment: string,
): string | null {
  const match = locateAssistantCitationOccurrence(prompt, occurrence);
  if (!match) return null;
  const next = withAssistantCitationComment(match.citation, comment);
  if (next.comment !== undefined && next.comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH) {
    return null;
  }
  if (next.comment === match.citation.comment) return prompt;
  return `${prompt.slice(0, match.start)}${serializeAssistantCitation(next)}${prompt.slice(match.end)}`;
}
