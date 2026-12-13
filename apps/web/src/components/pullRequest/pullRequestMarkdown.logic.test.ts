import type { Element, Root } from "hast";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast } from "~/markdown/wordsHast";
import {
  pullRequestCommentPreview,
  splitPullRequestBody,
  type PullRequestBodySegment,
  pullRequestMarkdownExtensions,
} from "./pullRequestMarkdown.logic";

function links(markdown: string) {
  const extensions = pullRequestMarkdownExtensions({
    provider: "github",
    url: "https://github.com/team/repo/pull/8",
  });
  const tree = wordsHast(markdown, {
    math: false,
    breaks: false,
    escapeHtml: false,
    insights: false,
    extensions,
  });
  const found: Array<[string, unknown, unknown]> = [];
  const visit = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== "element") continue;
      if (child.tagName === "a") {
        const label = child.children[0];
        found.push([
          label?.type === "text" ? label.value : "",
          child.properties.href,
          child.properties.dataPullRequestAutolink,
        ]);
      }
      visit(child);
    }
  };
  visit(tree);
  return found;
}

describe("pullRequestMarkdownExtensions", () => {
  it("links the host's references in prose and leaves links and code alone", () => {
    expect(links("Fixes #12 in **abcdef1**. [#13](https://example.com) `#14`")).toEqual([
      ["#12", "https://github.com/team/repo/issues/12", "reference"],
      ["abcdef1", "https://github.com/team/repo/commit/abcdef1", "commit"],
      ["#13", "https://example.com", undefined],
    ]);
  });
});

describe("pullRequestCommentPreview", () => {
  it("[control:sync-fix-52438] leaves footnotes out of the collapsed comment", () => {
    expect(
      pullRequestCommentPreview(
        "Guard the null case[^1].\n\n[^1]: Seen in production logs.",
        "github",
      ),
    ).toBe("Guard the null case.");
  });

  it.each([
    ['Linux<img src="linux.svg">Windows', "Linux Windows"],
    ['Fixed.<img alt="Screenshot" src="a.png">Done', "Fixed. Screenshot Done"],
  ])("[control:sync-fix-53926] keeps words separate around an image in %s", (body, expected) => {
    expect(pullRequestCommentPreview(body, "github")).toBe(expected);
  });

  it.each([
    ["<!-- hidden -->\n> [!WARNING]\n**Guard** [this](https://example.com).", "Guard this."],
    [
      '<a href="https://example.com"><img src="badge.svg" /></a>\n<strong>Tasks keep the wrong computer</strong>',
      "Tasks keep the wrong computer",
    ],
    [
      "<details><summary>Review &amp; fixes</summary><p>First<br>Second</p></details>",
      "Review & fixes First Second",
    ],
    ['<p title="value > limit">Keep <strong>this</strong> readable.</p>', "Keep this readable."],
    [
      "Use `<div>` and `Promise<void>`.\n\n```html\n<span>example</span>\n```",
      "Use <div> and Promise<void>. <span>example</span>",
    ],
    ["![badge](https://example.com/badge.svg) **Review**", "badge Review"],
    ["```md\n[!TIP]\n> [!WARNING]\n```\n\n    [!NOTE]", "[!TIP] > [!WARNING] [!NOTE]"],
    [
      "Review :codex-file-citation{purpose='output'} safely.",
      "Review :codex-file-citation{purpose='output'} safely.",
    ],
    [":codex-followup[Prepare **print** version]", ":codex-followup[Prepare **print** version]"],
    ["Approved :thumbsup: `:warning:`", "Approved 👍 :warning:"],
    ["Approved :thumbsup:", "Approved :thumbsup:", "gitlab"],
  ])("extracts readable text from %s", (body, expected, provider = "github") => {
    expect(pullRequestCommentPreview(body, provider)).toBe(expected);
  });
});

function renderFootnotes(segment: PullRequestBodySegment | undefined) {
  if (segment?.kind !== "markdown") return { anchors: [], text: "" };
  const tree = wordsHast(segment.text, {
    math: false,
    breaks: false,
    escapeHtml: false,
    insights: false,
    extensions: segment.footnotes ? { footnotes: segment.footnotes } : {},
  });
  const anchors: Array<[unknown, unknown]> = [];
  let text = "";
  const visit = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type === "text") text += child.value;
      if (child.type !== "element") continue;
      if (child.tagName === "a") anchors.push([child.properties.id, child.properties.href]);
      visit(child);
    }
  };
  visit(tree);
  return { anchors, text };
}

it("[control:sync-fix-51595] numbers a footnote cited in a media table cell where the cell sits", () => {
  const table = ["<table>", "<tr><td>", "", "Before[^a]", "", "</td><td>", ""];
  const video = ["https://example.com/after.mp4", "", "</td></tr>", "</table>", ""];
  const body = [...table, ...video, "Then[^b].", "", "[^a]: First", "", "[^b]: Second"];
  const segments = splitPullRequestBody(body.join("\n"));
  const cell = segments[0]?.kind === "table" ? segments[0].rows[0]?.[0]?.segments[0] : undefined;
  expect(renderFootnotes(cell).anchors).toEqual([
    ["user-content-user-content-fnref-1", "#user-content-fn-1"],
  ]);
  expect(renderFootnotes(segments[1]).anchors).toEqual([
    ["user-content-user-content-fnref-2", "#user-content-fn-2"],
  ]);
  expect(renderFootnotes(segments[2]).text).toMatch(/First.*Second/su);

  const moved = splitPullRequestBody(
    [
      "See[^a]",
      "",
      "https://example.org/demo.mp4",
      "",
      "Again[^a] and then[^b]",
      "",
      "[^a]: First",
      "",
      "[^b]: Second",
    ].join("\n"),
  );
  expect(renderFootnotes(moved[2]).anchors).toEqual([
    ["user-content-user-content-fnref-1-2", "#user-content-fn-1"],
    ["user-content-user-content-fnref-2", "#user-content-fn-2"],
  ]);
  const later = moved[2];
  if (later?.kind !== "markdown") throw new Error("Missing second citation");
  expect(later.sourceOffset + later.text.indexOf("Again")).toBe(
    "See[^a]\n\nhttps://example.org/demo.mp4\n\n".length,
  );

  const longBody = "See[^a]\n\nhttps://example.org/demo.mp4\n\n".repeat(340) + "[^a]: First";
  expect(splitPullRequestBody(longBody)).toEqual([
    { kind: "markdown", id: "markdown:0", text: longBody, sourceOffset: 0 },
  ]);

  const cellOnly = [...table, ...video, "[^a]: First"].join("\n");
  expect(renderFootnotes(splitPullRequestBody(cellOnly).at(-1)).text).toContain("First");

  const raw = ["<table>", "<tr><td>Before[^a]</td><td>", "", ...video, "Then[^a] and[^b]."];
  const rawCell = splitPullRequestBody([...raw, "", "[^a]: First", "", "[^b]: Second"].join("\n"));
  expect(rawCell[0]?.kind === "table" && rawCell[0].rows[0]?.[0]?.segments[0]).toMatchObject({
    text: "Before[^a]",
  });
  expect(renderFootnotes(rawCell[1]).anchors).toEqual([
    ["user-content-user-content-fnref-1", "#user-content-fn-1"],
    ["user-content-user-content-fnref-2", "#user-content-fn-2"],
  ]);
});
