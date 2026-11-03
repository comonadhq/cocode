import { parseQuestionRound, type QuestionRound } from "@cocode/shared/questionRound";
import type { QuestionnaireSubmission } from "@cocode/contracts/questionnaireMcp";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { QuestionRoundComposerContext, QuestionRoundSheet } from "./QuestionRoundSheet";
import { QUESTION_ROUND_SHEET_SELECTOR } from "./QuestionRoundSheet.logic";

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

it("shows option descriptions and submits without changing the draft [control:questionnaire-description-render]", async () => {
  const onSubmit = vi.fn<(submission: QuestionnaireSubmission) => void>();
  const [question, ...questions] = ROUND.questions;
  const [option, secondOption, ...options] = question.options;
  const round = {
    ...ROUND,
    hasDefaults: true,
    questions: [
      {
        ...question,
        options: [
          { ...option, description: "Bounds memory during long sessions." },
          secondOption,
          ...options,
        ],
      },
      ...questions,
    ],
  } satisfies QuestionRound;
  const draftTarget = DraftId.make("questionnaire-sheet-draft");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(draftTarget) };
  store.setPrompt(draftTarget, "Also check the docs.");
  await using screen = await render(
    <QuestionRoundComposerContext value={draftTarget}>
      <QuestionRoundSheet
        round={round}
        request={{ defaults: ["Keep the draft."], isResponding: false, disabled: false, onSubmit }}
      />
    </QuestionRoundComposerContext>,
  );
  await expect.element(screen.getByText("Bounds memory during long sessions.")).toBeVisible();
  await expect.element(screen.getByText("Keep the draft.")).toBeVisible();
  const q1 = screen.getByRole("group", { name: "Q1. Which eviction policy?" });
  await expect
    .element(q1.getByRole("button", { name: /Bounds memory during long sessions\./ }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.click(q1.getByRole("button", { name: "Other" }));
  await userEvent.keyboard("a");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(onSubmit.mock.calls).toEqual([
    [
      {
        answers: {
          Q1: { kind: "own", text: "a" },
          Q2: { kind: "option", optionId: "a" },
          Q3: { kind: "option", optionId: "a" },
        },
        defaultsAccepted: true,
      },
    ],
  ]);
  expect(useComposerDraftStore.getState().getComposerDraft(draftTarget)?.prompt).toBe(
    "Also check the docs.",
  );
});

it("offers Add to message once the draft has text and hands the reply to the composer", async () => {
  const onReply = vi.fn<(text: string) => void>();
  const draftTarget = DraftId.make("question-round-sheet-draft");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(draftTarget) };
  await using screen = await render(
    <QuestionRoundComposerContext value={draftTarget}>
      <QuestionRoundSheet round={ROUND} onReply={onReply} />
    </QuestionRoundComposerContext>,
  );
  await expect.element(screen.getByRole("button", { name: "Agree" })).toBeVisible();

  store.setPrompt(draftTarget, "Also check the docs.");
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));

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
  expect(document.activeElement?.closest(QUESTION_ROUND_SHEET_SELECTOR)).toBe(
    screen.getByRole("group", { name: "Answer sheet" }).element(),
  );
  await expect.element(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onReply.mock.calls).toEqual([["Q2 b, agree to the rest"]]);
});

it("keeps a letter in the Other field and sends the own answer with Ctrl+Enter", async () => {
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
  expect(onReply).toHaveBeenCalledExactlyOnceWith("agree to the rest\nQ1. b");
});

it("brings back the typed Other text when the user picks Other again", async () => {
  const onReply = vi.fn<(text: string) => void>();
  await using screen = await render(<QuestionRoundSheet round={ROUND} onReply={onReply} />);
  const q1 = screen.getByRole("group", { name: "Q1. Which eviction policy?" });

  await userEvent.click(q1.getByRole("button", { name: "Other" }));
  await userEvent.keyboard("Keep both caches");
  await userEvent.click(q1.getByRole("button", { name: /^b\. Time-based/ }));
  await userEvent.click(q1.getByRole("button", { name: "Other" }));

  await expect
    .element(q1.getByRole("textbox", { name: "Own answer for Q1" }))
    .toHaveValue("Keep both caches");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(onReply.mock.calls).toEqual([["agree to the rest\nQ1. Keep both caches"]]);
});
