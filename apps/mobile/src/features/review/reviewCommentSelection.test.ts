import { describe, expect, it } from "vite-plus/test";
import { upgradeLegacyContextMessage } from "@cocode/shared/composerContextLegacy";

import {
  deriveReviewDiffBottomInset,
  formatReviewCommentContext,
  formatReviewSelectedRangeLabel,
  getReviewCommentSelection,
  REVIEW_SELECTION_BAR_CLEARANCE_GAP,
  REVIEW_SELECTION_BAR_MIN_HEIGHT,
  reviewCommentSelectionScope,
  reviewSelectionBarBottomOffset,
  selectReviewCommentSelection,
  setReviewCommentTarget,
  parseReviewCommentMessageSegments,
  parseReviewInlineComments,
  type ReviewCommentTarget,
} from "./reviewCommentSelection";

function makeTarget(): ReviewCommentTarget {
  return {
    sectionId: "section-1",
    sectionTitle: "Working tree",
    filePath: "apps/demo/src/main.ts",
    startIndex: 0,
    endIndex: 1,
    lines: [
      {
        kind: "line",
        id: "line-1",
        change: "delete",
        oldLineNumber: 7,
        newLineNumber: null,
        content: "const retryLimit = 2;",
        additionTokenIndex: null,
        deletionTokenIndex: 0,
        comparison: null,
      },
      {
        kind: "line",
        id: "line-2",
        change: "add",
        oldLineNumber: null,
        newLineNumber: 7,
        content: "const retryLimit = 4;",
        additionTokenIndex: 0,
        deletionTokenIndex: null,
        comparison: null,
      },
    ],
  };
}

describe("review comment serialization", () => {
  it("reads an added review comment after the composer upgrades it to a context chip", () => {
    const upgraded = upgradeLegacyContextMessage(
      formatReviewCommentContext(makeTarget(), "Please keep this configurable."),
    );
    const comments = parseReviewInlineComments(upgraded.text, {
      version: 1,
      records: upgraded.records,
    });

    expect(comments).toEqual([
      {
        id: upgraded.records[0]!.contextId,
        sectionId: "section-1",
        sectionTitle: "Working tree",
        filePath: "apps/demo/src/main.ts",
        startIndex: 0,
        endIndex: 1,
        rangeLabel: "7",
        text: "Please keep this configurable.",
        diff: "@@ -7,1 +7,1 @@\n-const retryLimit = 2;\n+const retryLimit = 4;",
        fenceLanguage: "diff",
      },
    ]);
  });

  it("keeps legacy comments and counts a typed comment only while its chip is present", () => {
    const upgraded = upgradeLegacyContextMessage(
      formatReviewCommentContext(makeTarget(), "Typed comment"),
    );
    const context = { version: 1, records: upgraded.records } as const;
    const legacy = formatReviewCommentContext(makeTarget(), "Legacy comment");
    const comments = parseReviewInlineComments(
      `${legacy}\n${upgraded.text}\n${upgraded.text}`,
      context,
    );

    expect(comments.map((comment) => comment.text)).toEqual(["Legacy comment", "Typed comment"]);
    expect(parseReviewInlineComments(legacy, context).map((comment) => comment.text)).toEqual([
      "Legacy comment",
    ]);
    expect(parseReviewInlineComments("", context)).toEqual([]);
    expect(
      parseReviewInlineComments(upgraded.text.replace("/review-comment/", "/mention/"), context),
    ).toEqual([]);
  });

  it("splits chat text into review comment segments", () => {
    const serialized = `Before\n${formatReviewCommentContext(makeTarget(), "Please keep this configurable.")}\nAfter`;
    const segments = parseReviewCommentMessageSegments(serialized);

    expect(segments).toHaveLength(3);
    expect(segments[0]).toEqual(expect.objectContaining({ kind: "text", text: "Before\n" }));
    expect(segments[1]).toEqual(
      expect.objectContaining({
        kind: "review-comment",
        comment: expect.objectContaining({
          filePath: "apps/demo/src/main.ts",
          text: "Please keep this configurable.",
          diff: expect.stringContaining("+const retryLimit = 4;"),
        }),
      }),
    );
    expect(segments[2]).toEqual(expect.objectContaining({ kind: "text", text: "\nAfter" }));
  });

  it("parses source-language review comments created by the web file viewer", () => {
    const [segment] = parseReviewCommentMessageSegments(
      [
        '<review_comment sectionId="file:docs/plan.md" sectionTitle="File comment" filePath="docs/plan.md" startIndex="0" endIndex="1" rangeLabel="L1 to L2">',
        "Clarify this.",
        "```md",
        "# Plan",
        "- Step one",
        "```",
        "</review_comment>",
      ].join("\n"),
    );

    expect(segment).toEqual(
      expect.objectContaining({
        kind: "review-comment",
        comment: expect.objectContaining({
          filePath: "docs/plan.md",
          fenceLanguage: "md",
          diff: "# Plan\n- Step one",
        }),
      }),
    );
  });
});

describe("review selected range label", () => {
  it("falls back to line count when unified endpoints decrease across old and new numbers", () => {
    expect(
      formatReviewSelectedRangeLabel({
        ...makeTarget(),
        lines: [
          {
            kind: "line",
            id: "line-1",
            change: "context",
            oldLineNumber: 10,
            newLineNumber: 13,
            content: "line 10 of the original file",
            additionTokenIndex: null,
            deletionTokenIndex: null,
            comparison: null,
          },
          {
            kind: "line",
            id: "line-2",
            change: "delete",
            oldLineNumber: 11,
            newLineNumber: null,
            content: "line 11 of the original file",
            additionTokenIndex: null,
            deletionTokenIndex: 0,
            comparison: null,
          },
        ],
      }),
    ).toBe("2 lines");
  });
});

describe("review comment selection store", () => {
  const changes = { id: "git:branch-range", content: "hash-1" };
  const scope = reviewCommentSelectionScope(1, "env:thread", changes)!;
  const otherScope = reviewCommentSelectionScope(1, "env:thread", {
    id: "turn:2",
    content: "diff",
  })!;
  const target = makeTarget();

  it("reads as empty from another thread or section", () => {
    setReviewCommentTarget(scope, target);

    expect(selectReviewCommentSelection(getReviewCommentSelection(), scope).target).toBe(target);
    expect(selectReviewCommentSelection(getReviewCommentSelection(), otherScope).target).toBeNull();
    expect(selectReviewCommentSelection(getReviewCommentSelection(), null).target).toBeNull();
  });

  it("[control:s5-ios-review-range-bar] reserves the full covered selection bar band while active and restores default inset immediately on clear even after delayed layout measurements", () => {
    const faceIdSafeBottom = 34;
    const defaultInset = faceIdSafeBottom + 8; // 42pt
    const expectedOffset = reviewSelectionBarBottomOffset(faceIdSafeBottom); // 52pt

    // Inactive -> default inset unchanged.
    expect(
      deriveReviewDiffBottomInset({
        defaultBottomInset: defaultInset,
        safeAreaBottom: faceIdSafeBottom,
        selectionActive: false,
        measuredBarHeight: 0,
      }),
    ).toBe(defaultInset);

    // Active before first layout -> reserves offset + min bar height + gap (covers top of pill).
    expect(
      deriveReviewDiffBottomInset({
        defaultBottomInset: defaultInset,
        safeAreaBottom: faceIdSafeBottom,
        selectionActive: true,
        measuredBarHeight: 0,
      }),
    ).toBe(expectedOffset + REVIEW_SELECTION_BAR_MIN_HEIGHT + REVIEW_SELECTION_BAR_CLEARANCE_GAP);

    // Active at AX5 where bar grows to 86pt -> reserves offset + 86 + gap.
    expect(
      deriveReviewDiffBottomInset({
        defaultBottomInset: defaultInset,
        safeAreaBottom: faceIdSafeBottom,
        selectionActive: true,
        measuredBarHeight: 86,
      }),
    ).toBe(expectedOffset + 86 + REVIEW_SELECTION_BAR_CLEARANCE_GAP);

    // Delayed layout callback arrives after selection clears -> still returns exact defaultInset.
    expect(
      deriveReviewDiffBottomInset({
        defaultBottomInset: defaultInset,
        safeAreaBottom: faceIdSafeBottom,
        selectionActive: false,
        measuredBarHeight: 86,
      }),
    ).toBe(defaultInset);

    // Small iPhone with 0 bottom safe area still applies minimum bottom offset (10 + 18 = 28pt).
    expect(
      deriveReviewDiffBottomInset({
        defaultBottomInset: 8,
        safeAreaBottom: 0,
        selectionActive: true,
        measuredBarHeight: 48,
      }),
    ).toBe(28 + 48 + REVIEW_SELECTION_BAR_CLEARANCE_GAP);
  });
});
