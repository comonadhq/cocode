import { describe, expect, it } from "vite-plus/test";

import { questionRoundReplyDelivery } from "./questionRoundReply";

describe("questionRoundReplyDelivery", () => {
  it.each([
    {
      name: "sends the reply from an empty composer",
      composer: { draftText: "", hasAttachments: false, editingQueuedMessage: false },
      expected: { kind: "send", draft: "agree" },
    },
    {
      name: "sends over a draft of only whitespace",
      composer: { draftText: " \n", hasAttachments: false, editingQueuedMessage: false },
      expected: { kind: "send", draft: "agree" },
    },
    {
      name: "appends the reply on a new line after draft text",
      composer: {
        draftText: "Also check the docs.\n\n",
        hasAttachments: false,
        editingQueuedMessage: false,
      },
      expected: { kind: "append", draft: "Also check the docs.\nagree" },
    },
    {
      name: "appends to a draft that holds only an attachment",
      composer: { draftText: "", hasAttachments: true, editingQueuedMessage: false },
      expected: { kind: "append", draft: "agree" },
    },
    {
      name: "appends while a queued message edit is open",
      composer: { draftText: "", hasAttachments: false, editingQueuedMessage: true },
      expected: { kind: "append", draft: "agree" },
    },
  ])("$name", ({ composer, expected }) => {
    expect(questionRoundReplyDelivery("agree", composer)).toEqual(expected);
  });
});
