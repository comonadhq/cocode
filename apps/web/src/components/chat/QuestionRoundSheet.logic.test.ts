import { expect, it } from "vite-plus/test";

import { deliverQuestionRoundReply } from "./QuestionRoundSheet.logic";

const REPLY = "Q2 b, agree to the rest";
const EMPTY = { draftText: "", hasOtherContent: false, editingQueuedMessage: false };
const ACCEPTS_ALL = { send: true, insert: true };

it.each([
  {
    name: "sends from an empty composer",
    composer: EMPTY,
    accepts: ACCEPTS_ALL,
    received: [["send", REPLY]],
    delivered: true,
  },
  {
    name: "appends the reply when the composer refuses the send",
    composer: EMPTY,
    accepts: { send: false, insert: true },
    received: [
      ["send", REPLY],
      ["append", REPLY],
    ],
    delivered: true,
  },
  {
    name: "reports a reply that the composer does not take",
    composer: { ...EMPTY, draftText: "Also rename the flag" },
    accepts: { send: true, insert: false },
    received: [["append", `\n${REPLY}`]],
    delivered: false,
  },
])("$name", ({ composer, accepts, received, delivered }) => {
  const calls: Array<readonly [string, string]> = [];
  const result = deliverQuestionRoundReply(REPLY, {
    ...composer,
    sendText: (text) => {
      calls.push(["send", text]);
      return accepts.send;
    },
    insertTextAtEnd: (text) => {
      calls.push(["append", text]);
      return accepts.insert;
    },
  });

  expect({ calls, result }).toEqual({ calls: received, result: delivered });
});
