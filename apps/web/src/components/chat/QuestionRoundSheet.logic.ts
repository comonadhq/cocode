export const QUESTION_ROUND_SHEET_SELECTOR = "[data-question-round-sheet]";

export function deliverQuestionRoundReply(
  reply: string,
  composer: {
    readonly prompt: string;
    readonly hasOtherContent: boolean;
    readonly editingQueuedMessage: boolean;
    readonly sendText: (text: string) => boolean;
    readonly insertTextAtEnd: (text: string) => boolean;
  },
): boolean {
  const hasText = composer.prompt.trim() !== "";
  if (!hasText && !composer.hasOtherContent && !composer.editingQueuedMessage) {
    return composer.sendText(reply) || composer.insertTextAtEnd(reply);
  }
  return composer.insertTextAtEnd(
    hasText && !composer.prompt.endsWith("\n") ? `\n${reply}` : reply,
  );
}
