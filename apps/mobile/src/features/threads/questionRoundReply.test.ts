import { describe, expect, it } from "vite-plus/test";

import { deliverQuestionRoundReply, questionRoundReplyDelivery } from "./questionRoundReply";

const idle = {
  draftText: "",
  hasAttachments: false,
  editingQueuedMessage: false,
  canSend: true,
  canEdit: true,
};

describe("questionRoundReplyDelivery", () => {
  it.each([
    {
      name: "sends the reply from an empty composer",
      composer: idle,
      expected: { kind: "send", draft: "agree" },
    },
    {
      name: "sends over a draft of only whitespace",
      composer: { ...idle, draftText: " \n" },
      expected: { kind: "send", draft: "agree" },
    },
    {
      name: "appends the reply on a new line after draft text",
      composer: { ...idle, draftText: "Also check the docs.\n\n" },
      expected: { kind: "append", draft: "Also check the docs.\nagree" },
    },
    {
      name: "appends to a draft that holds only an attachment",
      composer: { ...idle, hasAttachments: true },
      expected: { kind: "append", draft: "agree" },
    },
    {
      name: "appends while a queued message edit is open",
      composer: { ...idle, editingQueuedMessage: true },
      expected: { kind: "append", draft: "agree" },
    },
    {
      name: "holds the reply when the composer cannot send it",
      composer: { ...idle, canSend: false },
      expected: { kind: "hold" },
    },
    {
      name: "still appends to draft text when the composer cannot send",
      composer: { ...idle, draftText: "Also check the docs.", canSend: false },
      expected: { kind: "append", draft: "Also check the docs.\nagree" },
    },
    {
      name: "holds the reply while the composer is locked",
      composer: { ...idle, draftText: "Also check the docs.", canSend: false, canEdit: false },
      expected: { kind: "hold" },
    },
  ])("$name", ({ composer, expected }) => {
    expect(questionRoundReplyDelivery("agree", composer)).toEqual(expected);
  });
});

describe("deliverQuestionRoundReply", () => {
  function composerWithDraft(sendOutcome: (draft: string) => { draft: string; sent: boolean }) {
    const sent: string[] = [];
    const state = { draft: "", sent };
    const composer = {
      editingQueuedMessage: false,
      canSend: true,
      canEdit: true,
      readDraft: () => ({ text: state.draft, attachments: [] }),
      writeDraft: (text: string) => {
        state.draft = text;
      },
      send: () => {
        state.sent.push(state.draft);
        const outcome = sendOutcome(state.draft);
        state.draft = outcome.draft;
        return Promise.resolve(outcome.sent);
      },
      focusDraftEnd: () => undefined,
    };
    return { state, composer };
  }

  it("puts the draft back when the reply does not send, so a second tap sends it again", async () => {
    const { state, composer } = composerWithDraft((draft) => ({ draft, sent: false }));
    await deliverQuestionRoundReply("agree", composer);
    await deliverQuestionRoundReply("agree", composer);
    expect(state).toEqual({ draft: "", sent: ["agree", "agree"] });
  });

  it("keeps text typed while the reply was sending", async () => {
    const { state, composer } = composerWithDraft(() => ({ draft: "agree, then", sent: false }));
    await deliverQuestionRoundReply("agree", composer);
    expect(state).toEqual({ draft: "agree, then", sent: ["agree"] });
  });
});
