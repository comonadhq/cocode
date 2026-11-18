import { describe, expect, it } from "vite-plus/test";

import { isFileDiffCollapsed, withFileDiffFold } from "./pullRequestDiffFold.ts";

describe("isFileDiffCollapsed", () => {
  it("keeps a file the reader folded closed as the next slice arrives", () => {
    const choices = new Map([["b.ts", true]]);
    expect(isFileDiffCollapsed("b.ts", "expanded", choices)).toBe(true);
    expect(isFileDiffCollapsed("c.ts", "expanded", choices)).toBe(false);
  });

  it("folds a file marked Viewed when the Code tab mounts again with no fold choices", () => {
    expect(isFileDiffCollapsed("a.ts", null, new Map(), true)).toBe(true);
    expect(isFileDiffCollapsed("a.ts", null, new Map(), false)).toBe(false);
    expect(isFileDiffCollapsed("a.ts", "expanded", new Map(), true)).toBe(false);
  });

  it("keeps a reader's choice when the file's Viewed mark loads later", () => {
    const choices = new Map([["a.ts", false]]);
    expect(isFileDiffCollapsed("a.ts", null, choices, false)).toBe(false);
    expect(isFileDiffCollapsed("a.ts", null, choices, true)).toBe(false);
  });
});

describe("withFileDiffFold", () => {
  it("records an absolute choice and keeps the same map when nothing changes", () => {
    const folded = withFileDiffFold(new Map(), "a.ts", true);
    expect(folded.get("a.ts")).toBe(true);
    expect(withFileDiffFold(folded, "a.ts", true)).toBe(folded);
    expect(withFileDiffFold(folded, "a.ts", false).get("a.ts")).toBe(false);
    expect(
      isFileDiffCollapsed("a.ts", null, withFileDiffFold(folded, "a.ts", undefined), false),
    ).toBe(false);
  });
});
