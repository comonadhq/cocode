import {
  assistantCitationsToPlainText,
  collectAssistantCitations,
  splitsSurrogatePair,
} from "@cocode/shared/assistantCitations";
import { GITHUB_ALERT_MARKER } from "@cocode/shared/markdownGithubAlerts";
import { parseThreadLinkHref } from "@cocode/shared/threadLinks";
import {
  isAttachmentOnlyBootstrapPrompt,
  collectComposerContextReferences,
} from "@cocode/shared/composerContextReferences";
import type { Nodes } from "hast";

import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";
import { markdownTree } from "~/markdown/wordsHast";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export interface TimelineMinimapItem {
  readonly id: string;
  readonly rowIndex: number;
  readonly userText: string | null;
  readonly assistantText: string | null;
}

export function deriveTimelineMinimapItems(
  rows: ReadonlyArray<MessagesTimelineRow>,
): TimelineMinimapItem[] {
  const items: TimelineMinimapItem[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row?.kind !== "message" || row.message.role !== "user") {
      continue;
    }

    items.push({
      id: row.id,
      rowIndex: index,
      userText: isAttachmentOnlyBootstrapPrompt(row.message.text) ? "" : row.message.text,
      assistantText: resolveFinalAssistantTextForTurn(rows, index),
    });
  }
  return items;
}

function resolveFinalAssistantTextForTurn(
  rows: ReadonlyArray<MessagesTimelineRow>,
  userRowIndex: number,
) {
  let finalAssistantText: string | null = null;
  for (let index = userRowIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (row?.kind !== "message") {
      continue;
    }
    if (row.message.role === "user") {
      break;
    }
    if (row.message.role === "assistant" && /\S/.test(row.message.text)) {
      finalAssistantText = row.message.text;
    }
  }
  return finalAssistantText;
}

// Elements whose children run together; every other element is separated by a space.
// A tight list item holds its text bare, without the paragraph a loose one wraps it in.
const INLINE_PARENTS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "td",
  "th",
  "em",
  "strong",
  "del",
  "a",
  "code",
  "span",
  "sup",
  "sub",
  "b",
  "i",
  "s",
  "strike",
  "ins",
  "kbd",
  "q",
  "samp",
  "tt",
  "var",
  "u",
  "mark",
  "small",
  "big",
  "abbr",
  "cite",
  "dfn",
  "font",
  "time",
  "summary",
  "dt",
  "dd",
]);

const BLOCK_CHILDREN = new Set([
  "p",
  "div",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "dl",
  "table",
  "details",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

function markdownNodeText(node: Nodes): string {
  if (node.type === "text") return node.value;
  if (node.type === "element" && node.tagName === "br") return " ";
  if (node.type === "element" && node.tagName === "img") return String(node.properties.alt ?? "");
  if (node.type !== "element" && node.type !== "root") return "";
  // Footnote markers and the footnote list are not part of the message's prose.
  if (
    node.type === "element" &&
    (node.properties.dataFootnotes !== undefined || node.properties.dataFootnoteRef !== undefined)
  )
    return "";
  if (node.type === "element" && node.tagName === "blockquote") {
    const paragraph = node.children.find((child) => child.type === "element");
    const first = paragraph?.type === "element" && paragraph.tagName === "p" ? paragraph : null;
    const opening = first?.children[0];
    const alert = opening?.type === "text" ? GITHUB_ALERT_MARKER.exec(opening.value) : null;
    if (
      opening?.type === "text" &&
      alert &&
      (alert[0].endsWith("\n") || first?.children.length === 1)
    ) {
      opening.value = opening.value.slice(alert[0].length);
    }
  }
  const inline = node.type === "element" && INLINE_PARENTS.has(node.tagName);
  const text = node.children
    .map((child) => {
      const content = markdownNodeText(child);
      return inline && child.type === "element" && BLOCK_CHILDREN.has(child.tagName)
        ? ` ${content} `
        : content;
    })
    .join(inline ? "" : " ");
  // A thread autolink's only text is its URL.
  return node.type === "element" && node.tagName === "a" && parseThreadLinkHref(text) !== null
    ? "a thread"
    : text;
}

type PreviewOptions = { escapeHtml?: boolean; singleTilde?: boolean };

export function markdownPlainText(markdown: string, options?: PreviewOptions): string {
  return markdownNodeText(markdownTree(renderCodexDirectivesForCopy(markdown), options))
    .replace(/\s+/g, " ")
    .trim();
}

const PREVIEW_LIMIT = 1_500;

function previewPrefix(text: string) {
  return text.slice(
    0,
    splitsSurrogatePair(text, PREVIEW_LIMIT) ? PREVIEW_LIMIT - 1 : PREVIEW_LIMIT,
  );
}

function markdownMinimapPreview(markdown: string | null, options?: PreviewOptions) {
  if (markdown === null) return null;
  const compact = markdownPlainText(previewPrefix(markdown), options);
  return compact.length > 0 ? compact : null;
}

function userMessagePreview(text: string) {
  const references = [
    ...collectComposerContextReferences(text),
    ...collectAssistantCitations(text),
  ].sort((a, b) => a.start - b.start);
  const options = { escapeHtml: true, singleTilde: false };
  if (references.length === 0) return markdownMinimapPreview(text, options);
  const privateCharacter = /[\uE000-\uF8FF]/g;
  const literals = new Map<string, string>();
  const mask = (literal: string) => {
    const token = String.fromCharCode(0xe000 + literals.size);
    literals.set(token, literal);
    return token;
  };
  const raw = (from: number, to: number) =>
    text.slice(from, Math.min(to, from + PREVIEW_LIMIT + 1)).replace(privateCharacter, mask);
  let markdown = "";
  let cursor = 0;
  for (const reference of references) {
    markdown += raw(cursor, reference.start);
    if (markdown.length >= PREVIEW_LIMIT) break;
    const literal =
      "label" in reference ? reference.label : assistantCitationsToPlainText(reference.source);
    markdown += mask(literal.replace(/\s+/g, " ").trim());
    cursor = reference.end;
  }
  if (markdown.length < PREVIEW_LIMIT) markdown += raw(cursor, text.length);
  const preview = markdownMinimapPreview(markdown, options);
  const line = preview?.replace(privateCharacter, (token) => literals.get(token) ?? token);
  return line ? previewPrefix(line) : null;
}

export function resolveTimelineMinimapPreview(
  item: TimelineMinimapItem | null,
): TimelineMinimapItem | null {
  if (item === null) return null;
  return {
    ...item,
    userText: item.userText === null ? null : userMessagePreview(item.userText),
    assistantText: markdownMinimapPreview(item.assistantText),
  };
}
