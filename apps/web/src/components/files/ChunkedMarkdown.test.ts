import { countThreadSearchOccurrences } from "@cocode/shared/threadSearch";
import { expect, it } from "vite-plus/test";
import { renderedMarkdownText } from "./ChunkedMarkdown";

const base = { cwd: "/repo", dir: "/repo/docs" };

it("[control:sync-markdown-50954] indexes file labels and line numbers for unmounted rows", () => {
  const markdown = "[Open](../src/tool.ts#L8) and `../src/other.ts`";
  expect(renderedMarkdownText(markdown, false, base)).toBe("Open tool.ts · L8 and other.ts");
});

const count = (
  markdown: string,
  query: string,
  extensions?: Parameters<typeof renderedMarkdownText>[3],
) => countThreadSearchOccurrences(renderedMarkdownText(markdown, false, base, extensions), query);

it("[control:sync-markdown-50965] counts a phrase across repeated spaces in a block, but not across two blocks", () => {
  expect(count("Please deploy  Café today", "deploy Café")).toBe(1);
  expect(count("deploy\n\nCafé", "deploy Café")).toBe(0);
});

it("[control:sync-markdown-51470] counts a document chip and excludes the image alt text", () => {
  expect(renderedMarkdownText("![Report](./files/summary.pdf)", false, base)).toBe("summary.pdf");
  expect(count("![Photo](./files/photo.png)", "photo")).toBe(0);
});
