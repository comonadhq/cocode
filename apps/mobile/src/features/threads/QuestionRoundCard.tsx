import {
  formatQuestionRoundReply,
  parseQuestionRound,
  questionRoundReplyAppends,
  resolveQuestionRoundAnswer,
  type QuestionRound,
  type QuestionRoundAnswer,
  type QuestionRoundAnswers,
  type QuestionRoundQuestion,
  type QuestionRoundReply,
} from "@cocode/shared/questionRound";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { composerDraftsAtom } from "../../state/use-composer-drafts";

export interface QuestionRoundComposer {
  readonly draftKey: string;
  readonly editingQueuedMessage: boolean;
  readonly onReply: (reply: string) => void;
}

type QuestionRoundPick = Exclude<QuestionRoundAnswer, { kind: "own" }> | { readonly kind: "own" };

export function QuestionRoundCard(props: {
  readonly text: string;
  readonly composer: QuestionRoundComposer;
}) {
  const round = parseQuestionRound(props.text);
  return round === null ? null : (
    <QuestionRoundAnswerSheet round={round} composer={props.composer} />
  );
}

function QuestionRoundAnswerSheet(props: {
  readonly round: QuestionRound;
  readonly composer: QuestionRoundComposer;
}) {
  const [picks, setPicks] = useState<ReadonlyMap<string, QuestionRoundPick>>(() => new Map());
  const [ownTexts, setOwnTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const answers: QuestionRoundAnswers = new Map(
    Array.from(picks, ([label, pick]): [string, QuestionRoundAnswer] => [
      label,
      pick.kind === "own" ? { kind: "own", text: ownTexts.get(label) ?? "" } : pick,
    ]),
  );
  const appendsReply = useAtomValue(composerDraftsAtom, (drafts) => {
    const draft = drafts[props.composer.draftKey];
    return questionRoundReplyAppends({
      draftText: draft?.text ?? "",
      hasOtherContent: (draft?.attachments.length ?? 0) > 0,
      editingQueuedMessage: props.composer.editingQueuedMessage,
    });
  });
  const reply = formatQuestionRoundReply(props.round, answers);
  const questionCount = props.round.questions.length;
  return (
    <View
      testID="question-round-card"
      className="mt-3 overflow-hidden rounded-[20px] border border-border bg-card-alt"
    >
      <Text
        accessibilityRole="header"
        className="px-4 pb-1 pt-3.5 font-cocode-bold text-base text-foreground"
      >
        {questionCount === 1 ? "Answer the question" : `Answer ${questionCount} questions`}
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
        {reply.kind === "unanswered" ? (
          <Text className="font-sans text-sm text-foreground-muted">
            {unansweredHint(reply.labels)}
          </Text>
        ) : null}
        <Button
          label={sendLabel(reply, appendsReply)}
          tone="primary"
          fullWidth
          disabled={reply.kind !== "ready"}
          onPress={() => {
            if (reply.kind === "ready") props.composer.onReply(reply.text);
          }}
        />
        <Text className="font-sans text-xs text-foreground-muted">
          With text in the composer, this button adds the reply there instead of sending.
        </Text>
      </View>
    </View>
  );
}

function sendLabel(reply: QuestionRoundReply, appendsReply: boolean): string {
  if (appendsReply) return "Add to message";
  return reply.kind === "ready" && reply.agreesToAll ? "Agree" : "Send";
}

function unansweredHint(labels: readonly string[]): string {
  const named = labels.filter((label) => label !== "");
  return named.length === 0 ? "Pick an answer to send" : `Answer ${named.join(", ")} to send`;
}

function QuestionRoundRow(props: {
  readonly question: QuestionRoundQuestion;
  readonly answer: QuestionRoundAnswer | null;
  readonly onPick: (pick: QuestionRoundPick) => void;
  readonly onOwnText: (text: string) => void;
}) {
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
          return (
            <QuestionRoundChip
              key={option.letter}
              letter={option.letter}
              text={option.text}
              recommended={recommended}
              selected={answer?.kind === "option" && answer.letter === option.letter}
              accessibilityLabel={`${labelPrefix}${option.letter}. ${option.text}${
                recommended ? ", recommended" : ""
              }`}
              onPress={() => props.onPick({ kind: "option", letter: option.letter })}
            />
          );
        })}
        <QuestionRoundChip
          letter={null}
          text="Other"
          recommended={false}
          selected={answer?.kind === "own"}
          accessibilityLabel={`${labelPrefix}Other`}
          onPress={() => props.onPick({ kind: "own" })}
        />
      </View>
      <View className="min-h-13.5">
        {answer?.kind === "own" ? (
          <TextInput
            autoFocus
            value={answer.text}
            onChangeText={props.onOwnText}
            placeholder="Your own answer"
            accessibilityLabel={`${labelPrefix}own answer`}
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
        "min-h-11 max-w-full flex-row items-center gap-2 rounded-2xl border px-3 py-2 active:opacity-70",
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
      <Text
        className={cn(
          "shrink font-cocode-medium text-sm",
          props.selected ? "text-foreground" : "text-foreground-secondary",
        )}
      >
        {props.text}
      </Text>
      {props.recommended ? (
        <View className="rounded-full bg-primary/10 px-1.5 py-0.5">
          <Text className="font-cocode-bold text-2xs text-primary-text">Recommended</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
