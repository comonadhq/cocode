import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it } from "vite-plus/test";

import { toHtml } from "hast-util-to-html";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import {
  buildMarkdownFootnotesSection,
  findFootnoteRefChunkIndex,
  LARGE_MARKDOWN_CHUNK_MAX_CHARS,
  prepareMarkdownChunk,
  splitMarkdown,
  withMarkdownDefinitions,
} from "./markdownChunks.ts";
import { taskListMarkerOffset } from "./markdownTaskEdits.ts";

const splitLargeMarkdown = (text: string, targetChars?: number) =>
  splitMarkdown(text, targetChars).chunks;

const starts = (text: string) =>
  splitLargeMarkdown(text, 1).map((chunk) => chunk.text.split("\n")[0]);

describe("splitMarkdown", () => {
  it("cuts only where a new top-level block starts, and keeps every byte", () => {
    const text = [
      "# Title",
      "Intro paragraph",
      "",
      "- item one",
      "",
      "  continued item",
      "- item two",
      "",
      "2. ordered",
      "",
      "```md",
      "# not a heading",
      "",
      "Not a paragraph",
      "```",
      "",
      "> quote",
      "",
      "Closing paragraph",
      "## Next",
      "---",
      "",
      "| a | b |",
    ].join("\n");
    const chunks = splitLargeMarkdown(text, 1);
    expect(chunks.map((chunk) => chunk.text).join("\n")).toBe(text);
    expect(chunks.reduce((sum, chunk) => sum + chunk.lines, 0)).toBe(text.split("\n").length);
    expect(starts(text)).toEqual([
      "# Title",
      "```md",
      "> quote",
      "Closing paragraph",
      "## Next",
      "| a | b |",
    ]);
  });

  it("keeps a fence open until a matching closer", () => {
    const text = ["````", "```", "", "# inside", "````", "", "after"].join("\n");
    expect(starts(text)).toEqual(["````", "after"]);
  });

  it("still closes fences and recognizes blank lines with ASCII spaces, tabs, and CRLF", () => {
    const fence = ["```md", "x".repeat(4100), "``` \t", "# heading"].join("\r\n");
    expect(splitLargeMarkdown(fence).map((chunk) => chunk.text.split("\r\n")[0])).toEqual([
      "```md",
      "# heading",
    ]);

    const prose = ["a".repeat(4100), " \t", "next paragraph"].join("\r\n");
    expect(splitLargeMarkdown(prose).map((chunk) => chunk.text.split("\r\n")[0])).toEqual([
      "a".repeat(4100),
      "next paragraph",
    ]);

    const htmlBlock = ["<div>", "x".repeat(4100), " \t", "# heading"].join("\r\n");
    expect(splitLargeMarkdown(htmlBlock).map((chunk) => chunk.text.split("\r\n")[0])).toEqual([
      "<div>",
      "# heading",
    ]);
  });

  it("[control:sync-fix-52642] keeps HTML blocks and display math open across blank lines", () => {
    const text = [
      "<!--",
      "",
      "# hidden",
      "-->",
      "",
      "$$",
      "",
      "Inside math",
      "$$",
      "",
      "\\[",
      "",
      "\\] stays open",
      "",
      "Inside bracket math",
      "y = 2 \\]",
      "",
      "<pre>",
      "",
      "Preformatted",
      "</pre>",
      "",
      "<!-- one line -->",
      "",
      "<div>",
      "# literal",
      "</div>",
      "",
      '<p class="lead">text',
      "# literal",
      "</p>",
      "",
      '<span class="box">',
      "# literal",
      "</span>",
      "",
      "<details>",
      "<summary>Answer</summary>",
      "",
      "Inside details",
      "",
      "</details>",
      "",
      "<table><tr><td>",
      "",
      "```ts",
      "inside a cell",
      "```",
      "",
      "</td></tr></table>",
      "",
      '<ol start="10">',
      "",
      "<li>one</li>",
      "",
      "<li>two</li>",
      "",
      "</ol>",
      "",
      "```html",
      "<details>",
      "```",
      "",
      "after",
    ].join("\n");
    expect(starts(text)).toEqual(["<!--", "```html", "after"]);
    const multiline = [
      "<details",
      '  class="faq"><!-- </details> -->',
      "",
      "Inside details",
      "",
      "</details>",
      "",
      "after",
    ].join("\n");
    expect(starts(multiline)).toEqual(["<details", "after"]);
    const unclosed = ["<details>", "", "x".repeat(32 * 1024), "", "after"].join("\n");
    expect(starts(unclosed)).toEqual(["<details>", "after"]);
    const head = ["<details>", "", "a".repeat(8 * 1024), "", ""].join("\n");
    const longLine = "x".repeat(LARGE_MARKDOWN_CHUNK_MAX_CHARS - head.length);
    expect(starts(head + longLine)).toEqual(["<details>"]);
    expect(starts(`${head}${longLine}x`)).toEqual(["<details>", `${longLine}x`]);
    expect(starts(`${head}\`\`\`json\n${longLine}\n\`\`\`\n\n</details>`)).toEqual([
      "<details>",
      "```json",
    ]);
  });

  it("waits for the target size before cutting", () => {
    const text = ["# a", "", "b", "", "# c", "", "d"].join("\n");
    expect(splitLargeMarkdown(text, 6).map((chunk) => chunk.text)).toEqual([
      "# a\n\nb\n",
      "# c\n\nd",
    ]);
  });

  it("keeps leading frontmatter in the first piece", () => {
    const text = ["---", "title: x", "", "# not a heading", "---", "", "# Heading"].join("\n");
    expect(starts(text)).toEqual(["---", "# Heading"]);
  });

  it("cuts after a leading horizontal rule with no frontmatter closer", () => {
    const md =
      "---\n\n" +
      Array.from({ length: 300 }, (_, i) => `## Part ${i}\n${"a".repeat(450)}`).join("\n\n");
    const { chunks } = splitMarkdown(md);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.text.length <= LARGE_MARKDOWN_CHUNK_MAX_CHARS)).toBe(true);
    expect(chunks.map((chunk) => chunk.text).join("\n")).toBe(md);
  });

  it("keeps list sample definitions literal and retains outside definitions", () => {
    for (const listFence of [
      "- ```md\n\n  [fake]: /wrong\n  ```",
      "-\t```md\n\n    [fake]: /wrong\n    ```",
      "* ````md\n  ```\n\n  [fake]: /wrong\n  ````",
      "2. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "1. First\n2. ```md\n\n   [fake]: /wrong\n   ```",
      "1.\tFirst\n2. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "1. First\n\n   continuation\n2. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "1. First\n   - nested\n\n   outer continuation\n2. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "1. First\nlazy continuation\n2. ```md\n\n   [fake]: /wrong\n   ```",
      "1. --\nlazy continuation\n2. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "+\n2. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "1. First\n2.\n3. ~~~md\n\n   [fake]: /wrong\n   ~~~",
      "- ```md\n\tcode\n\n  [fake]: /wrong\n  ```",
    ]) {
      expect(splitMarkdown(`${listFence}\n\n[fake]`).definitions).toBe("");
    }
    // "2." cannot interrupt a paragraph, and a less-indented line ends the list item's fence.
    expect(splitMarkdown("Text\n2. ```md\n\n   [real]: /right\n\n[real]").definitions).toBe(
      "[real]: /right",
    );
    expect(splitMarkdown("- item\n  2. ~~~md\n[fake]: /wrong\n\n[fake]").definitions).toBe("");
    for (const text of [
      "- item\n<pre></pre>\nparagraph\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "- item\n<!-- comment -->\nparagraph\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "- item\n> quote\nparagraph\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "1. First\n\nparagraph\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "1. First\n   --\nparagraph\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "paragraph\n+\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "1. ```md\n   x\n   ```\nparagraph\n2. ~~~md\n\n   [real]: /right\n\n[real]",
      "123. ~~~\n\t\tcode\n     ~~~\n[real]: /right\n\n[real]",
      "1.\t```md\n\t```\n[real]: /right\n\n[real]",
    ]) {
      const result = splitMarkdown(text, 1);
      expect(result.definitions).toBe("[real]: /right");
      expect(result.chunks.map((chunk) => chunk.text).join("\n")).toBe(text);
    }
    expect(splitMarkdown("- ```md\n\n  [fake]: /wrong\n[real]: /right").definitions).toBe(
      "[real]: /right",
    );
    const multilineAfterListFence =
      "- ```md\n\n  [fake]:\n    /wrong\n  ```\n[real]:\n  /right\n\n[fake] [real]";
    expect(splitMarkdown(multilineAfterListFence, 1).definitions).toBe("[real]:\n  /right");
  });

  it.each(["", " ", "  ", "   "])(
    "[control:sync-fix-50867] [control:sync-fix-51468] collects link definitions outside code with fence indent %j",
    (indent) => {
      const text = [
        "[![badge][b]][site]",
        "",
        "```md",
        "[fake]: /not-a-definition",
        "```",
        "",
        "Paragraph",
        "[inline]: /continues-the-paragraph",
        "",
        "[site]: https://example.com",
        "[b]: https://example.com/badge.svg 'Badge'",
        "[^note]: a footnote",
        "",
        '[x]: /url "title" is paragraph text',
        "",
        "# Heading",
        "[h]: /after-heading",
        "",
        "---",
        "[t]: /after-break",
        "",
        "> # Note",
        "[qh]: /after-a-quoted-heading",
        "",
        "> ```sh",
        "> npm i",
        "> ```",
        "[qf]: /after-a-quoted-fence",
        "",
        "> ```",
        "> $$",
        "> ```",
        "[qfm]: /after-a-quoted-fence-with-dollars",
        "",
        "> ***",
        "[qt]: /after-a-quoted-break",
        "",
        "> Quoted text",
        "[qp]: /continues-the-quoted-paragraph",
        "",
        "> Quoted text",
        ">\t  # not a heading",
        "[qtab]: /continues-the-quoted-paragraph",
        "",
        "$$",
        "> # $$ trailing",
        "[qmath]: /continues-the-math-paragraph",
        "",
        "> $$",
        "> > # Note",
        "[qdollar]: /continues-the-quoted-math-paragraph",
        "",
        "> Quoted heading",
        "with a lazy line",
        "> ===",
        "[qs]: /after-a-quoted-setext-heading",
        "",
        "> - quoted item",
        "with a lazy line",
        "> continued",
        "> ===",
        "[ql]: /continues-the-quoted-list-item",
        "",
        "> [qd]: /a-quoted-definition",
        "> ===",
        "[qx]: /continues-the-quoted-paragraph",
        "",
        "===",
        "[p]: /paragraph-text",
        "",
        `${indent}\`\`\`sh`,
        "npm install",
        `${indent}\`\`\``,
        "[fence]: /after-fence",
        "~~~",
        "~~~",
        "Text after a fence",
        "[q]: /continues-the-paragraph",
        "",
        "$$",
        "x",
        "$$ trailing",
        "[math]: /inside-math",
        "",
        "<!-->",
        "```",
        "-->",
        "```",
        "[comment]: /after-a-closed-comment",
        "```",
        "[code]: /inside-a-fence-after-a-comment",
        "```",
        "",
        `${indent}<!-- Links`,
        `${indent}[hidden]: /inside-a-comment`,
        `${indent}-->`,
        "[html]: /after-an-html-block",
        "",
        `${indent}<!-- Links -->`,
        "[one-line]: /after-a-one-line-comment",
        "",
        `${indent}<pre></pre>`,
        "[pre]: /after-a-one-line-html-block",
        "",
        "- ```md",
        "  ~~~",
        "  ~~~",
        "  [list]: /inside-a-list-fence",
        "  ```",
      ].join("\n");
      expect(splitMarkdown(text).definitions).toBe(
        "[site]: https://example.com\n[b]: https://example.com/badge.svg 'Badge'\n[h]: /after-heading\n[t]: /after-break\n[qh]: /after-a-quoted-heading\n[qf]: /after-a-quoted-fence\n[qfm]: /after-a-quoted-fence-with-dollars\n[qt]: /after-a-quoted-break\n[qs]: /after-a-quoted-setext-heading\n[fence]: /after-fence\n[comment]: /after-a-closed-comment\n[html]: /after-an-html-block\n[one-line]: /after-a-one-line-comment\n[pre]: /after-a-one-line-html-block",
      );
      const frontmatter = ["---", "title: x", "...", "[fm]: /after-frontmatter", "", "# A"];
      expect(splitMarkdown(frontmatter.join("\n")).definitions).toBe("[fm]: /after-frontmatter");
      const unclosed = ["---", ...Array<string>(1000).fill("text"), "[u]: /paragraph-text"];
      expect(splitMarkdown(unclosed.join("\n")).definitions).toBe("");
      expect(splitMarkdown("---\n[rule]: /after-leading-rule\n\n# A").definitions).toBe(
        "[rule]: /after-leading-rule",
      );
      const unbalanced = [
        "[x]: /docs/example)",
        "[after]: /continues-paragraph",
        "",
        "[open]: /docs/example(",
        "",
        "[bs]: /docs/example\\\\)",
        "",
        "[balanced]: /docs/example(a(b))",
        "[escaped]: /docs/example\\)",
        "[angle]: </docs/example)>",
      ];
      expect(splitMarkdown(unbalanced.join("\n")).definitions).toBe(
        "[balanced]: /docs/example(a(b))\n[escaped]: /docs/example\\)\n[angle]: </docs/example)>",
      );
    },
  );
});

describe("withMarkdownDefinitions", () => {
  const html = (text: string) => {
    const processor = unified().use(remarkParse).use(remarkRehype);
    return toHtml(processor.runSync(processor.parse(text)));
  };

  it("keeps the first document definition ahead of later chunk definitions", () => {
    const text = "[id]: /first\n\n" + "x".repeat(4100) + "\n\n# Next\n[id]: /later\n\n[id]";
    const { chunks, definitions } = splitMarkdown(text);
    expect(html(text)).toContain('href="/first"');
    expect(chunks).toHaveLength(2);
    expect(html(withMarkdownDefinitions(chunks[1]!.text, definitions))).toContain('href="/first"');
    expect(chunks.map((chunk) => chunk.text).join("\n")).toBe(text);
  });

  it("keeps frontmatter hidden and task offsets shifted by exactly the prefix", () => {
    const text = "\uFEFF---\r\ntitle: hidden\r\n---\r\n\r\n[ref]: /x\r\n\r\n- [ ] task";
    const { definitions } = splitMarkdown(text);
    const rendered = withMarkdownDefinitions(text, definitions);
    expect(html(rendered)).not.toContain("hidden");
    const list = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .parse(rendered)
      .children.find((node) => node.type === "list");
    const marker = taskListMarkerOffset(rendered, list!.position!.start.offset!);
    expect(marker! - (definitions.length + 2)).toBe(text.indexOf("[ ]"));
  });
});

describe("chunked Markdown footnotes", () => {
  it("keeps footnotes undefined for single-chunk files and unreferenced definitions", () => {
    const small = "A footnote reference.[^1]\n\n[^1]: The footnote text.\n";
    expect(splitMarkdown(small).footnotes).toBeUndefined();

    const unreferenced = [
      "Intro paragraph.",
      "",
      ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ${"Lorem ipsum. ".repeat(12)}`),
      "",
      "[^unused]: Never referenced.",
    ].join("\n");
    const split = splitMarkdown(unreferenced);
    expect(split.chunks.length).toBeGreaterThan(1);
    expect(split.footnotes).toBeUndefined();
  });

  it.each(["$$x$$ after[^1]", "$$$x$$$ after[^1]", "  $$x$$ after[^1]"])(
    "[control:sync-fix-50796] finds a footnote after inline math in %s",
    (line) => {
      const filler = "filler paragraph text.\n\n".repeat(10);
      const text = `${filler}${line}\n\n${filler}[^1]: note\n`;
      expect(splitMarkdown(text, 100).footnotes?.chunkRefs.flat()).toEqual(["1"]);
    },
  );
  it("[control:sync-fix-50830] [control:sync-fix-51969] collects footnote definitions and per-chunk references across pieces", () => {
    const paragraphs = Array.from(
      { length: 60 },
      (_, i) =>
        `Paragraph ${i}. ${"Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(2)}`,
    );
    const text = [
      "A footnote reference.[^1] Escaped \\[^1], code `[^1]`, [link](https://example.com/[^1]), HTML <?x [^1] ?><![CDATA[ [^1] ]]><!X [^1]>.",
      `[a](/u "See [^1]") [b](/u 'See [^1]') [c](/u (See [^1])) [d](<a b> "[^1]") [e]( /u#[^1] )`,
      "[f](https://en.wikipedia.org/wiki/Markdown_(markup)#[^1])",
      "",
      ...paragraphs.slice(0, 35).flatMap((p) => [p, ""]),
      'Second [ref[^note]](/u "[^1]") and repeat[^1].',
      "",
      ...paragraphs.slice(35).flatMap((p) => [p, ""]),
      "```md",
      "[^fake]: inside code fence",
      "```",
      "",
      "[^1]: The footnote text.",
      "    Second paragraph of footnote 1.",
      "",
      "[^note]: First note definition.",
      "",
      "[^note]: Duplicate ignored.",
    ].join("\n");

    const { chunks, definitions, footnotes } = splitMarkdown(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((chunk) => chunk.text).join("\n")).toBe(text);
    expect(footnotes).toBeDefined();
    expect(footnotes!.stubs).toBe("[^1]: .\n[^note]: .");
    expect(footnotes!.definitions).toBe(
      "[^1]: The footnote text.\n    Second paragraph of footnote 1.\n\n[^note]: First note definition.",
    );
    expect(footnotes!.chunkRefs.flat()).toEqual(["1", "note", "1"]);

    const firstRefChunk = footnotes!.chunkRefs.findIndex((refs) => refs.length > 0);
    const secondRefChunk = footnotes!.chunkRefs.findIndex(
      (refs, index) => index > firstRefChunk && refs.length > 0,
    );
    expect(firstRefChunk).toBe(0);
    expect(secondRefChunk).toBeGreaterThan(0);

    const preparedFirst = prepareMarkdownChunk(
      chunks[firstRefChunk]!.text,
      firstRefChunk,
      definitions,
      footnotes,
    );
    expect(preparedFirst.footnotesMode).toBe("omit");

    const preparedSecond = prepareMarkdownChunk(
      chunks[secondRefChunk]!.text,
      secondRefChunk,
      definitions,
      footnotes,
    );
    expect(preparedSecond.footnotesMode).toBe("omit-seeded");
    expect(preparedSecond.text).toContain("[^1]\n\n");

    const section = buildMarkdownFootnotesSection(definitions, footnotes)?.text;
    expect(section).toContain("[^1] [^note] [^1]");
    expect(section).toContain("Second paragraph of footnote 1.");
    expect(section).not.toContain("Duplicate ignored.");

    expect(findFootnoteRefChunkIndex(footnotes!, 1, 1)).toBe(firstRefChunk);
    expect(findFootnoteRefChunkIndex(footnotes!, 2, 1)).toBe(secondRefChunk);
    expect(findFootnoteRefChunkIndex(footnotes!, 1, 2)).toBe(secondRefChunk);
    expect(findFootnoteRefChunkIndex(footnotes!, 1, 3)).toBeNull();
  });

  it.each([
    ["a self-closed double-dollar line", "$$ x[^1] $$\nthen[^2].", ["1", "2"]],
    ["prose after an unclosed double-dollar line", "$$ x\n\nthen[^1] and[^2].", ["1", "2"]],
    ["inline dollars", "See $x[^1]$ and real[^2].", ["1", "2"]],
    ["a table with a literal dollar", "| a | b |\n| --- | --- |\n| $x[^1]$ | [^2] |", ["1", "2"]],
  ] as const)(
    "[control:sync-fix-50955] counts references with math off in %s",
    (_name, body, refs) => {
      const text =
        body + "\n\n" + "filler paragraph text.\n\n".repeat(10) + "[^1]: first\n[^2]: second\n";
      expect(splitMarkdown(text, 100, { math: false }).footnotes?.chunkRefs.flat()).toEqual(refs);
    },
  );
  it.each([
    [
      "multiline TeX math in prose",
      "See \\( x\n[^1] \\) and \\[\ny[^1]\n\\] plus[^2].",
      ["2"],
      true,
    ],
    ["escaped backslash before TeX paren", "See \\\\( x[^1] \\) and real[^2].", ["1", "2"], true],
    ["TeX math in prose", "See \\( x[^1] \\) and \\[ y[^2] \\].", ["1", "2"], false],
  ] as const)(
    "[control:sync-fix-50751] counts prose references in %s",
    (_name, body, refs, math) => {
      const text =
        body + "\n\n" + "filler paragraph text.\n\n".repeat(10) + "[^1]: first\n[^2]: second\n";
      expect(splitMarkdown(text, 100, { math }).footnotes?.chunkRefs.flat()).toEqual(refs);
    },
  );
  it("[control:sync-fix-50894] finds footnotes after a double-dollar opener whose closing line carries text", () => {
    const filler = "filler paragraph text.\n\n".repeat(10);
    const notes = "[^1]: note\n[^2]: hidden\n";
    const inline = `${filler}$$x[^2]\ny$$ z[^1]\n\n${filler}${notes}`;
    expect(splitMarkdown(inline, 100).footnotes?.chunkRefs.flat()).toEqual(["1"]);
    const code = `${filler}$$x\n\n    [^2]\n\n$$ z\n\nSee[^1].\n\n${filler}${notes}`;
    expect(splitMarkdown(code, 100).footnotes?.chunkRefs.flat()).toEqual(["1"]);
  });

  it("[control:sync-fix-51449] keeps a footnote line that starts with inline double-dollar math in its definition", () => {
    const filler = "Filler words here. ".repeat(300);
    const text = `Body ref[^1].\n\n${filler}\n\n[^1]: Footnote one\n$$x = 1$$ continues the note.\n`;

    const { chunks, definitions, footnotes } = splitMarkdown(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(requirePresent(footnotes).definitions).toBe(
      "[^1]: Footnote one\n$$x = 1$$ continues the note.",
    );
    expect(buildMarkdownFootnotesSection(definitions, footnotes)?.text).toContain(
      "$$x = 1$$ continues the note.",
    );
  });

  it.each(["[^1]: # Heading", "[^1]: Footnote one\n    # Heading"])(
    "leaves an inline double-dollar math paragraph after a footnote ending in a heading in the body: %j",
    (definition) => {
      const filler = "Filler words. ".repeat(500);
      const text = `Body ref[^1].\n\n${filler}\n\n${definition}\n$$x = 1$$ body reference[^2].\n\n[^2]: Second note.\n`;

      const { footnotes } = splitMarkdown(text);
      expect(requirePresent(footnotes).chunkRefs).toEqual([["1"], ["2"]]);
      expect(requirePresent(footnotes).definitions).toBe(`${definition}\n\n[^2]: Second note.`);
    },
  );

  it.each([
    ["> [^1]: Footnote one\n> $$x = 1$$ continues the note.", false],
    ["> [^1]: Footnote one\n> $$x = 1$$ continues the note.", true],
    ["> [^1]: Footnote one\n$$x = 1$$ continues the note.", false],
    ["> [^1]: Footnote one\n$$x = 1$$ continues the note.", true],
  ] as const)(
    "[control:sync-fix-51517] keeps a quoted footnote line that starts with inline double-dollar math: %j, math %s",
    (note, math) => {
      const filler = "Filler words here. ".repeat(300);
      const { chunks, definitions, footnotes } = splitMarkdown(
        `Body ref[^1].\n\n${filler}\n\n${note}\n`,
        undefined,
        { math },
      );
      expect(chunks.length).toBeGreaterThan(1);
      expect(requirePresent(footnotes).definitions).toBe(note);
      expect(buildMarkdownFootnotesSection(definitions, footnotes)?.text).toContain(
        "$$x = 1$$ continues the note.",
      );
    },
  );

  it("[control:sync-fix-52975] keeps raw HTML after quoted display math in one chunk when math HTML blocks are on", () => {
    const text = ["Intro", "> $$", "> x", "> $$", "<span>", "# literal", "</span>"].join("\n");
    const split = (mathHtmlBlocks: boolean) =>
      splitMarkdown(text, 1, { mathHtmlBlocks }).chunks.map((chunk) => chunk.text);
    expect(split(true)).toEqual([text]);
    expect(split(false)).toEqual(["Intro\n> $$\n> x\n> $$\n<span>", "# literal\n</span>"]);
  });

  it("[control:sync-fix-53426] does not share a bracket math opener as a definition destination when web math is on", () => {
    const text = "[label]:\n\\[\nx = 1\n\\]\n\n[label] here";
    expect(splitMarkdown(text, 1, { math: true, mathHtmlBlocks: true }).definitions).toBe("");
    expect(splitMarkdown(text, 1).definitions).toBe("[label]:\n\\[");
  });
  it("uses the real quoted note and preserves its source offsets beyond quoted code", () => {
    const code = "> ~~~\n> [^1]: wrong\n> ~~~";
    const note = "> [^1]: right\n> $$x$$ remains";
    const text =
      "See[^1].\n\n" + "filler words.\n\n".repeat(24) + code + "\n\n" + note + "\n\nOutside";
    const { footnotes } = splitMarkdown(text, 100);
    expect(footnotes?.definitions).toBe(note);
    expect(footnotes?.definitionSpans).toEqual([[text.indexOf(note), note.length]]);
  });

  it("keeps task list offsets exact when footnote seed prefix is prepended", () => {
    const filler = Array.from({ length: 40 }, (_, i) => `Section ${i} ${"x".repeat(120)}`).join(
      "\n\n",
    );
    const text = [
      "[site]: https://example.com",
      "",
      "Lead[^1] with [site].",
      "",
      filler,
      "",
      "- [ ] task in chunk with seeded ref[^1]",
      "",
      "[^1]: Footnote body.",
    ].join("\n");
    const { chunks, definitions, footnotes } = splitMarkdown(text);
    const taskChunkIndex = chunks.findIndex((chunk) => chunk.text.includes("- [ ] task"));
    expect(taskChunkIndex).toBeGreaterThan(0);
    const prepared = prepareMarkdownChunk(
      chunks[taskChunkIndex]!.text,
      taskChunkIndex,
      definitions,
      footnotes,
    );
    const list = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .parse(prepared.text)
      .children.find((node) => node.type === "list");
    const marker = taskListMarkerOffset(prepared.text, list!.position!.start.offset!);
    let chunkStart = 0;
    for (let i = 0; i < taskChunkIndex; i++) {
      chunkStart += chunks[i]!.text.length + 1;
    }
    expect(chunkStart + marker! - prepared.offsetShift).toBe(text.indexOf("[ ]"));
  });

  it("counts references followed by ':' or '(', skips inline math, and stays linear", () => {
    const filler = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i}. ${"word ".repeat(25)}`,
    ).join("\n\n");
    const text = [
      "As noted[^a]: see this. Quote.[^b](emphasis added) and [^c](https://example.com). Math $x[^a]y$.",
      "",
      // Unclosed marks rescanned from each opener took seconds; nested quotes took minutes.
      `${"> ".repeat(40)}x[^b]: t`,
      "",
      `[^c] ${"](( ".repeat(20000)}`,
      "",
      `[^a] ${"$x ".repeat(20000)}`,
      "",
      `[^c] ${"<!-- ](<".repeat(16_000)}`,
      "",
      "Literal ](see[^b]) but [link](x[^a]) is a destination.",
      "",
      filler,
      "",
      "[^a]: First note.",
      "[^b]: Second note.",
      "[^c]: Third note.",
    ].join("\n");

    const { chunks, footnotes } = splitMarkdown(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(footnotes?.chunkRefs.flat()).toEqual(["a", "b", "c", "b", "c", "a", "c", "b"]);
  });

  it.each([
    ["across rows", "| a | b |\n| --- | --- |\n| `unclosed | x |\n| [^1] | ` |"],
    ["across header cells", "| ` | [^1] | ` |\n| --- | --- | --- |"],
    ["with an escaped pipe inside code", "| a | b |\n| --- | --- |\n| `a\\|[^2]` | [^1] |"],
  ])("matches GFM table footnotes %s", (_name, table) => {
    const filler = "filler paragraph text.\n\n".repeat(10);
    const text = `${filler}${table}\n\n${filler}[^1]: note\n[^2]: hidden\n`;
    const parser = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);
    const render = (source: string) => toHtml(parser.runSync(parser.parse(source)));
    const reference = 'href="#user-content-fn-1"';
    expect(render(text)).toContain(reference);
    expect(render(text)).not.toContain('href="#user-content-fn-2"');

    const { chunks, definitions, footnotes } = splitMarkdown(text, 100);
    expect(chunks.length).toBeGreaterThan(1);
    expect(footnotes?.chunkRefs.flat()).toEqual(["1"]);
    const tableIndex = chunks.findIndex((chunk) => chunk.text.includes(table));
    const prepared = prepareMarkdownChunk(
      requirePresent(chunks[tableIndex]).text,
      tableIndex,
      definitions,
      footnotes,
    );
    expect(render(prepared.text)).toContain(reference);
    expect(
      render(requirePresent(buildMarkdownFootnotesSection(definitions, footnotes)).text),
    ).toContain("<p>note ");
  });

  it.each([
    ["inline math pipes in body", "| a | b |\n| --- | --- |\n| $|x|$ | [^1] |", ["1"]],
    [
      "math after a short HTML comment",
      "| a | b |\n| --- | --- |\n| <!--> $x|y$ --> | [^1] |",
      ["1"],
    ],
    [
      "footnote text inside TeX parens",
      "| a | b |\n| --- | --- |\n| `open | \\(x[^1]\\) | ` |",
      [],
    ],
    [
      "footnote after TeX brackets",
      "| a | b |\n| --- | --- |\n| `open | \\[x[^1]\\] [^1] | ` |",
      ["1"],
    ],
    [
      "footnote after an unclosed angle link destination",
      "| a | b |\n| --- | --- |\n| [a](<x[^1]) | y |",
      ["1"],
    ],
    [
      "footnote after an empty angle destination with trailing characters",
      '| a | b |\n| --- | --- |\n| [a](<>[^1]) [b](<>x "[^1]") [c](<> "[^1]") | y |',
      ["1", "1"],
    ],
    ["double-dollar math pipes in body", "| a | b |\n| --- | --- |\n| $$|x|$$ | [^1] |", ["1"]],
    ["unclosed dollar before pipes", "| a | b |\n| --- | --- |\n| $|x | [^1] |", []],
    ["math pipes inside code span", "| `$|$` | b |\n| --- | --- |\n| y | z | [^1] |", ["1"]],
    [
      "math pipes inside link destination",
      "| [a](https://example.com/$|$) | b |\n| --- | --- |\n| y | z | [^1] |",
      ["1"],
    ],
    [
      "math pipes inside autolink",
      "| <https://example.com/$|$> | b |\n| --- | --- |\n| y | z | [^1] |",
      ["1"],
    ],
    [
      "math pipes inside HTML text",
      '| <span data-x="$|$">a</span> | b |\n| --- | --- |\n| y | z | [^1] |',
      ["1"],
    ],
    [
      "numeric closer after single dollar",
      "| $x|y$2 | b |\n| --- | --- |\n| y | z | [^1] |",
      ["1"],
    ],
    ["URL in single-dollar math", "| $https://x|y$ | b |\n| --- | --- |\n| y | z | [^1] |", ["1"]],
    [
      "comma before single-dollar closer followed by text",
      "| $x|y,$z | b |\n| --- | --- |\n| y | z | [^1] |",
      ["1"],
    ],
    [
      "comma before closer followed by allowed punctuation",
      "| a | b |\n| --- | --- |\n| $x|y,$. | [^1] |",
      ["1"],
    ],
    [
      "math consuming HTML tag start before second math span",
      '| a | b |\n| --- | --- |\n| $<span title="$ $x|y$"> | [^1] |',
      ["1"],
    ],
    ["triple-dollar math pipes in body", "| a | b |\n| --- | --- |\n| $$$x|y$$$ | [^1] |", ["1"]],
    [
      "triple-dollar math with matching spaces",
      "| a | b |\n| --- | --- |\n| $$$ x|y $$$ | [^1] |",
      ["1"],
    ],
    [
      "triple-dollar math with mismatched spaces",
      "| a | b |\n| --- | --- |\n| $$$ x|y$$$ | [^1] |",
      [],
    ],
  ])("matches table-math footnote boundaries: %s", (_name, table, refs) => {
    const filler = "filler paragraph text.\n\n".repeat(10);
    const text = `${filler}${table}\n\n${filler}[^1]: note\n`;
    const parser = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkMath, { singleDollarTextMath: true })
      .use(remarkRehype);
    const html = toHtml(parser.runSync(parser.parse(text)));
    expect(html.includes('href="#user-content-fn-1"')).toBe(refs.length > 0);
    expect(splitMarkdown(text, 100).footnotes?.chunkRefs.flat() ?? []).toEqual(refs);
  });

  it.each([
    ["a list item", "- Item[^a]`"],
    ["a quote", "> Quote[^a]`"],
    ["a thematic break", "***\nText[^a]`"],
    ["an equals Setext underline", "===\nText[^a]`"],
    ["a dash Setext underline", "---\nText[^a]`"],
  ])(
    "scans %s that interrupts a paragraph apart from the surrounding code spans",
    (_name, block) => {
      const text = [
        `Filler ${"x".repeat(4100)}`,
        "",
        "`open",
        block,
        "",
        "Real[^b]",
        "",
        "[^a]: First note",
        "[^b]: Second note",
      ].join("\n");

      const { chunks, footnotes } = splitMarkdown(text);
      expect(chunks.length).toBeGreaterThan(1);
      expect(footnotes?.chunkRefs.flat()).toEqual(["a", "b"]);
    },
  );

  it.each([
    ["a continued quote line", "> `open\n> Quote[^a]`"],
    ["a list marker that cannot interrupt", "`open\n2. Item[^a]`"],
  ])("keeps code spans paired across %s", (_name, block) => {
    const text = [
      `Filler ${"x".repeat(4100)}`,
      "",
      block,
      "",
      "Real[^b]",
      "",
      "[^a]: First note",
      "[^b]: Second note",
    ].join("\n");

    const { chunks, footnotes } = splitMarkdown(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(footnotes?.chunkRefs.flat()).toEqual(["b"]);
  });
});
