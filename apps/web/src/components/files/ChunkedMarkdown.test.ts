import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { setMarkdownTaskChecked } from "@cocode/shared/markdownTaskEdits";
import { countThreadSearchOccurrences } from "@cocode/shared/threadSearch";
import type { Element, Nodes } from "hast";
import { expect, it } from "vite-plus/test";

import { renderedMarkdownText } from "./ChunkedMarkdown";
import { findMarkdownFragment, type MarkdownPiece, markdownPieces } from "./markdownPieces";

const shownText = (markdown: string, windowsDrivePaths?: boolean, math = false) =>
  markdownPieces(markdown, math)
    .map((piece) =>
      renderedMarkdownText(piece.findTree, { cwd: "/repo", dir: "/repo", windowsDrivePaths }),
    )
    .join("\0");

const count = (markdown: string, query: string, math = false) =>
  countThreadSearchOccurrences(shownText(markdown, undefined, math), query);

it("[control:sync-markdown-50954] [control:sync-markdown-50965] counts a phrase across repeated spaces in a block, but not across two blocks", () => {
  expect(count("Please deploy  Café today", "deploy Café")).toBe(1);
  expect(count("deploy\n\nCafé", "deploy Café")).toBe(0);
  expect(
    count("Energy $E = mc^2$ holds.\n\n$$\n\\alpha\n$$", "Energy $E = mc^2$ holds", true),
  ).toBe(1);
  expect(count("Energy $E = mc^2$ holds.\n\n$$\n\\alpha\n$$", "holds. $$", true)).toBe(0);
});

it("[control:sync-markdown-52536] skips the footnotes label that only screen readers get", () => {
  const markdown = "Release notes are out.[^1]\n\n[^1]: Footnotes live here.";
  expect(count(markdown, "notes")).toBe(2);
  expect(count(markdown, "Footnotes")).toBe(1);
});

it("[control:sync-fix-53085-chunk] searches a descriptive file link's label, not its hidden filename", () => {
  const markdown = "[Get the `notes.ts` packet](/repo/cases.zip) and [notes.ts](/repo/notes.ts)";
  expect(shownText(markdown)).toBe("Get the notes.ts packet and notes.ts");
  expect(shownText("[Get ![the manifest](./manifest.json)](/repo/cases.zip)")).toBe(
    "Get the manifest",
  );
});

it.each([
  {
    name: "inline",
    markdown: "See `C:\\ci\\src\\app.ts`, `c:\\x\\app.ts` and `src/app.ts`.",
    windowsDrivePaths: false,
    text: "See C:\\ci\\src\\app.ts, c:\\x\\app.ts and app.ts.",
  },
  {
    name: "inline",
    markdown: "See `C:\\ci\\src\\app.ts`, `c:\\x\\app.ts` and `src/app.ts`.",
    windowsDrivePaths: true,
    text: "See app.ts · ci/src, app.ts · c:/x and app.ts · repo/src.",
  },
  {
    name: "prose",
    markdown: "See C:\\ci\\src\\app.ts, c:\\x\\app.ts and `src/app.ts`.",
    windowsDrivePaths: false,
    text: "See C:\\ci\\src\\app.ts, c:\\x\\app.ts and app.ts.",
  },
  {
    name: "prose",
    markdown: "See C:\\ci\\src\\app.ts, c:\\x\\app.ts and `src/app.ts`.",
    windowsDrivePaths: true,
    text: "See app.ts · ci/src, app.ts · c:/x and app.ts · repo/src.",
  },
  {
    name: "explicit link",
    markdown: "See [C:\\ci\\src\\app.ts](file:///C:/ci/src/app.ts) and `src/app.ts`.",
    windowsDrivePaths: false,
    text: "See app.ts · ci/src and app.ts · repo/src.",
  },
])(
  "handles $name drive paths when windowsDrivePaths is $windowsDrivePaths",
  ({ markdown, windowsDrivePaths, text }) => {
    expect(shownText(markdown, windowsDrivePaths)).toBe(text);
  },
);

const elements = (node: Nodes): Element[] =>
  node.type === "element"
    ? [node, ...node.children.flatMap(elements)]
    : node.type === "root"
      ? node.children.flatMap(elements)
      : [];
const find = (pieces: readonly MarkdownPiece[], matches: (node: Element) => boolean) =>
  pieces.flatMap((piece, index) =>
    elements(piece.tree)
      .filter(matches)
      .map((node) => ({ index, piece, node })),
  );
const filler = `${"Words. ".repeat(1200)}\n\n`;

it("resolves references, footnotes and repeated headings across the pieces of a file", () => {
  const pieces = markdownPieces(
    `# Setup\n\nSee [the docs][docs] and a note[^a].\n\n${filler}# Setup\n\nAgain[^a].\n\n${filler}[docs]: https://example.com/docs\n[^a]: Details.\n`,
    false,
  );
  const last = pieces.length - 1;
  expect(last).toBeGreaterThan(2);
  expect(find(pieces, (node) => node.properties.href === "https://example.com/docs")).toHaveLength(
    1,
  );
  expect(findMarkdownFragment(pieces, "#setup")).toEqual({ index: 0, id: "setup" });
  const second = requirePresent(findMarkdownFragment(pieces, "#setup-1"));
  expect(second.id).toBe("setup-1");
  expect(second.index).toBeGreaterThan(0);
  expect(findMarkdownFragment(pieces, "#user-content-fn-1")?.index).toBe(last);
  expect(findMarkdownFragment(pieces, "#user-content-fnref-1")?.index).toBe(0);
  expect(findMarkdownFragment(pieces, "#user-content-fnref-1-2")).toEqual({
    index: second.index,
    id: "user-content-fnref-1-2",
  });
  expect(findMarkdownFragment(pieces, "#missing")).toBeNull();
});

it("[control:sync-fix-50867] [control:sync-fix-51468] resolves links defined after quoted headings and fences", () => {
  const pieces = markdownPieces(
    [
      "[Heading][h] [Code][c] [Underlined][u]",
      filler,
      "> # Heading\n[h]: /heading",
      "> ```sh\n> npm i\n> ```\n[c]: /code",
      "> Heading\n> ===\n[u]: /underlined",
    ].join("\n\n"),
    false,
  );
  expect(
    find(pieces, (node) => node.tagName === "a").map(({ node }) => node.properties.href),
  ).toEqual(["/heading", "/code", "/underlined"]);
});

it("[control:sync-fix-50830] [control:sync-fix-51969] ignores footnotes in inline HTML, link destinations and titles", () => {
  const pieces = markdownPieces(
    `See [doc](/a/[^1] "See [^1]") <?x [^1] ?><![CDATA[ [^1] ]]><!X [^1]> and note[^1].\n\n${filler}[^1]: Details.`,
    false,
  );
  expect(find(pieces, (node) => node.properties.href === "#user-content-fn-1")).toHaveLength(1);
});

it.each([true, false])(
  "[control:sync-fix-50796] [control:sync-fix-50751] [control:sync-fix-50955] finds references outside inline TeX with math set to %s",
  (math) => {
    const pieces = markdownPieces(
      `$$x$$ after[^1] and \\(y[^1]\\).\n\n${filler}[^1]: Details.`,
      math,
    );
    expect(find(pieces, (node) => node.properties.href === "#user-content-fn-1")).toHaveLength(
      math ? 1 : 2,
    );
  },
);

it.each(["", "> "])(
  "[control:sync-fix-51449] [control:sync-fix-51517] keeps an inline expression in a footnote with prefix %j",
  (prefix) => {
    const pieces = markdownPieces(
      `See[^1].\n\n${filler}${prefix}[^1]: Footnote\n${prefix}$$x = 1$$ continues the note.`,
      true,
    );
    const notes = find(pieces, (node) => node.tagName === "section");
    expect(
      notes.map(({ node }) =>
        renderedMarkdownText({ type: "root", children: [node] }, { cwd: "/repo", dir: "/repo" }),
      ),
    ).toEqual([expect.stringContaining("continues the note.")]);
  },
);

it("[control:sync-fix-52642] [control:sync-fix-53426] keeps bracket math together and out of link destinations", () => {
  const pieces = markdownPieces(
    `[label]:\n\\[\nx = 1\n\ny = 2\n\\]\n\n${filler}[label] here`,
    true,
  );
  expect(find(pieces, (node) => node.tagName === "a")).toHaveLength(0);
  expect(
    find(pieces, (node) => typeof node.properties.dataThreadFindMath === "string").map(
      ({ node }) => node.properties.dataThreadFindMath,
    ),
  ).toEqual([expect.stringMatching(/x = 1[\s\S]+y = 2/)]);
});

it("[control:sync-fix-52975] keeps HTML after quoted math together without turning its text into a heading", () => {
  const pieces = markdownPieces(`${filler}> $$\n> x\n> $$\n<span>\n# literal\n</span>`, true);
  expect(find(pieces, (node) => node.tagName === "h1")).toHaveLength(0);
  expect(
    pieces.map(({ tree }) => renderedMarkdownText(tree, { cwd: "/repo", dir: "/repo" })),
  ).toContainEqual(expect.stringContaining("# literal"));
});

it("prefers the id a link names over an earlier one that only an older link form matches", () => {
  const pieces = markdownPieces(
    `# Deployment\n\n${filler}# User Content Deployment\n\n<a id="#topic">Topic</a>`,
    false,
  );
  expect(findMarkdownFragment(pieces, "#user-content-deployment")).toEqual({
    index: pieces.length - 1,
    id: "user-content-deployment",
  });
  expect(findMarkdownFragment(pieces, "#%23topic")?.id).toBe("#topic");
  expect(
    findMarkdownFragment(markdownPieces("# Deployment", false), "#user-content-deployment"),
  ).toEqual({ index: 0, id: "deployment" });
});

it("checks the task that was clicked, in any piece and in a footnote", () => {
  const file = `---\ntitle: Plan\n---\n\n- [ ] one\n\n${filler}Text[^a].\n\n> - [ ] two\n\n[^a]: Note\n\n    - [ ] three\n\n${filler}`;
  const boxes = find(markdownPieces(file, false), (node) => node.tagName === "input");
  expect(boxes.map(({ index }) => index > 0)).toEqual([false, true, true]);
  for (const [at, task] of ["one", "two", "three"].entries()) {
    const { piece, node } = requirePresent(boxes[at]);
    const offset = piece.start + requirePresent(requirePresent(node.position).start.offset);
    expect(setMarkdownTaskChecked(file, offset, true)).toBe(
      file.replace(`[ ] ${task}`, `[x] ${task}`),
    );
  }
});

it("drops unsafe link protocols", () => {
  const pieces = markdownPieces(
    `[a](javascript:alert(1)) <a href="javascript:alert(1)">b</a> [c][c]\n\n[c]: javascript:alert(1)`,
    false,
  );
  const links = find(pieces, (node) => node.tagName === "a");
  expect(links).toHaveLength(3);
  for (const { node } of links) expect(node.properties.href ?? "").toBe("");
});

it("cuts inside a wrapper around the whole file, and shows one huge block as text", () => {
  const code = "    x = 1\n".repeat(20_000);
  const pieces = markdownPieces(
    `<div align="center" id="top">\n\n${`${filler}## Part\n\n`.repeat(3)}\`\`\`py\n${code}\`\`\`\n\n</div>\n\nEnd`,
    false,
  );
  expect(pieces.length).toBeGreaterThan(4);
  const wrappers = find(pieces, (node) => node.tagName === "div");
  expect(wrappers.map(({ node }) => node.properties.align)).toEqual(
    pieces.slice(0, -1).map(() => "center"),
  );
  expect(wrappers.filter(({ node }) => node.properties.id !== undefined)).toHaveLength(1);
  expect(pieces.flatMap((piece) => piece.plainText ?? [])).toEqual([code.trimEnd()]);
});
