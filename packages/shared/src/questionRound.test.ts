import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AskQuestionsInput } from "@cocode/contracts/questionnaireMcp";

import {
  formatQuestionRoundReply,
  parseQuestionRound,
  questionRoundAnswersFromPicks,
  questionRoundReplyAfterDraft,
  questionRoundReplyAppends,
  questionRoundSendLabel,
  questionRoundRequestQuestions,
  questionRoundFromRequest,
  questionRoundSubmission,
  validateQuestionRoundSubmission,
  withQuestionRoundLineBreaks,
  type QuestionRound,
  type QuestionRoundAnswer,
  type QuestionRoundAnswers,
  type QuestionRoundPick,
  type QuestionRoundQuestion,
} from "./questionRound.ts";

const decodeAskQuestions = Schema.decodeSync(AskQuestionsInput);

it("preserves option descriptions and submits distinct own answers [control:questionnaire-option-description]", () => {
  const input = decodeAskQuestions({
    questions: [
      {
        question: "Which scope?",
        options: [
          { label: "All", description: "Cover every thread.", recommended: true },
          { label: "One" },
        ],
      },
      {
        question: "Which letter?",
        options: [
          { label: "A", description: "Faster.\nUses more memory.", recommended: true },
          { label: "B", description: "B" },
        ],
      },
    ],
    defaults: ["Keep the draft."],
  });
  const questions = questionRoundRequestQuestions(input.questions);
  expect(
    questions.map((question) => [question.id, ...question.options.map((o) => o.value)]),
  ).toEqual([
    ["Q1", "a", "b"],
    ["Q2", "a", "b"],
  ]);
  const round = questionRoundFromRequest(questions, input.defaults ?? []);
  if (round === null) throw new Error("The stored questionnaire must render.");
  expect(round.questions.map((question) => question.options)).toEqual([
    [
      { letter: "a", text: "All", description: "Cover every thread." },
      { letter: "b", text: "One" },
    ],
    [
      { letter: "a", text: "A", description: "Faster.\nUses more memory." },
      { letter: "b", text: "B" },
    ],
  ]);
  expect(questionRoundSubmission(round, new Map([["Q2", { kind: "own", text: " a " }]]))).toEqual({
    kind: "ready",
    submission: {
      answers: { Q1: { kind: "option", optionId: "a" }, Q2: { kind: "own", text: "a" } },
      defaultsAccepted: true,
    },
  });
  expect(questionRoundSubmission(round, new Map())).toEqual({
    kind: "ready",
    submission: {
      answers: { Q1: { kind: "option", optionId: "a" }, Q2: { kind: "option", optionId: "a" } },
      defaultsAccepted: true,
    },
  });
});

it("rejects stale question and option ids and requires acceptance of listed defaults", () => {
  const input = decodeAskQuestions({
    questions: [{ question: "Scope?", options: [{ label: "All" }, { label: "One" }] }],
  });
  const questions = questionRoundRequestQuestions(input.questions);
  expect(
    validateQuestionRoundSubmission(questions, [], {
      answers: { Q2: { kind: "option", optionId: "a" } },
      defaultsAccepted: false,
    }),
  ).toEqual({ kind: "invalid", reason: "unknown_question" });
  expect(
    validateQuestionRoundSubmission(questions, [], {
      answers: { Q1: { kind: "option", optionId: "z" } },
      defaultsAccepted: false,
    }),
  ).toEqual({ kind: "invalid", reason: "unknown_option" });
  expect(
    validateQuestionRoundSubmission(questions, ["Keep the draft."], {
      answers: { Q1: { kind: "own", text: "a" } },
      defaultsAccepted: false,
    }),
  ).toEqual({ kind: "invalid", reason: "defaults_not_accepted" });
  expect(
    validateQuestionRoundSubmission(questions, ["Keep the draft."], {
      answers: { Q1: { kind: "own", text: "a" } },
      defaultsAccepted: true,
    }),
  ).toEqual({
    kind: "valid",
    answers: [{ questionId: "Q1", question: "Scope?", answer: { kind: "own", text: "a" } }],
    acceptedDefaults: ["Keep the draft."],
  });
});

function summarize(round: QuestionRound | null) {
  if (round === null) return null;
  return {
    questions: round.questions.map((question) =>
      [
        `${question.label} ${question.title}`.trim(),
        ...question.options.map(
          (option) =>
            `${option.letter}${option.letter === question.recommended ? "*" : ""} ${option.text}`,
        ),
      ].join(" | "),
    ),
    hasDefaults: round.hasDefaults,
  };
}

const V1_SEVEN_QUESTIONS = `Q1. Which stale pages does step 1 fix? Step 1 fixes three pages that keep a finished task on screen. \`/approve\` keeps its form after Approve. \`/link\` stays at "Sending approval" when the call fails. Please also tell me the URL where your card stayed.
a. Fix all three pages in step 1. Recommended, because all three are the same defect in the same flow (principle fix-root-causes).
b. Fix \`/approve\` only. The \`/link\` dead end stays.
c. Do a full audit first. Step 1 waits for the audit.

Q2. What does "flat style" mean? You called the old look "flat". The plan re-tunes the current design to the flat language.
a. Re-tune the current design. Recommended, because the tokens reach most screens (principle experience-first).
b. Put the classic values back on the new components. Option b of Q3 gives the same values.
c. Change only the colours and fonts. The look stays less flat.

Q3. Which colour values and which focus ring? Open the token page at /tmp/plans/tokens.html. Today the dark ring is 1.83:1 on the primary, which is under the 3:1 rule.
a. New steps with an \`accent\` ring. Recommended, because the ring is 3.89:1 or more on each canvas (principle prove-it-works).
b. Old steps with an \`accent\` ring.
c. Keep today's ring colours. The ring stays under 3:1 on primary buttons.

Q4. Does mobile follow, and when does it ship? Mobile reads the shared palette. Each release sends an update to phones.
a. Mobile follows, and the step 2 merge ships the update. Recommended, because one shared palette keeps one look (principle outcome-oriented-execution).
b. Mobile follows, but step 2 waits for the release cut.
c. Change web only. That needs a second palette.

Q5. How many PRs? The repo rules say "One request is one PR." So step 1 waits for this answer.
a. Three PRs, one for each session. Recommended, because step 3 writes the production schema (principle sequence-verifiable-units).
b. One PR. Nothing ships until the slowest approval.
c. Two PRs. Steps 1 and 2 go together, and step 3 goes alone.

Q6. Do you grant the step 3 writes to production? The merge applies a migration to the production database. First, one read-only query runs.
a. Grant it after the query. Recommended, because the query proves that the role owns each table (principle fix-root-causes).
b. Grant the cleanup only and skip the migration.
c. Revoke the grants and add nothing.

Q7. What do we do with #11 and #12? #11 needs a service that you set up. #12 needs a test host.
a. Close both as not planned. Recommended, because the issue bodies keep the notes (principle laziness-protocol).
b. Keep both open.
c. Solve #12 with local runs in a later plan. #11 still waits.

Defaults. I decided these because each is cheap to reverse. One "agree" keeps them all.
- The sign-in dialog closes when a session arrives by any path. Because today only the code form closes it. Rejected. Close it in the listener only.
- The logo is 16 px tall, and its link target is 24 px or more. Because web and desktop share one component. Rejected. A desktop-only branch.
- For #13, only the docs change. Because \`example.ts\` already names the rule. Rejected. A typed error.

Answer with short codes, such as "Q1 a, Q2 b". "agree" accepts each recommendation and the defaults.`;

const V1_CONTEXT_BULLETS = `Round 2 is recorded: all 20 of your answers are now settled decisions in the plan. I closed #11 and #12 as not planned.

I checked the facts in your answers against the code. Nothing changes a decision, but two details went into the steps:
- **Mobile links:** to keep them blue, one line in the theme file must change.
- **Update badge:** it reads the primary colour in three lines of the main stylesheet.

Two questions remain.

Q1. Do you grant execution of step 1? Step 1 removes the old sidebar and fixes three pages. It runs as one PR with checkpoints.
a. Yes, build step 1 now with \`tool session start plans/ui.md\`. Recommended, because round 2 settled every decision step 1 depends on (principle never-block-on-the-human).
b. Not yet.

Q2. Do we file the 4 drafts as issues?
- Remove the dead preview-stage code. It can never run.
- Require green CI before a merge to main.
- Move about 237 raw palette classes onto theme tokens.
- Give the five built-in palettes a focus ring of 3:1.

a. File all 4. Recommended, because each is a real defect outside this plan (principle fix-root-causes).
b. Keep them as drafts.

Answer with short codes, such as "Q1 a, Q2 a", or say "agree".`;

const V1_TEXT_AFTER = `Step 1 waves 1 and 2 are on draft PR #12: 7 commits with all gates green. The session now waits for your approval of the sidebar logo.

**Before** (trunk): a 10 px logo with the app label.

![Before, light](/tmp/s1/before-light.png)

**After** (session branch): only the logo, 16 px tall, in a 24 by 28 px home link.

![After, light](/tmp/s1/after-light.png)

Q1. Do you approve the logo-only sidebar brand?
a. Approve it as shown. Recommended, because it does what you asked and keeps a 24 px click target (principle experience-first).
b. Make the logo larger, for example 20 px.
c. Hide the logo too, and keep only the sidebar toggle.

Two things outside the approval:
- **Captures on the PR:** the CLI has no image upload, and the repo forbids committing screenshots.
- **What runs now:** one full web suite run on trunk, then five on the branch.`;

const V2_INLINE_ROUND =
  "1 question is open. Q1: do you approve the logo-only sidebar brand? a. Approve it as shown (recommended). b. Make the logo larger, 20 px. c. Hide the logo too.";

const V2_INLINE_EXPECTED = {
  questions: [
    "Q1 do you approve the logo-only sidebar brand? | a* Approve it as shown | b Make the logo larger, 20 px | c Hide the logo too",
  ],
  hasDefaults: false,
};

const V2_AFTER_STATUS = `I fixed a red CI test and pushed it to PR #12 as one new commit. The new CI run is in progress, and I am watching it.

- **Step 9 is done:** 5 of 5 full web suite runs pass with 5224 tests each.
- **Other gates:** \`check:changed\` passes format, lint and typecheck.
- **Next:** step 10, the hosted-mode check of \`/approve\` and \`/link\`. You must sign in for this check.

${V2_INLINE_ROUND}`;

const V2_AFTER_CHECKS = `All 23 CI checks pass on the new commit in PR #12. The PR is still a draft.

- The new bot comment is the transfer report. All its values stay below their limits.
- **Next:** step 10 checks \`/approve\` and \`/link\` in hosted mode. After it, I mark the PR ready.

${V2_INLINE_ROUND}`;

const V2_REASON_AFTER_MARKER = `Step 10 passed all 3 checks, and the PR #12 Verification now lists the results. A final review of the full diff is running in the background.

![/approve signed out](/tmp/s1/step-10-signed-out.png)
![/link with the call blocked](/tmp/s1/step-10-retry.png)

- **Cleanup:** I signed the test CLI out and deleted its temp folder.
- **Next:** I fix what the review confirms and post the last checkpoint.

Q2: do you approve the step 10 result? a. Approve it (recommended): all 3 checks passed. b. Walk \`/link\` again with a real failure. For that, I restart the dev run, and you sign in again.`;

const V3_BOLD_BULLETS = `PR #12 is ready for review on the latest commit, with 23 of 23 CI checks green.

- **Review:** the final review returned 0 findings.
- **Done:** all 10 steps meet their Exit, and I posted the last checkpoint on the PR.

1 question is open. Q3: may I merge PR #12?

- **a. Merge it now with a merge commit (recommended).** CI is green, and you approved both UI checks. After the merge, I close #13 and #14 by hand.
- **b. Merge it after you add the captures.**
- **c. Do not merge yet.**`;

const V4_TRAILING_DECISIONS = `I finished the audit and stopped before step 2, as you asked, because 4 items need your decision. I made no branches, PRs or pushes.

**Audit:** [audit.md](/tmp/sync/audit.md)
- **Range:** 356 commits since the last sync.
- **Result:** 257 take, 47 adapt, 52 skip. Each commit has its area and a one-line reason.
- **Old styles:** the app already contains legacy styles in 28 places:
  - a theme service with its own colour table;
  - a style hook that points at an old token file.

  The new range adds more of them for mobile. I skip or strip all of it.

**Decisions I need from you.** Reply "agree" to accept all 4 recommendations.
1. **Linked environments:** 13 commits, about 15k lines. They add a link to another machine with its own sign-in flow.
   - **A (recommended):** take it.
   - **B:** skip it.
2. **"Plain sidebar":** the new range deletes the legacy sidebar, which the app still offers as an option.
   - **A (recommended):** take the series and remove the legacy option.
   - **B:** keep the legacy sidebar and skip the series.
3. **Task cache:** it is out of date, and CI does not use it.
   - **A (recommended):** delete it and its CI wiring.
   - **B:** remove only the old endpoint and the hook.
4. **Agent policy:** the new range lets agents test in a browser without asking first.
   - **A:** take the new policy.
   - **B (recommended):** keep "ask first".

**Decided under your rules (tell me if you disagree):**
- Settings "Beta" becomes "Preview", which follows your naming rule.
- The composer rebuild is skipped, because it changes the default look.
- The release step for written release notes is skipped, because it needs a new token.
- The server keeps only one log format.
- The two new panels are taken. Both are off by default.`;

const V4_UNLABELLED_QUESTION = `PR #12 is open with all 18 security fixes, and CI is running. I am watching it and will merge it when its checks are clear.

**PR #12:** [https://example.com/pull/12](https://example.com/pull/12)
- **Proof:** 14 fixes have a test that fails before the fix and passes after.
- **No failing test:** two fixes pass on the old code too.
- **Local gates:** \`check:changed\` passed: lint, typecheck of 34 packages, and 597 tests in 22 files.

**Audit correction:** my first audit read a stale local \`main\`. The PR description now has the corrected numbers.

**Decision needed before the server batch:** your commit hook blocks commits that add casts or long comments. Copied code has many of these. How should copied code come in?
- **A (recommended):** as one merge commit per batch from the renamed snapshot. This is the method in the sync guide, and the hook does not check copied lines then.
- **B:** I rewrite every flagged copied line. That is much more work, and every later sync conflicts on those lines.
- **C:** you add exemptions to a new profile file for the synced paths.`;

const V4_UNMARKED_OPTIONS = `Your list works, but the items depend on each other, so the order matters.

## Your six items

| # | Item | OK? | Needs first |
|---|---|---|---|
| 1 | Export | Yes | Nothing |
| 2 | Import | Yes | Item 1 |

**1. Export.** The new range already has an export button, and the file formats have tests.

## Other gaps

1. **CI time.** All CI is slow now. Fix the slow job first.
2. **Open PRs.** Merge the open PRs first.

## Order: one PR for each step

0. A cleanup PR that renames the old setting everywhere.
1. Merge the open sync PRs.
2. Export.

## Your decisions

The first option is my recommendation each time. Reply "agree" to accept all of them.

1. **Brand in the redesign.**
   - **A:** the new design, plus one small theme file for the name, logo, app icon and accent colour.
   - **B:** the new design with no brand colours.
2. **Dark mode.**
   - **A:** stay light only, and correct the style guide.
   - **B:** add dark mode. This needs a second palette.
3. **Test host.**
   - **A:** a shared machine as a self-hosted runner.
   - **B:** a hosted workflow service, shared by all repos.
   - **C:** local runs only.
4. **Storage format.**
   - **A:** move to it, and accept that old clients cannot read the data.
   - **B:** do not move, and keep the old format as the only format.

When you say go, I start with the cleanup PR. I saved this plan to memory for the next sessions.`;

const LETTERED_SECTIONS = `**Root cause:** The \`/approve\` card stays on screen after Approve because the surface only sets a status line and has no success state.

**a. \`src/ApproveSurface.tsx\`: leaves the card open. Most likely.**
- There is no dialog here. The surface is a standalone page with a glass card look.

**b. Sign-in dialog and hosted gate: they close.**
- The dialog closes after the code is accepted.

**c. \`LinkSurface\` (\`/link\`): no modal.**
- Approve calls \`window.location.replace(answer.url)\`. An error shows an inline alert.

**d. Settings: no modal stays open.**
- No settings dialog approves CLI or device tokens.
- The provider sign-in shows inline in a settings row, not in a dialog.`;

const STORE_QUESTION = `Q1. Which store do we use?
a. Postgres. Recommended, because it already runs.
b. SQLite.`;

const A_TO_Z = Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index));

const ROUNDS = [
  {
    name: "V1 with seven questions, defaults and a closing line",
    text: V1_SEVEN_QUESTIONS,
    expected: {
      questions: [
        "Q1 Which stale pages does step 1 fix? | a* Fix all three pages in step 1 | b Fix /approve only | c Do a full audit first",
        'Q2 What does "flat style" mean? | a* Re-tune the current design | b Put the classic values back on the new components | c Change only the colours and fonts',
        "Q3 Which colour values and which focus ring? | a* New steps with an accent ring | b Old steps with an accent ring | c Keep today's ring colours",
        "Q4 Does mobile follow, and when does it ship? | a* Mobile follows, and the step 2 merge ships the update | b Mobile follows, but step 2 waits for the release cut | c Change web only",
        "Q5 How many PRs? | a* Three PRs, one for each session | b One PR | c Two PRs",
        "Q6 Do you grant the step 3 writes to production? | a* Grant it after the query | b Grant the cleanup only and skip the migration | c Revoke the grants and add nothing",
        "Q7 What do we do with #11 and #12? | a* Close both as not planned | b Keep both open | c Solve #12 with local runs in a later plan",
      ],
      hasDefaults: true,
    },
  },
  {
    name: "V1 with context bullets between a question and its options",
    text: V1_CONTEXT_BULLETS,
    expected: {
      questions: [
        "Q1 Do you grant execution of step 1? | a* Yes, build step 1 now with tool session start plans/ui.md | b Not yet",
        "Q2 Do we file the 4 drafts as issues? | a* File all 4 | b Keep them as drafts",
      ],
      hasDefaults: false,
    },
  },
  {
    name: "V1 followed by a short note",
    text: V1_TEXT_AFTER,
    expected: {
      questions: [
        "Q1 Do you approve the logo-only sidebar brand? | a* Approve it as shown | b Make the logo larger, for example 20 px | c Hide the logo too, and keep only the sidebar toggle",
      ],
      hasDefaults: false,
    },
  },
  { name: "V2 inline after status bullets", text: V2_AFTER_STATUS, expected: V2_INLINE_EXPECTED },
  { name: "V2 inline after a check summary", text: V2_AFTER_CHECKS, expected: V2_INLINE_EXPECTED },
  {
    name: "V2 inline re-asking Q2 with a reason after the marker",
    text: V2_REASON_AFTER_MARKER,
    expected: {
      questions: [
        "Q2 do you approve the step 10 result? | a* Approve it: all 3 checks passed | b Walk /link again with a real failure",
      ],
      hasDefaults: false,
    },
  },
  {
    name: "V3 with bold bulleted options",
    text: V3_BOLD_BULLETS,
    expected: {
      questions: [
        "Q3 may I merge PR #12? | a* Merge it now with a merge commit | b Merge it after you add the captures | c Do not merge yet",
      ],
      hasDefaults: false,
    },
  },
  {
    name: "V4 followed by six lines of decided items",
    text: V4_TRAILING_DECISIONS,
    expected: {
      questions: [
        "1 Linked environments | A* take it | B skip it",
        '2 "Plain sidebar" | A* take the series and remove the legacy option | B keep the legacy sidebar and skip the series',
        "3 Task cache | A* delete it and its CI wiring | B remove only the old endpoint and the hook",
        '4 Agent policy | A take the new policy | B* keep "ask first"',
      ],
      hasDefaults: false,
    },
  },
  {
    name: "V4 as one unlabelled question",
    text: V4_UNLABELLED_QUESTION,
    expected: {
      questions: [
        "How should copied code come in? | A* as one merge commit per batch from the renamed snapshot | B I rewrite every flagged copied line | C you add exemptions to a new profile file for the synced paths",
      ],
      hasDefaults: false,
    },
  },
  {
    name: "V4 with no recommended marker",
    text: V4_UNMARKED_OPTIONS,
    expected: {
      questions: [
        "1 Brand in the redesign | A the new design, plus one small theme file for the name, logo, app icon and accent colour | B the new design with no brand colours",
        "2 Dark mode | A stay light only, and correct the style guide | B add dark mode",
        "3 Test host | A a shared machine as a self-hosted runner | B a hosted workflow service, shared by all repos | C local runs only",
        "4 Storage format | A move to it, and accept that old clients cannot read the data | B do not move, and keep the old format as the only format",
      ],
      hasDefaults: false,
    },
  },
  {
    name: "an unlabelled question after a numbered status list",
    text: `1. **Range:** 356 commits since the last sync.
2. **Result:** 257 take and 52 skip.

How should copied code come in?
- **A (recommended):** as one merge commit per batch.
- **B:** as rewritten lines.`,
    expected: {
      questions: [
        "How should copied code come in? | A* as one merge commit per batch | B as rewritten lines",
      ],
      hasDefaults: false,
    },
  },
  {
    name: "a round after a line that opens with triple-backtick inline code",
    text: `\`\`\`npm i\`\`\` installs it.\n\n${STORE_QUESTION}`,
    expected: {
      questions: ["Q1 Which store do we use? | a* Postgres | b SQLite"],
      hasDefaults: false,
    },
  },
  {
    name: "topic headers with the question on the next line",
    text: `### Q1. Storage
Which store do we use for the queue state?

- **a.** Postgres (recommended)
- **b.** SQLite

### Q2. Queue
Which queue do we use?

- **a.** Redis (recommended)
- **b.** SQS`,
    expected: {
      questions: ["Q1 Storage | a* Postgres | b SQLite", "Q2 Queue | a* Redis | b SQS"],
      hasDefaults: false,
    },
  },
  {
    name: "a header that asks after a first sentence, then a context line",
    text: "Q1. Step 10 passed. Do you approve it?\nThe captures are on the PR.\na. Approve (recommended).\nb. Hold.",
    expected: { questions: ["Q1 Step 10 passed | a* Approve | b Hold"], hasDefaults: false },
  },
  {
    name: "a header that ends with a colon, then a context line",
    text: "Q1. Pick the store:\nPostgres already runs.\na. Postgres (recommended).\nb. SQLite.",
    expected: { questions: ["Q1 Pick the store | a* Postgres | b SQLite"], hasDefaults: false },
  },
  {
    name: "a question title that ends with a quote, then a context line",
    text: 'Q1. Do we keep "ask first?"\nPostgres already runs.\na. Keep it (recommended).\nb. Drop it.',
    expected: {
      questions: ['Q1 Do we keep "ask first?" | a* Keep it | b Drop it'],
      hasDefaults: false,
    },
  },
  {
    name: "a title and an option with e.g.",
    text: "Q1. Do we pin Node, e.g. the LTS?\na. Pin it, e.g. v20.12 (recommended).\nb. Float.",
    expected: {
      questions: ["Q1 Do we pin Node, e.g. the LTS? | a* Pin it, e.g. v20.12 | b Float"],
      hasDefaults: false,
    },
  },
  {
    name: "an unlabelled question with e.g. in its title",
    text: "One call is left. Do we pin Node, e.g. the LTS?\na. Pin it (recommended).\nb. Float.",
    expected: {
      questions: ["Do we pin Node, e.g. the LTS? | a* Pin it | b Float"],
      hasDefaults: false,
    },
  },
  {
    name: "an inline round with i.e. in its title",
    text: "Q1: do we pin Node, i.e. the LTS? a. Pin it (recommended). b. Float.",
    expected: {
      questions: ["Q1 do we pin Node, i.e. the LTS? | a* Pin it | b Float"],
      hasDefaults: false,
    },
  },
  {
    name: "a question with two recommended markers",
    text: "Q1. Which store do we use?\na. Postgres (recommended).\nb. SQLite (recommended).",
    expected: {
      questions: ["Q1 Which store do we use? | a Postgres | b SQLite"],
      hasDefaults: false,
    },
  },
  {
    name: "inline options from A to Z before a lone bracket",
    text: `Q1. Pick one? ${A_TO_Z.map((letter) => `${letter}. Option ${letter}.`).join(" ")} ) tail`,
    expected: {
      questions: [
        `Q1 Pick one? | ${A_TO_Z.map((letter) => `${letter} Option ${letter}`).join(" | ")}`,
      ],
      hasDefaults: false,
    },
  },
];

const NOT_ROUNDS = [
  {
    name: "V5 numbered yes or no items",
    text: `The plan is ready: \`plans/agents.md\`. The strict checker reports 0 errors. Nothing is built yet.

**The review changed the plan in two places.** Each would have failed or caused a bug:
- Refresh tokens were missing 4 files.
- Generating the migration would have created an existing table a second time.

## Questions

Reply "agree" to accept every recommendation, or answer by number.

**Agent plan**
1. Linked environments copy their agent list, with no secrets, to the shared database. Recommended: yes, on by default, and unlinking removes it.
2. The deploy adds the new table to production when the PR merges. Recommended: yes. The table is additive.
3. Access tokens last 1 hour. Recommended: yes. Revoke stays immediate.

**Redesign**

4. The phone app colours now follow the shared palettes. Recommended: keep this. The other choice keeps a second copy of the palette values.
5. In light mode, focus rings have 2.48:1 contrast. Recommended: use a darker blue in light mode only.`,
  },
  {
    name: "V6 decision table",
    text: `The research is done. The full report is at \`research/report.md\`.

## Tokens plus sign-in is the right approach

| Client group | What works |
|---|---|
| Hosted connectors | Sign-in only. |
| Local clients | A static header too. |

Recommended token design:
- A token is a prefixed, signed session.
- It is read-only by default.

## Your decisions

Reply "agree" to accept all the recommendations, or change any of them.

| # | Decision | Recommendation |
|---|---|---|
| D1 | Direction | A: keep sign-in and add personal tokens |
| D2 | Token design | B: prefixed signed session (no migration) |
| D3 | Lifetime | A: 30 days by default, 365 days at most |

This work stays out of the open sync PRs.`,
  },
  {
    name: "V7 approve-only ask",
    text: `The agent plan is built, and the real-client checks pass. Before I push, I need your UI review of the page.

**Built and committed, local only:**
- The 13 plan steps.
- One review fix: peer-link registration from older environments.

![After: agent list with access and last use](/tmp/evidence/after-3-agents-list.png)

One look issue: in the reveal dialog, the long command scrolls sideways instead of wrapping.

Reply "approve" to accept the UI, or tell me what to change.`,
  },
  { name: "a subagent report with lettered sections", text: LETTERED_SECTIONS },
  {
    name: "a subagent report with lettered bullets under a heading",
    text: `### Non-Obvious Things

1. **Letter markers are not list markers.** In CommonMark, only numbered markers start a list.
2. **Single newlines collapse in assistant text.** The assistant path never passes the soft-break flag.

### Hook points on mobile

- **A. A new segment kind in the markdown content** (in the feed file). It follows the template pattern.
- **B. A decoration on the message entry**, as the checkpoint summary is attached.
- **C. A new row kind** in the feed entry content. It is the heaviest option.
- **D. Above the composer**, as the pending input card is. This suits runtime requests only, not text.`,
  },
  {
    name: "a reference to a question line",
    text: `Partial answer from workflow progress:

{"findings":[{"id":"premise-1","severity":"act-on","kind":"human-call","target":"Premises line 163, D3 line 58, Q1 line 177","claim":"Evidence already exists against the premise. Q1 does not quote this, and it frames the classic option as a false choice."}]}`,
  },
  {
    name: "an acknowledgement of an answer",
    text: "You granted the merge (Q3 a). I follow the shipping playbook, so I read it first.",
  },
  {
    name: "prose with a recommendation",
    text: `The plan draft is written, and the design pass is still running in the background.

- **Draft:** \`plans/agents.md\`. It has one session with 15 steps in 6 waves.
- **Store:** the recommended role is a list of agent clients for the whole team. Each environment stays the authority.
- **Next:** I finish the design and review steps, then send the final plan.`,
  },
  {
    name: "a gap in the labels",
    text: `${STORE_QUESTION}

Q3. Which queue do we use?
a. A table queue. Recommended, because it needs no new service.
b. A broker.`,
  },
  {
    name: "two questions that do not start at the first label",
    text: `Q2. Which store do we use?
a. Postgres (recommended).
b. SQLite.

Q3. Which queue do we use?
a. A table queue (recommended).
b. A broker.`,
  },
  {
    name: "a round with a text line between its questions",
    text: `${STORE_QUESTION}
The store holds about 2 GB.

Q2. Which queue do we use?
a. A table queue (recommended).
b. A broker.`,
  },
  {
    name: "inline questions split by a thematic break",
    text: `Q1: which store do we use? a. Postgres (recommended). b. SQLite.

---

Q2: which queue do we use? a. A table queue (recommended). b. A broker.`,
  },
  {
    name: "an unlabelled question below a labelled question",
    text: `${STORE_QUESTION}

How do we deploy it?
- **A (recommended):** on one server.
- **B:** on a hosted service.`,
  },
  {
    name: "a round inside a code fence",
    text: `Use this format:

\`\`\`text
${STORE_QUESTION}
\`\`\``,
  },
  {
    name: "a question with one option",
    text: "Q1. Which store do we use?\na. Postgres (recommended).",
  },
  {
    name: "a recap of answers above a later lettered list",
    text: `Round 1 is recorded in the plan.
Q1: a, Postgres.
Q2: b, a broker.

I build step 1 next. It has two parts:
a. Write the schema.
b. Add the queue worker.`,
  },
  {
    name: "a round followed by more than a short note",
    text: `${STORE_QUESTION}

Notes:
- one
- two
- three
- four
- five
- six`,
  },
];

describe("parseQuestionRound", () => {
  it.each(ROUNDS)("parses $name", ({ text, expected }) => {
    expect(summarize(parseQuestionRound(text))).toEqual(expected);
  });

  it.each(NOT_ROUNDS)("finds no round in $name", ({ text }) => {
    expect(parseQuestionRound(text)).toBeNull();
  });
});

const option = (letter: string): QuestionRoundAnswer => ({ kind: "option", letter });
const own = (text: string): QuestionRoundAnswer => ({ kind: "own", text });
const answers = (
  entries: ReadonlyArray<readonly [string, QuestionRoundAnswer]>,
): QuestionRoundAnswers => new Map(entries);

const STORE: QuestionRoundQuestion = {
  label: "Q1",
  title: "Which store?",
  options: [
    { letter: "a", text: "Postgres" },
    { letter: "b", text: "SQLite" },
  ],
  recommended: "a",
};
const QUEUE: QuestionRoundQuestion = {
  label: "Q2",
  title: "Which queue?",
  options: [
    { letter: "a", text: "A table queue" },
    { letter: "b", text: "A broker" },
  ],
  recommended: "a",
};
const CACHE: QuestionRoundQuestion = {
  label: "Q3",
  title: "Which cache?",
  options: [
    { letter: "a", text: "None" },
    { letter: "b", text: "In memory" },
  ],
  recommended: "b",
};

const THREE_QUESTIONS: QuestionRound = { questions: [STORE, QUEUE, CACHE], hasDefaults: false };

const WITH_DEFAULTS: QuestionRound = { ...THREE_QUESTIONS, hasDefaults: true };

const WITHOUT_QUEUE_RECOMMENDATION: QuestionRound = {
  questions: [STORE, { ...QUEUE, recommended: null }, CACHE],
  hasDefaults: false,
};

const UNLABELLED: QuestionRound = {
  questions: [{ ...STORE, label: "" }],
  hasDefaults: false,
};

describe("formatQuestionRoundReply", () => {
  it.each([
    {
      name: "agrees when every question keeps its recommendation",
      round: THREE_QUESTIONS,
      picks: answers([["Q1", option("a")]]),
      expected: { kind: "ready", text: "agree", agreesToAll: true },
    },
    {
      name: "lists one change and agrees to the rest",
      round: THREE_QUESTIONS,
      picks: answers([["Q2", option("b")]]),
      expected: { kind: "ready", text: "Q2 b, agree to the rest", agreesToAll: false },
    },
    {
      name: "lists only the changes when nothing else remains",
      round: THREE_QUESTIONS,
      picks: answers([
        ["Q1", option("b")],
        ["Q2", option("b")],
        ["Q3", option("a")],
      ]),
      expected: { kind: "ready", text: "Q1 b, Q2 b, Q3 a", agreesToAll: false },
    },
    {
      name: "keeps the defaults when every question changes",
      round: WITH_DEFAULTS,
      picks: answers([
        ["Q1", option("b")],
        ["Q2", option("b")],
        ["Q3", option("a")],
      ]),
      expected: { kind: "ready", text: "Q1 b, Q2 b, Q3 a, agree to the rest", agreesToAll: false },
    },
    {
      name: "puts an own answer on its own line",
      round: THREE_QUESTIONS,
      picks: answers([
        ["Q1", option("b")],
        ["Q3", own("  Redis,\n on the same host ")],
      ]),
      expected: {
        kind: "ready",
        text: "Q1 b, agree to the rest\nQ3. Redis, on the same host",
        agreesToAll: false,
      },
    },
    {
      name: "names questions with no recommendation, no answer or a blank own answer",
      round: WITHOUT_QUEUE_RECOMMENDATION,
      picks: answers([["Q3", own(" ")]]),
      expected: { kind: "unanswered", labels: ["Q2", "Q3"] },
    },
    {
      name: "writes an unlabelled question's answer without a label",
      round: UNLABELLED,
      picks: answers([["", option("b")]]),
      expected: { kind: "ready", text: "b", agreesToAll: false },
    },
  ])("$name", ({ round, picks, expected }) => {
    expect(formatQuestionRoundReply(round, picks)).toEqual(expected);
  });
});

describe("questionRoundAnswersFromPicks", () => {
  const ownTexts = new Map([["Q3", "Retry once"]]);

  it.each<{ name: string; pick: QuestionRoundPick; expected: QuestionRoundAnswer }>([
    {
      name: "sends the kept text for an own pick",
      pick: { kind: "own" },
      expected: own("Retry once"),
    },
    { name: "keeps the own text out of an option pick", pick: option("b"), expected: option("b") },
  ])("$name", ({ pick, expected }) => {
    expect(questionRoundAnswersFromPicks(new Map([["Q3", pick]]), ownTexts)).toEqual(
      new Map([["Q3", expected]]),
    );
  });
});

describe("questionRoundSendLabel", () => {
  const changes = formatQuestionRoundReply(THREE_QUESTIONS, answers([["Q2", option("b")]]));
  const agree = formatQuestionRoundReply(THREE_QUESTIONS, answers([]));

  it.each([
    {
      name: "says Add to message when the reply appends",
      reply: agree,
      appends: true,
      expected: "Add to message",
    },
    {
      name: "says Agree when the reply agrees to everything",
      reply: agree,
      appends: false,
      expected: "Agree",
    },
    {
      name: "says Send for a reply with changes",
      reply: changes,
      appends: false,
      expected: "Send",
    },
  ])("$name", ({ reply, appends, expected }) => {
    expect(questionRoundSendLabel(reply, appends)).toBe(expected);
  });
});

describe("questionRoundReplyAppends", () => {
  const idle = { draftText: "", hasOtherContent: false };

  it.each([
    {
      name: "sends over a draft of only whitespace",
      composer: { ...idle, draftText: " \n" },
      appends: false,
    },
    {
      name: "appends after draft text",
      composer: { ...idle, draftText: "Also check the docs." },
      appends: true,
    },
    {
      name: "appends to a draft that holds only an attachment",
      composer: { ...idle, hasOtherContent: true },
      appends: true,
    },
  ])("$name", ({ composer, appends }) => {
    expect(questionRoundReplyAppends(composer)).toBe(appends);
  });
});

describe("questionRoundReplyAfterDraft", () => {
  it.each([
    { name: "adds no newline after a blank draft", draftText: " ", expected: "agree" },
    { name: "starts a new line after draft text", draftText: "x", expected: "\nagree" },
    {
      name: "adds no newline after a draft that ends with one",
      draftText: "x\n",
      expected: "agree",
    },
  ])("$name", ({ draftText, expected }) => {
    expect(questionRoundReplyAfterDraft(draftText, "agree")).toBe(expected);
  });
});

const MESSAGE_WITH_ROUND = [
  "Two questions remain.",
  "This line stays in its paragraph.",
  "",
  "Q1. Which store do we use?",
  "a. Postgres. Recommended, because it already runs.",
  "b. SQLite.",
  "",
  "Q2. Which queue do we use?",
  "- The queue holds about 10 jobs a minute.",
  "",
  "a. A table queue (recommended).",
  "b. A broker.",
  "",
  "```text",
  "a. fenced",
  "b. lines",
  "```",
  "",
  "Defaults. One agree keeps them.",
  "- Logs stay local.",
  "- Jobs retry twice.",
].join("\n");

describe("withQuestionRoundLineBreaks", () => {
  it("ends each line of a round paragraph except its last with a hard break", () => {
    expect(withQuestionRoundLineBreaks(MESSAGE_WITH_ROUND)).toBe(
      [
        "Two questions remain.",
        "This line stays in its paragraph.",
        "",
        "Q1. Which store do we use?  ",
        "a. Postgres. Recommended, because it already runs.  ",
        "b. SQLite.",
        "",
        "Q2. Which queue do we use?",
        "- The queue holds about 10 jobs a minute.",
        "",
        "a. A table queue (recommended).  ",
        "b. A broker.",
        "",
        "```text",
        "a. fenced",
        "b. lines",
        "```",
        "",
        "Defaults. One agree keeps them.",
        "- Logs stay local.",
        "- Jobs retry twice.",
      ].join("\n"),
    );
  });

  it("adds a hard break after an escaped backslash at the end of a line", () => {
    expect(
      withQuestionRoundLineBreaks("Q1. Which store do we use?\na. Install to C:\\\\\nb. SQLite."),
    ).toBe("Q1. Which store do we use?  \na. Install to C:\\\\  \nb. SQLite.");
  });

  it("changes nothing on a second pass", () => {
    const once = withQuestionRoundLineBreaks(MESSAGE_WITH_ROUND);
    expect(withQuestionRoundLineBreaks(once)).toBe(once);
  });

  it.each([
    { name: "a list-form round", text: V4_TRAILING_DECISIONS },
    { name: "an inline round", text: V2_AFTER_STATUS },
    { name: "lettered sections over bullets", text: LETTERED_SECTIONS },
    {
      name: "backslash hard breaks",
      text: "Q1. Which store do we use?\\\na. Postgres (recommended).\\\nb. SQLite.",
    },
  ])("returns a message with $name as it is", ({ text }) => {
    expect(withQuestionRoundLineBreaks(text)).toBe(text);
  });
});
