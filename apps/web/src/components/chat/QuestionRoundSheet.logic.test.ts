import { expect, it } from "vite-plus/test";

import { routeQuestionRoundReply } from "./QuestionRoundSheet.logic";

it.each([
  {
    name: "sends from an empty composer",
    composer: { prompt: "", hasOtherContent: false, editingQueuedMessage: false },
    route: { kind: "send" },
  },
  {
    name: "appends on a new line after draft text",
    composer: {
      prompt: "Also rename the flag",
      hasOtherContent: false,
      editingQueuedMessage: false,
    },
    route: { kind: "append", text: "\nQ2 b, agree to the rest" },
  },
  {
    name: "adds no blank line after a draft that ends with a newline",
    composer: { prompt: "x\n", hasOtherContent: false, editingQueuedMessage: false },
    route: { kind: "append", text: "Q2 b, agree to the rest" },
  },
  {
    name: "appends to a draft that holds only an attachment",
    composer: { prompt: " ", hasOtherContent: true, editingQueuedMessage: false },
    route: { kind: "append", text: "Q2 b, agree to the rest" },
  },
  {
    name: "appends while a queued message edit is open",
    composer: { prompt: "", hasOtherContent: false, editingQueuedMessage: true },
    route: { kind: "append", text: "Q2 b, agree to the rest" },
  },
])("$name", ({ composer, route }) => {
  expect(routeQuestionRoundReply("Q2 b, agree to the rest", composer)).toEqual(route);
});
