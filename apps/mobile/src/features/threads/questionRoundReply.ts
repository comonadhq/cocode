export type QuestionRoundReplyDelivery =
  | { readonly kind: "send"; readonly draft: string }
  | { readonly kind: "append"; readonly draft: string }
  | { readonly kind: "hold" };

export function questionRoundReplyDelivery(
  reply: string,
  composer: {
    readonly draftText: string;
    readonly hasAttachments: boolean;
    readonly editingQueuedMessage: boolean;
    readonly canSend: boolean;
    readonly canEdit: boolean;
  },
): QuestionRoundReplyDelivery {
  const draftText = composer.draftText.trimEnd();
  if (draftText === "" && !composer.hasAttachments && !composer.editingQueuedMessage) {
    return composer.canSend ? { kind: "send", draft: reply } : { kind: "hold" };
  }
  if (!composer.canEdit) return { kind: "hold" };
  return { kind: "append", draft: draftText === "" ? reply : `${draftText}\n${reply}` };
}
