import {
  formatQuestionRoundReply,
  parseQuestionRound,
  resolveQuestionRoundAnswer,
  type QuestionRound,
  type QuestionRoundAnswer,
  type QuestionRoundAnswers,
  type QuestionRoundQuestion,
} from "@cocode/shared/questionRound";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";

export function QuestionRoundCard(props: {
  readonly text: string;
  readonly onReply: (reply: string) => void;
}) {
  const round = parseQuestionRound(props.text);
  return round === null ? null : <QuestionRoundAnswerSheet round={round} onReply={props.onReply} />;
}

function QuestionRoundAnswerSheet(props: {
  readonly round: QuestionRound;
  readonly onReply: (reply: string) => void;
}) {
  const [answers, setAnswers] = useState<QuestionRoundAnswers>(() => new Map());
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
          onAnswer={(answer) =>
            setAnswers((current) => new Map(current).set(question.label, answer))
          }
        />
      ))}
      <View className="gap-2 px-4 pb-4 pt-3">
        {reply.kind === "unanswered" ? (
          <Text className="font-sans text-sm text-foreground-muted">
            {unansweredHint(reply.labels)}
          </Text>
        ) : null}
        <Button
          label={reply.kind === "ready" && reply.text === "agree" ? "Agree" : "Send"}
          tone="primary"
          fullWidth
          disabled={reply.kind !== "ready"}
          onPress={() => {
            if (reply.kind === "ready") props.onReply(reply.text);
          }}
        />
      </View>
    </View>
  );
}

function unansweredHint(labels: readonly string[]): string {
  const named = labels.filter((label) => label !== "");
  return named.length === 0 ? "Pick an answer to send" : `Answer ${named.join(", ")} to send`;
}

function QuestionRoundRow(props: {
  readonly question: QuestionRoundQuestion;
  readonly answer: QuestionRoundAnswer | null;
  readonly onAnswer: (answer: QuestionRoundAnswer) => void;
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
              onPress={() => props.onAnswer({ kind: "option", letter: option.letter })}
            />
          );
        })}
        <QuestionRoundChip
          letter={null}
          text="Other"
          recommended={false}
          selected={answer?.kind === "own"}
          accessibilityLabel={`${labelPrefix}Other`}
          onPress={() => {
            if (answer?.kind !== "own") props.onAnswer({ kind: "own", text: "" });
          }}
        />
      </View>
      {answer?.kind === "own" ? (
        <TextInput
          autoFocus
          value={answer.text}
          onChangeText={(text) => props.onAnswer({ kind: "own", text })}
          placeholder="Your own answer"
          accessibilityLabel={`${labelPrefix}own answer`}
          returnKeyType="done"
        />
      ) : null}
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
