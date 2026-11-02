export type QuestionRoundReplyDelivery =
  | { readonly kind: "send"; readonly draft: string }
  | { readonly kind: "append"; readonly draft: string };

export function questionRoundReplyDelivery(
  reply: string,
  composer: {
    readonly draftText: string;
    readonly hasAttachments: boolean;
    readonly editingQueuedMessage: boolean;
  },
): QuestionRoundReplyDelivery {
  const draftText = composer.draftText.trimEnd();
  if (draftText === "" && !composer.hasAttachments && !composer.editingQueuedMessage) {
    return { kind: "send", draft: reply };
  }
  return { kind: "append", draft: draftText === "" ? reply : `${draftText}\n${reply}` };
}
