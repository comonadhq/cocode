import { ProjectId, type ThreadPullRequestLink } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import { linkedPullRequestMenuSubtitle } from "../features/threads/ThreadGitControls.logic";
import { resolveThreadPrSource } from "./thread-pr-presentation";

function linkedPr(
  number: number,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "cocode/cocode",
    number,
    url: `https://github.com/cocode/cocode/pull/${number}`,
    source: "manual",
    linkedAt: "2026-09-08T00:00:00.000Z",
    stack: null,
    snapshot: {
      state: "open",
      title: `Change ${number}`,
      headBranch: `change-${number}`,
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-09-08T00:00:00.000Z",
    },
    ...overrides,
  };
}

describe("resolveThreadPrSource compatibility", () => {
  const legacyRef = {
    projectId: ProjectId.make("project"),
    repository: "cocode/cocode",
    number: 1,
    url: "https://github.com/cocode/cocode/pull/1",
  };
  const branchRef = { ...legacyRef, number: 2, url: "https://github.com/cocode/cocode/pull/2" };

  it("uses snapshots without polling once the server config loads", () => {
    expect(
      resolveThreadPrSource(
        { pullRequests: [linkedPr(3)], linkedPullRequest: legacyRef, branchPullRequest: branchRef },
        true,
      ),
    ).toMatchObject({ linkedPresentation: { number: 3 }, pullRequestRef: null });
  });

  it("does not revive a removed modern link from the compatibility reference", () => {
    expect(
      resolveThreadPrSource(
        { pullRequests: [], linkedPullRequest: legacyRef, branchPullRequest: branchRef },
        true,
      ),
    ).toEqual({ linkedPresentation: null, pullRequestRef: branchRef });
  });
});

it("[control:sync-fix-49809-mobile] includes host state in the menu and bounds long subtitles", () => {
  const entry = linkedPr(42);
  expect(linkedPullRequestMenuSubtitle(entry)).toBe("Open · Change 42");
  expect(linkedPullRequestMenuSubtitle(linkedPr(43, { snapshot: null }))).toBe(
    "Waiting for host state",
  );
  if (!entry.snapshot) throw new Error("Missing snapshot");
  const title = "a".repeat(35) + "👩‍💻";
  expect(
    linkedPullRequestMenuSubtitle(linkedPr(44, { snapshot: { ...entry.snapshot, title } })),
  ).toBe(`Open · ${"a".repeat(35)}…`);
});
