import { expect, it } from "vite-plus/test";
import { renderedMarkdownText } from "./ChunkedMarkdown";

const base = { cwd: "/repo", dir: "/repo/docs" };

it("[control:sync-markdown-50954] indexes file labels and line numbers for unmounted rows", () => {
  const markdown = "[Open](../src/tool.ts#L8) and `../src/other.ts`";
  expect(renderedMarkdownText(markdown, false, base)).toBe("Open tool.ts · L8 and other.ts");
});
