import {
  questionRoundReplyAfterDraft,
  questionRoundReplyAppends,
} from "@cocode/shared/questionRound";

export const QUESTION_ROUND_SHEET_SELECTOR = "[data-question-round-sheet]";

export function deliverQuestionRoundReply(
  reply: string,
  composer: {
    readonly draftText: string;
    readonly hasOtherContent: boolean;
    readonly editingQueuedMessage: boolean;
    readonly sendText: (text: string) => boolean;
    readonly insertTextAtEnd: (text: string) => boolean;
  },
): boolean {
  if (!questionRoundReplyAppends(composer) && composer.sendText(reply)) return true;
  return composer.insertTextAtEnd(questionRoundReplyAfterDraft(composer.draftText, reply));
}
