import { describe, expect, it } from "vite-plus/test";

import { questionRoundReplyDelivery } from "./questionRoundReply";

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
