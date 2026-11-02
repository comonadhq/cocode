import { parseQuestionRound, type QuestionRound } from "@cocode/shared/questionRound";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { QuestionRoundSheet, routeQuestionRoundReply } from "./QuestionRoundSheet";

function parsedRound(text: string): QuestionRound {
  const round = parseQuestionRound(text);
  if (round === null) throw new Error("The test round must parse.");
  return round;
}

const ROUND = parsedRound(`I need three calls from you before I change the cache.

Q1. Which eviction policy?
a. Least recently used, capped at 500 entries. Recommended, because it bounds memory.
b. Time-based expiry only. Memory still grows during a burst.

Q2. How long does an entry live?
a. 5 minutes for every entry. Recommended, because one rule is easy to reason about.
b. 1 minute for projects, 30 minutes for the rest. Fresher, but two rules.

Q3. What happens when a request fails and a stale entry exists?
a. Serve the stale entry and refresh in the background. Recommended, because work continues.
b. Show the error and keep the stale entry. The user must retry by hand.`);

it("sends agree in one tap when every pick is the recommendation", async () => {
  const onReply = vi.fn<(text: string) => void>();
  await using screen = await render(<QuestionRoundSheet round={ROUND} onReply={onReply} />);

  await userEvent.click(screen.getByRole("button", { name: "Agree" }));

  expect(onReply.mock.calls).toEqual([["agree"]]);
});

it("picks with a letter in the focused row and sends the change with Ctrl+Enter", async () => {
  const onReply = vi.fn<(text: string) => void>();
  await using screen = await render(<QuestionRoundSheet round={ROUND} onReply={onReply} />);
  const q2 = screen.getByRole("group", { name: "Q2. How long does an entry live?" });

  await userEvent.click(q2.getByRole("button", { name: /^a\. 5 minutes/ }));
  await userEvent.keyboard("b");

  await expect
    .element(q2.getByRole("button", { name: /^b\. 1 minute/ }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onReply.mock.calls).toEqual([["Q2 b, agree to the rest"]]);
});

it("keeps a letter typed in the Other field in that field", async () => {
  const onReply = vi.fn<(text: string) => void>();
  await using screen = await render(<QuestionRoundSheet round={ROUND} onReply={onReply} />);
  const q1 = screen.getByRole("group", { name: "Q1. Which eviction policy?" });

  await userEvent.click(q1.getByRole("button", { name: "Other" }));
  const field = q1.getByRole("textbox", { name: "Own answer for Q1" });
  await expect.element(field).toHaveFocus();
  await expect.element(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await expect.element(screen.getByText("Answer Q1 to send")).toBeVisible();

  await userEvent.keyboard("b{Control>}{Enter}{/Control}");

  await expect.element(field).toHaveValue("b");
  await expect
    .element(q1.getByRole("button", { name: /^b\. Time-based/ }))
    .toHaveAttribute("aria-pressed", "false");
  expect(onReply).not.toHaveBeenCalled();
});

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
