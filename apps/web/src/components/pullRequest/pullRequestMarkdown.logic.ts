import { prepareMarkdownChunk, splitMarkdown } from "@cocode/shared/markdownChunks";
import { changeRequestReferenceAutolinker } from "@cocode/client-runtime/pull-request-references";
import { sourceControlClients } from "@cocode/client-runtime/source-control-clients";
import type { Nodes } from "hast";

import {
  splitPullRequestBody as splitBody,
  type PullRequestBodySegment as BodySegment,
} from "@cocode/client-runtime/pull-request-markdown";
import {
  markdownReferenceDefinitions,
  wordsHast,
  type MarkdownExtensions,
} from "~/markdown/wordsHast";

type FootnoteMode = NonNullable<MarkdownExtensions["footnotes"]>;
export type PullRequestBodySegment = BodySegment & { readonly footnotes?: FootnoteMode };

const MAX_FOOTNOTE_PREFIX_CHARS = 256 * 1024;

export function splitPullRequestBody(body: string): ReadonlyArray<PullRequestBodySegment> {
  let leading = 0;
  const segments = splitBody(body, (source) => {
    const definitions = markdownReferenceDefinitions(source);
    if (definitions.length > 0) leading = definitions.join("\n").length + 2;
    return definitions;
  });
  if (segments.length < 2 || !body.includes("[^")) return segments;
  const { footnotes } = splitMarkdown(body, 1, { math: false });
  if (!footnotes) return segments;
  const afterBlankLine = (start: number) => {
    let index = start - 1;
    while (body[index] === " " || body[index] === "\t") index--;
    if (body[index] !== "\n") return false;
    index--;
    if (body[index] === "\r") index--;
    while (body[index] === " " || body[index] === "\t") index--;
    return body[index] === "\n";
  };
  const prior: string[] = [];
  let budget = MAX_FOOTNOTE_PREFIX_CHARS;
  const prepare = (segment: BodySegment, cell: boolean): PullRequestBodySegment => {
    if (segment.kind === "table")
      return {
        ...segment,
        rows: segment.rows.map((row) =>
          row.map((item) => ({
            ...item,
            segments: item.segments.map((inner) => prepare(inner, true)),
          })),
        ),
      };
    if (segment.kind !== "markdown" || !segment.text.includes("[^") || budget < 0) return segment;
    if (cell && !afterBlankLine(segment.sourceOffset + leading)) return segment;
    budget -= footnotes.stubs.length;
    if (budget < 0) return segment;
    const probe = footnotes.stubs + "\n\n<!-- -->\n\n" + segment.text;
    const references = splitMarkdown(probe, 1, { math: false }).footnotes?.chunkRefs.flat();
    if (!references?.length) return segment;
    const chunk = prepareMarkdownChunk(segment.text, 1, "", {
      ...footnotes,
      chunkRefs: [prior, references],
    });
    budget -= chunk.offsetShift - footnotes.stubs.length;
    prior.push(...references);
    return {
      ...segment,
      text: chunk.text,
      sourceOffset: segment.sourceOffset - chunk.offsetShift,
      footnotes: chunk.footnotesMode ?? "omit",
    };
  };
  const prepared = segments.map((segment) => prepare(segment, false));
  if (budget < 0) return [{ kind: "markdown", id: "markdown:0", sourceOffset: 0, text: body }];
  if (prior.length === 0) return segments;
  return [
    ...prepared,
    { id: "footnotes", kind: "markdown", text: body, sourceOffset: 0, footnotes: "only" },
  ];
}

const NO_EXTENSIONS: MarkdownExtensions = {};
const markdownExtensions = new Map<string, MarkdownExtensions>();

/**
 * One extension object per repository, so every comment of a pull request shares one markdown
 * renderer and its parse cache instead of parsing again on each render.
 */
export function pullRequestMarkdownExtensions(
  changeRequest: { readonly provider: string; readonly url: string } | null,
): MarkdownExtensions {
  if (changeRequest === null) return NO_EXTENSIONS;
  const repositoryUrl = sourceControlClients.parseChangeRequestUrl(changeRequest.url)?.link
    .repositoryUrl;
  if (repositoryUrl === undefined) return NO_EXTENSIONS;
  const key = `${changeRequest.provider}\u0000${repositoryUrl}`;
  let extensions = markdownExtensions.get(key);
  if (extensions === undefined) {
    extensions = {
      changeRequest: {
        repositoryUrl,
        autolinks: changeRequestReferenceAutolinker(changeRequest),
      },
      githubEmoji: changeRequest.provider === "github",
    };
    markdownExtensions.set(key, extensions);
  }
  return extensions;
}

const footnoteExtensions = new WeakMap<MarkdownExtensions, Map<FootnoteMode, MarkdownExtensions>>();

export function pullRequestFootnoteExtensions(
  base: MarkdownExtensions = NO_EXTENSIONS,
  mode: FootnoteMode,
) {
  let modes = footnoteExtensions.get(base);
  if (!modes) {
    modes = new Map();
    footnoteExtensions.set(base, modes);
  }
  let extensions = modes.get(mode);
  if (!extensions) {
    extensions = { ...base, footnotes: mode };
    modes.set(mode, extensions);
  }
  return extensions;
}

const PREVIEW_MARKDOWN = {
  math: false,
  breaks: false,
  escapeHtml: false,
  insights: false,
  extensions: NO_EXTENSIONS,
};
const GITHUB_PREVIEW_MARKDOWN = {
  ...PREVIEW_MARKDOWN,
  extensions: { githubEmoji: true },
};

export const PREVIEW_BLOCK_TAGS: ReadonlySet<string> = new Set([
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "summary",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);

function commentPreviewText(node: Nodes): string {
  if (node.type === "text") return node.value;
  if (
    node.type === "element" &&
    (node.properties.dataFootnotes !== undefined || node.properties.dataFootnoteRef !== undefined)
  )
    return "";
  if (node.type === "element" && node.tagName === "img") {
    return typeof node.properties.alt === "string" ? " " + node.properties.alt + " " : " ";
  }
  if (!("children" in node)) return "";
  const text = node.children.map(commentPreviewText).join("");
  return node.type === "element" && PREVIEW_BLOCK_TAGS.has(node.tagName) ? ` ${text} ` : text;
}

export function pullRequestCommentPreview(body: string, provider: string): string {
  const options = provider === "github" ? GITHUB_PREVIEW_MARKDOWN : PREVIEW_MARKDOWN;
  return commentPreviewText(wordsHast(body, options)).replace(/\s+/gu, " ").trim();
}
