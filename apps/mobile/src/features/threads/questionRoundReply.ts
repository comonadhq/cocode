export type QuestionRoundReplyDelivery =
  | { readonly kind: "send"; readonly draft: string }
  | { readonly kind: "append"; readonly draft: string }
  | { readonly kind: "hold" };

export function questionRoundDraftHasContent(draftText: string, hasAttachments: boolean): boolean {
  return draftText.trim() !== "" || hasAttachments;
}

export function questionRoundReplyAppends(composer: {
  readonly draftHasContent: boolean;
  readonly editingQueuedMessage: boolean;
}): boolean {
  return composer.draftHasContent || composer.editingQueuedMessage;
}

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
  const appends = questionRoundReplyAppends({
    draftHasContent: questionRoundDraftHasContent(composer.draftText, composer.hasAttachments),
    editingQueuedMessage: composer.editingQueuedMessage,
  });
  if (!appends) return composer.canSend ? { kind: "send", draft: reply } : { kind: "hold" };
  if (!composer.canEdit) return { kind: "hold" };
  const draftText = composer.draftText.trimEnd();
  return { kind: "append", draft: draftText === "" ? reply : `${draftText}\n${reply}` };
}

export async function deliverQuestionRoundReply(
  reply: string,
  composer: {
    readonly readDraft: () => {
      readonly text: string;
      readonly attachments: ReadonlyArray<unknown>;
    };
    readonly editingQueuedMessage: boolean;
    readonly canSend: boolean;
    readonly canEdit: boolean;
    readonly writeDraft: (text: string) => void;
    readonly send: () => Promise<boolean>;
    readonly focusDraftEnd: (length: number) => void;
  },
): Promise<void> {
  const draft = composer.readDraft();
  const delivery = questionRoundReplyDelivery(reply, {
    draftText: draft.text,
    hasAttachments: draft.attachments.length > 0,
    editingQueuedMessage: composer.editingQueuedMessage,
    canSend: composer.canSend,
    canEdit: composer.canEdit,
  });
  switch (delivery.kind) {
    case "hold":
      return;
    case "send":
      composer.writeDraft(delivery.draft);
      if (await composer.send()) return;
      if (composer.readDraft().text === delivery.draft) composer.writeDraft(draft.text);
      return;
    case "append":
      composer.writeDraft(delivery.draft);
      composer.focusDraftEnd(delivery.draft.length);
      return;
    default: {
      const unhandled: never = delivery;
      return unhandled;
    }
  }
}
