import { getFiletypeFromFileName } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";
import "./syntaxHighlighting";

describe("dialect file types", () => {
  it.each([
    ["src/kernel.cu", "cuda"],
    ["include/kernel.cuh", "cuda"],
    ["src/init.luau", "lua"],
    ["styles/page.xsl", "xml"],
    ["styles/page.xslt", "xml"],
  ])("[control:sync-fix-51146] %s highlights as %s", (path, language) => {
    expect(getFiletypeFromFileName(path)).toBe(language);
  });
});
