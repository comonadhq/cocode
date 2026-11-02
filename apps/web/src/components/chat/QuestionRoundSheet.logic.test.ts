import { expect, it } from "vite-plus/test";

import { deliverQuestionRoundReply } from "./QuestionRoundSheet.logic";

const REPLY = "Q2 b, agree to the rest";
const EMPTY = { prompt: "", hasOtherContent: false, editingQueuedMessage: false };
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
    composer: { ...EMPTY, prompt: "Also rename the flag" },
    accepts: { send: true, insert: false },
    received: [["append", `\n${REPLY}`]],
    delivered: false,
  },
  {
    name: "appends on a new line after draft text",
    composer: { ...EMPTY, prompt: "Also rename the flag" },
    accepts: ACCEPTS_ALL,
    received: [["append", `\n${REPLY}`]],
    delivered: true,
  },
  {
    name: "adds no blank line after a draft that ends with a newline",
    composer: { ...EMPTY, prompt: "x\n" },
    accepts: ACCEPTS_ALL,
    received: [["append", REPLY]],
    delivered: true,
  },
  {
    name: "appends to a draft that holds only an attachment",
    composer: { ...EMPTY, prompt: " ", hasOtherContent: true },
    accepts: ACCEPTS_ALL,
    received: [["append", REPLY]],
    delivered: true,
  },
  {
    name: "appends while a queued message edit is open",
    composer: { ...EMPTY, editingQueuedMessage: true },
    accepts: ACCEPTS_ALL,
    received: [["append", REPLY]],
    delivered: true,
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
