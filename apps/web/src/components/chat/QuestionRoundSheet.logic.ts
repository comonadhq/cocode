export const QUESTION_ROUND_SHEET_SELECTOR = "[data-question-round-sheet]";

type QuestionRoundReplyRoute =
  | { readonly kind: "send" }
  | { readonly kind: "append"; readonly text: string };

export function routeQuestionRoundReply(
  reply: string,
  composer: {
    readonly prompt: string;
    readonly hasOtherContent: boolean;
    readonly editingQueuedMessage: boolean;
  },
): QuestionRoundReplyRoute {
  const hasText = composer.prompt.trim() !== "";
  if (!hasText && !composer.hasOtherContent && !composer.editingQueuedMessage) {
    return { kind: "send" };
  }
  return {
    kind: "append",
    text: hasText && !composer.prompt.endsWith("\n") ? `\n${reply}` : reply,
  };
}
