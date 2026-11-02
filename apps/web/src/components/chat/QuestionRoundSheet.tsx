import {
  formatQuestionRoundReply,
  questionRoundReplyAppends,
  resolveQuestionRoundAnswer,
  type QuestionRound,
  type QuestionRoundAnswer,
  type QuestionRoundAnswers,
  type QuestionRoundQuestion,
  type QuestionRoundReply,
} from "@cocode/shared/questionRound";
import {
  createContext,
  use,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { cn } from "~/lib/utils";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { formatShortcutLabel } from "../../keybindings";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";

const ROW_SELECTOR = "[data-question-round-row]";
const OTHER_CHOICE = "other";
const SEND_SHORTCUT_LABEL = formatShortcutLabel({
  key: "enter",
  modKey: true,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
});

function answerChoice(answer: QuestionRoundAnswer | null): string | null {
  if (answer === null) return null;
  switch (answer.kind) {
    case "option":
      return answer.letter;
    case "own":
      return OTHER_CHOICE;
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

function sendLabel(reply: QuestionRoundReply, replyAppends: boolean): string {
  if (replyAppends) return "Add to message";
  return reply.kind === "ready" && reply.agreesToAll ? "Agree" : "Send";
}

function unansweredHint(labels: readonly string[]): string {
  const named = labels.filter((label) => label !== "");
  return named.length === 0 ? "Answer the question to send" : `Answer ${named.join(", ")} to send`;
}

export const QuestionRoundComposerContext = createContext<{
  readonly draftTarget: ComposerThreadTarget;
  readonly editingQueuedMessage: boolean;
} | null>(null);

const isSendChord = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) && event.key === "Enter";

export function QuestionRoundSheet({
  round,
  onReply,
}: {
  readonly round: QuestionRound;
  readonly onReply: (text: string) => void;
}) {
  const [answers, setAnswers] = useState<QuestionRoundAnswers>(() => new Map());
  const [ownTexts, setOwnTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const composer = use(QuestionRoundComposerContext);
  const replyAppends = useComposerDraftStore((store) => {
    if (composer === null) return false;
    const draft = store.getComposerDraft(composer.draftTarget);
    return questionRoundReplyAppends({
      draftText: draft?.prompt ?? "",
      hasOtherContent: draft !== null && composerDraftHasUserContent({ ...draft, prompt: "" }),
      editingQueuedMessage: composer.editingQueuedMessage,
    });
  });
  const sheetRef = useRef<HTMLDivElement>(null);
  const unansweredHintId = useId();
  const reply = formatQuestionRoundReply(round, answers);
  const questionCount = round.questions.length;

  const setAnswer = (label: string, answer: QuestionRoundAnswer) => {
    setAnswers((current) => new Map(current).set(label, answer));
    if (answer.kind === "own") setOwnTexts((current) => new Map(current).set(label, answer.text));
  };
  const send = () => {
    if (reply.kind === "ready") onReply(reply.text);
  };
  const focusRow = (index: number) => {
    const row = sheetRef.current?.querySelectorAll(ROW_SELECTOR)[index];
    const choice =
      row?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      row?.querySelector<HTMLElement>("button");
    choice?.focus();
  };

  return (
    <div
      ref={sheetRef}
      role="group"
      aria-label="Answer sheet"
      data-question-round-sheet=""
      className="mt-3 rounded-xl border bg-card text-card-foreground"
      onKeyDown={(event) => {
        if (!isSendChord(event) || event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        send();
      }}
    >
      <div className="flex items-baseline justify-between gap-3 border-b px-3 py-2.5">
        <span className="text-sm font-semibold">
          {questionCount === 1 ? "Answer 1 question" : `Answer ${questionCount} questions`}
        </span>
        {round.questions.some((question) => question.recommended !== null) ? (
          <span className="text-xs text-muted-foreground">Recommended picks are on</span>
        ) : null}
      </div>
      {round.questions.map((question, index) => (
        <QuestionRoundRow
          key={question.label}
          question={question}
          answer={resolveQuestionRoundAnswer(question, answers)}
          ownText={ownTexts.get(question.label) ?? ""}
          onAnswer={(answer) => setAnswer(question.label, answer)}
          onMove={(step) => focusRow(index + step)}
        />
      ))}
      <div className="flex flex-col gap-2 px-3 pt-2.5 pb-3">
        <div className="flex items-baseline gap-2.5 rounded-lg border bg-muted px-2.5 py-2">
          <span className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            Reply
          </span>
          {reply.kind === "ready" ? (
            <span className="min-w-0 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
              {reply.text}
            </span>
          ) : (
            <span id={unansweredHintId} className="min-w-0 text-xs text-warning-foreground">
              {unansweredHint(reply.labels)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            With text in the composer, this button adds the reply there instead of sending.
          </p>
          <span className="pointer-coarse:hidden">
            <Kbd>{SEND_SHORTCUT_LABEL}</Kbd>
          </span>
          <Button
            size="sm"
            disabled={reply.kind !== "ready"}
            aria-describedby={reply.kind === "ready" ? undefined : unansweredHintId}
            onClick={send}
          >
            {sendLabel(reply, replyAppends)}
          </Button>
        </div>
      </div>
    </div>
  );
}

function QuestionRoundRow({
  question,
  answer,
  ownText,
  onAnswer,
  onMove,
}: {
  readonly question: QuestionRoundQuestion;
  readonly answer: QuestionRoundAnswer | null;
  readonly ownText: string;
  readonly onAnswer: (answer: QuestionRoundAnswer) => void;
  readonly onMove: (step: 1 | -1) => void;
}) {
  const choice = answerChoice(answer);
  const labelled = question.label !== "";

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.nativeEvent.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      onMove(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    const key = surfaceShortcutKey(event);
    const option = question.options.find((candidate) => candidate.letter.toLowerCase() === key);
    if (option === undefined) return;
    event.preventDefault();
    onAnswer({ kind: "option", letter: option.letter });
    event.currentTarget
      .querySelector<HTMLElement>(`[data-question-round-choice="${option.letter}"]`)
      ?.focus();
  };

  return (
    <div
      role="group"
      aria-label={labelled ? `${question.label}. ${question.title}` : question.title}
      data-question-round-row=""
      className="flex flex-col gap-1.5 border-b px-3 py-2.5 focus-within:bg-foreground/[0.03]"
      onKeyDown={onKeyDown}
    >
      <div className="flex min-w-0 items-baseline gap-2.5">
        {labelled ? (
          <span className="shrink-0 text-xs font-semibold text-muted-foreground">
            {question.label}
          </span>
        ) : null}
        <span className="min-w-0 text-sm font-medium">{question.title}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {question.options.map((option) => {
          const recommended = option.letter === question.recommended;
          const picked = choice === option.letter;
          return (
            <QuestionRoundChoice
              key={option.letter}
              choice={option.letter}
              picked={picked}
              label={`${option.letter}. ${option.text}${recommended ? ", recommended" : ""}`}
              onPick={() => onAnswer({ kind: "option", letter: option.letter })}
            >
              <Badge size="sm" variant={picked ? "default" : "secondary"}>
                {option.letter}
              </Badge>
              <span className="min-w-0 wrap-anywhere">{option.text}</span>
              {recommended ? (
                <Badge size="sm" variant="info">
                  Rec
                </Badge>
              ) : null}
            </QuestionRoundChoice>
          );
        })}
        <QuestionRoundChoice
          choice={OTHER_CHOICE}
          picked={choice === OTHER_CHOICE}
          label="Other"
          onPick={() => {
            if (answer?.kind !== "own") onAnswer({ kind: "own", text: ownText });
          }}
        >
          <span className="ps-1">Other</span>
        </QuestionRoundChoice>
      </div>
      <div className="h-8.5 sm:h-7.5">
        {answer?.kind === "own" ? (
          <Input
            autoFocus
            aria-label={labelled ? `Own answer for ${question.label}` : "Own answer"}
            placeholder="Your own answer"
            autoComplete="off"
            value={answer.text}
            onValueChange={(text) => onAnswer({ kind: "own", text })}
          />
        ) : null}
      </div>
    </div>
  );
}

function QuestionRoundChoice({
  choice,
  picked,
  label,
  onPick,
  children,
}: {
  readonly choice: string;
  readonly picked: boolean;
  readonly label: string;
  readonly onPick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={label}
      data-question-round-choice={choice}
      className={cn(
        "inline-flex min-h-8 max-w-full cursor-pointer items-center gap-2 rounded-lg border py-1 ps-1.5 pe-2.5 text-left text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11",
        picked
          ? "border-primary bg-primary/8 text-foreground"
          : "border-input text-foreground/80 hover:bg-accent",
      )}
      onClick={(event) => {
        // Safari does not focus a clicked button, and the sheet keys act only on focus inside it.
        event.currentTarget.focus({ preventScroll: true });
        onPick();
      }}
    >
      {children}
    </button>
  );
}
