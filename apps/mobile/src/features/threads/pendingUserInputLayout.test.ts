import { describe, expect, it } from "vite-plus/test";

import {
  deriveComposerNoticeMaxHeight,
  derivePendingUserInputMaxHeight,
  deriveQuestionFeedInsetExtra,
} from "./pendingUserInputLayout";

describe("pendingUserInputLayout", () => {
  it("[control:s5-ios-composer-notices] bounds ordinary composer notices between the header and composer, drops to zero when an expanded question and keyboard fill the screen, and recovers when space returns", () => {
    // Compact iPhone with keyboard open and no pending question: ordinary notices get a bounded scrollable region.
    const ordinaryWithKeyboard = deriveComposerNoticeMaxHeight({
      windowHeight: 667,
      keyboardHeight: 260,
      navigationHeaderHeight: 88,
      composerOverlapHeight: 96,
      pendingCardHeight: 0,
    });
    expect(ordinaryWithKeyboard).toBe(667 - 260 - 88 - 96 - 12);
    expect(ordinaryWithKeyboard).toBeGreaterThan(150);

    // AX5 large text grows the composer height, shrinking the scrollable notice height without overflowing header or composer.
    const ordinaryAx5WithKeyboard = deriveComposerNoticeMaxHeight({
      windowHeight: 844,
      keyboardHeight: 302,
      navigationHeaderHeight: 108,
      composerOverlapHeight: 164,
      pendingCardHeight: 0,
    });
    expect(ordinaryAx5WithKeyboard).toBe(844 - 302 - 108 - 164 - 12);
    expect(ordinaryAx5WithKeyboard).toBeGreaterThan(200);

    // Expanded question + open keyboard leaves no space for notices -> returns 0 so the question card stays usable (D25).
    const expandedQuestionMaxHeight = derivePendingUserInputMaxHeight({
      windowHeight: 667,
      keyboardHeight: 260,
      navigationHeaderHeight: 88,
      composerOverlapHeight: 34,
      growthReserve: null,
    });
    const zeroSpace = deriveComposerNoticeMaxHeight({
      windowHeight: 667,
      keyboardHeight: 260,
      navigationHeaderHeight: 88,
      composerOverlapHeight: 0,
      pendingCardHeight: expandedQuestionMaxHeight + 34,
    });
    expect(zeroSpace).toBe(0);

    // Collapsing the question to its compact bar (56pt) restores scrollable space for the notices immediately.
    const afterCollapse = deriveComposerNoticeMaxHeight({
      windowHeight: 667,
      keyboardHeight: 260,
      navigationHeaderHeight: 88,
      composerOverlapHeight: 0,
      pendingCardHeight: 56 + 34,
    });
    expect(afterCollapse).toBe(667 - 260 - 88 - 90 - 12);
    expect(afterCollapse).toBeGreaterThan(150);

    // Dismissing the keyboard while the question stays expanded also restores notice space.
    const afterKeyboardDismiss = deriveComposerNoticeMaxHeight({
      windowHeight: 667,
      keyboardHeight: 0,
      navigationHeaderHeight: 88,
      composerOverlapHeight: 0,
      pendingCardHeight: expandedQuestionMaxHeight + 34,
    });
    expect(afterKeyboardDismiss).toBeGreaterThan(200);

    // Feed inset counts the expanded question card once when notice margin already lifts above it.
    expect(
      deriveQuestionFeedInsetExtra({
        questionInsetCoverage: 220,
        noticeLiftAboveQuestion: 220,
      }),
    ).toBe(0);
    expect(
      deriveQuestionFeedInsetExtra({
        questionInsetCoverage: 220,
        noticeLiftAboveQuestion: 0,
      }),
    ).toBe(220);
    expect(
      deriveQuestionFeedInsetExtra({
        questionInsetCoverage: 0,
        noticeLiftAboveQuestion: 120,
      }),
    ).toBe(0);
  });
});
