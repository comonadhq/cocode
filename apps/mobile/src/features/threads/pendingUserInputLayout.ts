const PENDING_USER_INPUT_MAX_HEIGHT = 560;
const PENDING_USER_INPUT_MIN_HEIGHT = 160;
const PENDING_USER_INPUT_VERTICAL_GAP = 12;

export const ESTIMATED_KEYBOARD_HEIGHT = 336;

/** Card transitions and feed insets must share timing to avoid drift. */
export const USER_INPUT_TOGGLE_DURATION_MS = 220;

export function derivePendingUserInputMaxHeight(input: {
  readonly windowHeight: number;
  readonly keyboardHeight: number;
  readonly navigationHeaderHeight: number;
  readonly composerOverlapHeight: number;
  /** Room a question leaves free when it outgrows the maximum; null keeps the maximum. */
  readonly growthReserve: number | null;
}): number {
  "worklet";
  const availableHeight =
    input.windowHeight -
    Math.max(0, input.keyboardHeight) -
    Math.max(0, input.navigationHeaderHeight) -
    Math.max(0, input.composerOverlapHeight) -
    PENDING_USER_INPUT_VERTICAL_GAP;

  const cappedHeight = Math.max(
    PENDING_USER_INPUT_MIN_HEIGHT,
    Math.min(PENDING_USER_INPUT_MAX_HEIGHT, availableHeight),
  );
  return input.growthReserve === null
    ? cappedHeight
    : Math.max(cappedHeight, availableHeight - input.growthReserve);
}

// Card padding, border and the gaps around the question text and the footer.
const QUESTION_CARD_SPACING = 60;
const QUESTION_TEXT_MIN_HEIGHT = 80;
const NEXT_QUESTION_PEEK = 40;

/** A long question scrolls in the room its answers leave, so they stay in view. */
export function deriveQuestionTextMaxHeight(input: {
  readonly cardMaxHeight: number;
  readonly footerHeight: number;
  readonly answersHeight: number;
  readonly hasNext: boolean;
}): number {
  "worklet";
  return Math.max(
    QUESTION_TEXT_MIN_HEIGHT,
    input.cardMaxHeight -
      input.footerHeight -
      input.answersHeight -
      QUESTION_CARD_SPACING -
      (input.hasNext ? NEXT_QUESTION_PEEK : 0),
  );
}

/**
 * Available vertical space for ordinary composer notices between the header and
 * the composer/pending panels. Clamps to 0 (rather than a floor) so an expanded
 * question card plus open keyboard keep priority until space returns (ADR 0032 / D25).
 */
export function deriveComposerNoticeMaxHeight(input: {
  readonly windowHeight: number;
  readonly keyboardHeight: number;
  readonly navigationHeaderHeight: number;
  readonly composerOverlapHeight: number;
  readonly pendingCardHeight: number;
}): number {
  "worklet";
  const availableHeight =
    input.windowHeight -
    Math.max(0, input.keyboardHeight) -
    Math.max(0, input.navigationHeaderHeight) -
    Math.max(0, input.composerOverlapHeight) -
    Math.max(0, input.pendingCardHeight) -
    PENDING_USER_INPUT_VERTICAL_GAP;

  return Math.max(0, availableHeight);
}

/** Extra feed inset for an expanded iOS question card beyond any lift already measured in overlay layout. */
export function deriveQuestionFeedInsetExtra(input: {
  readonly questionInsetCoverage: number;
  readonly noticeLiftAboveQuestion: number;
}): number {
  "worklet";
  return Math.max(
    0,
    Math.max(0, input.questionInsetCoverage) - Math.max(0, input.noticeLiftAboveQuestion),
  );
}
