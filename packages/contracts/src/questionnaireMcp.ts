import * as Schema from "effect/Schema";

import { PositiveInt, RuntimeRequestId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const AskQuestionsOption = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  description: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
  recommended: Schema.optional(Schema.Boolean),
});

const AskQuestionsQuestion = Schema.Struct({
  question: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  options: Schema.Array(AskQuestionsOption).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
}).check(
  Schema.makeFilter((question) =>
    new Set(question.options.map((option) => option.label)).size !== question.options.length
      ? "Give each option a different label."
      : question.options.filter((option) => option.recommended === true).length <= 1 ||
        "Recommend at most one option per question.",
  ),
);

export const AskQuestionsInput = Schema.Struct({
  questions: Schema.NonEmptyArray(AskQuestionsQuestion).check(Schema.isMaxLength(8)),
  defaults: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(300))).check(Schema.isMaxLength(8)),
  ),
  timeoutMs: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(60 * 60 * 1_000))),
});
export type AskQuestionsInput = typeof AskQuestionsInput.Type;

export const QuestionnaireAnswer = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("option"), optionId: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("own"), text: TrimmedNonEmptyString }),
]);
export type QuestionnaireAnswer = typeof QuestionnaireAnswer.Type;

export const QuestionnaireSubmission = Schema.Struct({
  answers: Schema.Record(TrimmedNonEmptyString, QuestionnaireAnswer),
  defaultsAccepted: Schema.Boolean,
});
export type QuestionnaireSubmission = typeof QuestionnaireSubmission.Type;

export const QuestionnaireResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("answered"),
    requestId: RuntimeRequestId,
    answers: Schema.NonEmptyArray(
      Schema.Struct({
        questionId: TrimmedNonEmptyString,
        question: TrimmedNonEmptyString,
        answer: Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("option"),
            optionId: TrimmedNonEmptyString,
            label: TrimmedNonEmptyString,
            recommended: Schema.Boolean,
          }),
          Schema.Struct({ kind: Schema.Literal("own"), text: TrimmedNonEmptyString }),
        ]),
      }),
    ),
    acceptedDefaults: Schema.Array(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    status: Schema.Literals(["cancelled", "expired", "interrupted"]),
    requestId: RuntimeRequestId,
    reason: TrimmedNonEmptyString,
  }),
]);
export type QuestionnaireResult = typeof QuestionnaireResult.Type;
