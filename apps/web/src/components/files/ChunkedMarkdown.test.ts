import { countThreadSearchOccurrences } from "@cocode/shared/threadSearch";
import { expect, it } from "vite-plus/test";
import { renderedMarkdownText } from "./ChunkedMarkdown";

const base = { cwd: "/repo", dir: "/repo/docs" };

it("[control:sync-markdown-50954] indexes file labels and line numbers for unmounted rows", () => {
  const markdown = "[tool.ts](../src/tool.ts#L8) and `../src/other.ts`";
  expect(renderedMarkdownText(markdown, false, base)).toBe("tool.ts · L8 and other.ts");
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

it("[control:sync-markdown-52536] skips the footnotes label that only screen readers get", () => {
  const markdown = "Release notes are out.[^1]\n\n[^1]: Footnotes live here.";
  expect(count(markdown, "notes")).toBe(2);
  expect(count(markdown, "Footnotes")).toBe(1);
  expect(count("[^1]\n\n[^1]: Detail here.", "Footnotes", { footnotes: "only" })).toBe(0);
  expect(count("[^1]\n\n[^1]: Detail here.", "Detail", { footnotes: "only" })).toBe(1);
});

it("[control:sync-fix-53085-chunk] searches a descriptive file link's label, not its hidden filename", () => {
  const markdown = "[Get the `notes.ts` packet](/repo/cases.zip) and [notes.ts](/repo/notes.ts)";
  expect(renderedMarkdownText(markdown, false, { cwd: "/repo", dir: "/repo" })).toBe(
    "Get the notes.ts packet and notes.ts",
  );
  expect(
    renderedMarkdownText("[Get ![the manifest](./manifest.json)](/repo/cases.zip)", false, {
      cwd: "/repo",
      dir: "/repo",
    }),
  ).toBe("Get the manifest");
});

it("[control:sync-markdown-51470] counts a document chip and excludes the image alt text", () => {
  expect(renderedMarkdownText("![Report](./files/summary.pdf)", false, base)).toBe("summary.pdf");
  expect(count("![Photo](./files/photo.png)", "photo")).toBe(0);
});
