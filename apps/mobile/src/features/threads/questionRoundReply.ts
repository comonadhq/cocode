import {
  questionRoundReplyAfterDraft,
  questionRoundReplyAppends,
} from "@cocode/shared/questionRound";

export type QuestionRoundReplyDelivery =
  | { readonly kind: "send"; readonly draft: string }
  | { readonly kind: "append"; readonly draft: string }
  | { readonly kind: "hold" };

export function questionRoundReplyDelivery(
  reply: string,
  composer: {
    readonly draftText: string;
    readonly hasOtherContent: boolean;
    readonly canSend: boolean;
    readonly canEdit: boolean;
  },
): QuestionRoundReplyDelivery {
  if (!questionRoundReplyAppends(composer) && composer.canSend) {
    return { kind: "send", draft: reply };
  }
  if (!composer.canEdit) return { kind: "hold" };
  const addition = questionRoundReplyAfterDraft(composer.draftText, reply);
  return { kind: "append", draft: `${composer.draftText}${addition}` };
}

export async function deliverQuestionRoundReply(
  reply: string,
  composer: {
    readonly readDraft: () => {
      readonly text: string;
      readonly attachments: ReadonlyArray<unknown>;
    };
    readonly canSend: boolean;
    readonly canEdit: boolean;
    readonly writeDraft: (text: string) => void;
    readonly send: () => Promise<boolean>;
    readonly focusDraftEnd: (length: number) => void;
    readonly reportHeld: () => void;
  },
): Promise<void> {
  const draft = composer.readDraft();
  const delivery = questionRoundReplyDelivery(reply, {
    draftText: draft.text,
    hasOtherContent: draft.attachments.length > 0,
    canSend: composer.canSend,
    canEdit: composer.canEdit,
  });
  switch (delivery.kind) {
    case "hold":
      composer.reportHeld();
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
