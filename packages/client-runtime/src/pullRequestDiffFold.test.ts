import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_PULL_REQUEST_DIFF_FOLDS,
  foldAllPullRequestDiffs,
  isFileDiffCollapsed,
  withFileDiffFold,
  withPullRequestDiffFold,
  type DiffFoldGroup,
} from "./pullRequestDiffFold.ts";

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

describe("foldAllPullRequestDiffs", () => {
  it.each([
    { override: "expanded", testsHidden: false },
    { override: "expanded", testsHidden: true },
    { override: "folded", testsHidden: false },
    { override: "folded", testsHidden: true },
  ] as const)("$override with tests hidden: $testsHidden", ({ override, testsHidden }) => {
    const bulk = override === "folded";
    let folds = withPullRequestDiffFold(EMPTY_PULL_REQUEST_DIFF_FOLDS, false, (choices) =>
      withFileDiffFold(choices, "source", !bulk),
    );
    folds = withPullRequestDiffFold(folds, true, (choices) =>
      withFileDiffFold(withFileDiffFold(choices, "hidden-test", !bulk), "revealed-test", !bulk),
    );
    const next = foldAllPullRequestDiffs(
      folds,
      override,
      testsHidden ? { shownKeys: ["revealed-test"] } : null,
    );
    const collapsed = (group: DiffFoldGroup, key: string, viewed = false) =>
      isFileDiffCollapsed(key, group.override, group.choices, viewed);

    expect(collapsed(next.source, "source")).toBe(bulk);
    expect(collapsed(next.source, "later-source", !bulk)).toBe(bulk);
    expect(collapsed(next.test, "revealed-test")).toBe(bulk);
    // A hidden test keeps its own choice, or its live Viewed mark when it has none.
    expect(collapsed(next.test, "hidden-test")).toBe(testsHidden ? !bulk : bulk);
    expect(collapsed(next.test, "later-test", !bulk)).toBe(testsHidden ? !bulk : bulk);
  });
});
