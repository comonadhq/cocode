import { describe, expect, it } from "vite-plus/test";

import { parseMarkdownWithMath } from "./markdownMath.ts";
import { codexFileCitationMarkdown, resolveCodexFileCitationLink } from "./codexFileCitations.ts";

describe("resolveCodexFileCitationLink", () => {
  it("resolves the attributes emitted by Codex", () => {
    expect(
      resolveCodexFileCitationLink({
        path: "/workspace/outputs/issue-2387-sparse-diagonal.xlsx",
        purpose: "output",
      }),
    ).toEqual({
      path: "/workspace/outputs/issue-2387-sparse-diagonal.xlsx",
      href: "/workspace/outputs/issue-2387-sparse-diagonal.xlsx",
      label: "issue-2387-sparse-diagonal.xlsx",
    });
  });

  it("carries the first cited line into the file href", () => {
    expect(
      resolveCodexFileCitationLink({
        path: "src/main.ts",
        line_range_start: "42",
        line_range_end: "48",
        git_url: "https://example.com/main.ts",
      }),
    ).toEqual({
      path: "src/main.ts",
      href: "src/main.ts#L42",
      label: "main.ts",
      lineRangeStart: 42,
    });
  });

  it("preserves URL syntax characters in file paths", () => {
    expect(
      resolveCodexFileCitationLink({
        path: "reports/100% #1? draft.md",
        line_range_start: "7",
      }),
    ).toEqual({
      path: "reports/100% #1? draft.md",
      href: "reports/100%25 %231%3F draft.md#L7",
      label: "100% #1? draft.md",
      lineRangeStart: 7,
    });
  });

  it.each([
    "https://example.com/report.pdf",
    "https://example.com/my%20docs/report.pdf?download=1&page=2#summary",
    "file:/workspace/notes.txt",
    "sandbox:/mnt/data/report.pdf",
    "/workspace/notes:final.txt",
    "C:\\Users\\test\\report.md",
    "C:/Users/test/report.md",
  ])("preserves supported URIs, absolute paths, and Windows drive paths: %s", (path) => {
    expect(resolveCodexFileCitationLink({ path })?.href).toBe(path);
  });
  it("[control:sync-fix-52384] keeps a web URL's own fragment instead of adding a second one", () => {
    expect(
      resolveCodexFileCitationLink({
        path: "https://example.com/main.ts#L10",
        line_range_start: "20",
      })?.href,
    ).toBe("https://example.com/main.ts#L10");
  });
  it.each([
    [
      "https://example.com/report.pdf?download=1&page=2",
      "https://example.com/report.pdf?download=1&page=2#L7",
    ],
    ["https://example.com/?a=1&copy;", "https://example.com/?a=1%26copy;#L7"],
  ])("keeps web URL query separators when copied: %s", (path, url) => {
    const citation = resolveCodexFileCitationLink({ path, line_range_start: "7" });
    const tree = parseMarkdownWithMath(citation ? codexFileCitationMarkdown(citation) : "");
    const link = tree.children[0]?.type === "paragraph" ? tree.children[0].children[0] : undefined;
    expect(link?.type === "link" ? link.url : undefined).toBe(url);
  });
});
