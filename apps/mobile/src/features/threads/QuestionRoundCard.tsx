import type { ThreadPendingQuestionnaire } from "@cocode/client-runtime/state/thread-requests";
import type { QuestionnaireSubmission } from "@cocode/contracts/questionnaireMcp";
import {
  formatQuestionRoundReply,
  parseQuestionRound,
  questionRoundAnswersFromPicks,
  questionRoundHeading,
  questionRoundReplyAppends,
  questionRoundSendLabel,
  questionRoundSubmission,
  questionRoundUnansweredHint,
  resolveQuestionRoundAnswer,
  type QuestionRound,
  type QuestionRoundAnswer,
  type QuestionRoundPick,
  type QuestionRoundQuestion,
} from "@cocode/shared/questionRound";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { composerDraftsAtom } from "../../state/use-composer-drafts";

export interface QuestionRoundComposer {
  readonly draftKey: string;
  readonly onReply: (reply: string) => void;
}

interface QuestionnaireControls {
  readonly defaults: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly isResponding: boolean;
  readonly onSubmit: (submission: QuestionnaireSubmission) => void;
}

export function QuestionRoundCard(
  props:
    | {
        readonly text: string;
        readonly composer: QuestionRoundComposer;
        readonly questionnaire?: never;
      }
    | {
        readonly questionnaire: ThreadPendingQuestionnaire;
        readonly controls: QuestionnaireControls;
      },
) {
  if (props.questionnaire !== undefined) {
    return props.questionnaire.round === null ? (
      <Text accessibilityRole="alert">
        <T>This questionnaire cannot be displayed. Stop the agent to close it.</T>
      </Text>
    ) : (
      <QuestionRoundAnswerSheet round={props.questionnaire.round} request={props.controls} />
    );
  }
  const round = parseQuestionRound(props.text);
  return round === null ? null : (
    <QuestionRoundAnswerSheet round={round} composer={props.composer} />
  );
}

function QuestionRoundAnswerSheet(
  props: { readonly round: QuestionRound } & (
    | { readonly composer: QuestionRoundComposer; readonly request?: never }
    | { readonly composer?: never; readonly request: QuestionnaireControls }
  ),
) {
  const gt = useGT();
  const [picks, setPicks] = useState<ReadonlyMap<string, QuestionRoundPick>>(() => new Map());
  const [ownTexts, setOwnTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const answers = questionRoundAnswersFromPicks(picks, ownTexts);
  const appendsReply = useAtomValue(composerDraftsAtom, (drafts) => {
    if (props.composer === undefined) return false;
    const draft = drafts[props.composer.draftKey];
    return questionRoundReplyAppends({
      draftText: draft?.text ?? "",
      hasOtherContent: (draft?.attachments.length ?? 0) > 0,
    });
  });
  const reply = formatQuestionRoundReply(props.round, answers);
  const submission = questionRoundSubmission(props.round, answers);
  return (
    <View
      testID="question-round-card"
      className="mt-3 overflow-hidden rounded-[20px] border border-border bg-card-alt"
    >
      <Text
        accessibilityRole="header"
        className="px-4 pb-1 pt-3.5 font-cocode-bold text-base text-foreground"
      >
        {questionRoundHeading(props.round)}
      </Text>
      {props.round.questions.map((question) => (
        <QuestionRoundRow
          key={question.label}
          question={question}
          answer={resolveQuestionRoundAnswer(question, answers)}
          onPick={(pick) => setPicks((current) => new Map(current).set(question.label, pick))}
          onOwnText={(text) => setOwnTexts((current) => new Map(current).set(question.label, text))}
        />
      ))}
      <View className="gap-2 px-4 pb-4 pt-3">
        {props.request !== undefined && props.request.defaults.length > 0 ? (
          <View className="gap-1">
            <Text className="font-sans text-xs text-foreground-muted">
              <T>These defaults apply when you send:</T>
            </Text>
            {Array.from(new Set(props.request.defaults)).map((value) => (
              <Text key={value} className="font-sans text-xs text-foreground-muted">
                {value}
              </Text>
            ))}
          </View>
        ) : null}
        {reply.kind === "unanswered" ? (
          <Text className="font-sans text-sm text-foreground-muted">
            {questionRoundUnansweredHint(reply.labels)}
          </Text>
        ) : null}
        <Button
          label={
            props.request?.isResponding
              ? gt`Sending...`
              : questionRoundSendLabel(reply, appendsReply)
          }
          tone="primary"
          fullWidth
          disabled={
            reply.kind !== "ready" ||
            props.request?.disabled === true ||
            props.request?.isResponding === true
          }
          onPress={() => {
            if (props.request !== undefined) {
              if (
                !props.request.disabled &&
                !props.request.isResponding &&
                submission.kind === "ready"
              ) {
                props.request.onSubmit(submission.submission);
              }
            } else if (reply.kind === "ready") props.composer.onReply(reply.text);
          }}
        />
        <Text className="font-sans text-xs text-foreground-muted">
          {props.request === undefined ? (
            <T>With text in the composer, this button adds the reply there instead of sending.</T>
          ) : (
            <T>Send these answers to the agent.</T>
          )}
        </Text>
      </View>
    </View>
  );
}

function QuestionRoundRow(props: {
  readonly question: QuestionRoundQuestion;
  readonly answer: QuestionRoundAnswer | null;
  readonly onPick: (pick: QuestionRoundPick) => void;
  readonly onOwnText: (text: string) => void;
}) {
  const gt = useGT();
  const { question, answer } = props;
  const labelPrefix = question.label === "" ? "" : `${question.label} `;
  return (
    <View className="gap-2.5 border-t border-border px-4 py-3">
      <Text accessibilityRole="header" className="font-cocode-medium text-sm text-foreground">
        {question.label === "" ? null : (
          <Text className="font-cocode-bold text-foreground-muted">{labelPrefix}</Text>
        )}
        {question.title}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {question.options.map((option) => {
          const recommended = option.letter === question.recommended;
          const optionSummary =
            option.description === undefined
              ? `${labelPrefix}${option.letter}. ${option.text}`
              : `${labelPrefix}${option.letter}. ${option.text}. ${option.description}`;
          return (
            <QuestionRoundChip
              key={option.letter}
              letter={option.letter}
              text={option.text}
              description={option.description}
              recommended={recommended}
              selected={answer?.kind === "option" && answer.letter === option.letter}
              accessibilityLabel={
                recommended ? gt`${{ option: optionSummary }}, recommended` : optionSummary
              }
              onPress={() => props.onPick({ kind: "option", letter: option.letter })}
            />
          );
        })}
        <QuestionRoundChip
          letter={null}
          text={gt`Other`}
          recommended={false}
          selected={answer?.kind === "own"}
          accessibilityLabel={
            labelPrefix === "" ? gt`Other` : gt`${{ label: question.label }} Other`
          }
          onPress={() => props.onPick({ kind: "own" })}
        />
      </View>
      <View className="min-h-13.5">
        {answer?.kind === "own" ? (
          <TextInput
            autoFocus
            value={answer.text}
            onChangeText={props.onOwnText}
            placeholder={gt`Your own answer`}
            accessibilityLabel={
              labelPrefix === "" ? gt`own answer` : gt`${{ label: question.label }} own answer`
            }
            returnKeyType="done"
          />
        ) : null}
      </View>
    </View>
  );
}

function QuestionRoundChip(props: {
  readonly letter: string | null;
  readonly text: string;
  readonly description?: string | undefined;
  readonly recommended: boolean;
  readonly selected: boolean;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={cn(
        "min-h-[44px] max-w-full flex-row items-center gap-2 rounded-2xl border px-3 py-2 active:opacity-70",
        props.selected ? "border-primary bg-primary/10" : "border-border bg-input",
      )}
    >
      {props.letter === null ? null : (
        <View
          className={cn(
            "size-6 items-center justify-center rounded-full",
            props.selected ? "bg-primary" : "bg-subtle-strong",
          )}
        >
          <Text
            className={cn(
              "font-cocode-bold text-xs",
              props.selected ? "text-primary-foreground" : "text-foreground-secondary",
            )}
          >
            {props.letter}
          </Text>
        </View>
      )}
      <View className="shrink gap-1">
        <Text
          className={cn(
            "font-cocode-medium text-sm",
            props.selected ? "text-foreground" : "text-foreground-secondary",
          )}
        >
          {props.text}
        </Text>
        {props.description === undefined ? null : (
          <Text className="font-sans text-xs text-foreground-muted">{props.description}</Text>
        )}
      </View>
      {props.recommended ? (
        <View className="rounded-full bg-primary/10 px-1.5 py-0.5">
          <Text className="font-cocode-bold text-2xs text-primary-text">
            <T>Recommended</T>
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}
