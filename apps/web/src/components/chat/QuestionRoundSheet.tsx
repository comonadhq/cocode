import type { QuestionnaireSubmission } from "@cocode/contracts/questionnaireMcp";
import {
  formatQuestionRoundReply,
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
import { T, useGT } from "gt-react";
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
    default:
      return answer satisfies never;
  }
}

export const QuestionRoundComposerContext = createContext<ComposerThreadTarget | null>(null);

const isSendChord = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) && event.key === "Enter";

type QuestionRoundSheetProps = { readonly round: QuestionRound } & (
  | { readonly onReply: (text: string) => void; readonly request?: never }
  | {
      readonly onReply?: never;
      readonly request: {
        readonly defaults: ReadonlyArray<string>;
        readonly disabled: boolean;
        readonly isResponding: boolean;
        readonly onSubmit: (submission: QuestionnaireSubmission) => void;
      };
    }
);

export function QuestionRoundSheet(props: QuestionRoundSheetProps) {
  const { round } = props;
  const gt = useGT();
  const [picks, setPicks] = useState<ReadonlyMap<string, QuestionRoundPick>>(() => new Map());
  const [ownTexts, setOwnTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const draftTarget = use(QuestionRoundComposerContext);
  const replyAppends = useComposerDraftStore((store) => {
    if (props.request !== undefined || draftTarget === null) return false;
    const draft = store.getComposerDraft(draftTarget);
    return questionRoundReplyAppends({
      draftText: draft?.prompt ?? "",
      hasOtherContent: draft !== null && composerDraftHasUserContent({ ...draft, prompt: "" }),
    });
  });
  const sheetRef = useRef<HTMLDivElement>(null);
  const unansweredHintId = useId();
  const answers = questionRoundAnswersFromPicks(picks, ownTexts);
  const reply = formatQuestionRoundReply(round, answers);
  const submission = questionRoundSubmission(round, answers);
  const disabled = props.request?.disabled === true || props.request?.isResponding === true;

  const send = () => {
    if (disabled) return;
    if (props.request !== undefined) {
      if (submission.kind === "ready") props.request.onSubmit(submission.submission);
    } else if (reply.kind === "ready") props.onReply(reply.text);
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
      aria-label={gt`Answer sheet`}
      aria-busy={props.request?.isResponding}
      data-question-round-sheet=""
      className="mt-3 rounded-xl border bg-card text-card-foreground"
      onKeyDown={(event) => {
        if (!isSendChord(event)) return;
        event.preventDefault();
        send();
      }}
    >
      <div className="flex items-baseline justify-between gap-3 border-b px-3 py-2.5">
        <span className="text-sm font-semibold">{questionRoundHeading(round)}</span>
        {round.questions.some((question) => question.recommended !== null) ? (
          <span className="text-xs text-muted-foreground">
            <T>Recommended picks are on</T>
          </span>
        ) : null}
      </div>
      {round.questions.map((question, index) => (
        <QuestionRoundRow
          key={question.label}
          question={question}
          answer={resolveQuestionRoundAnswer(question, answers)}
          onPick={(pick) => setPicks((current) => new Map(current).set(question.label, pick))}
          onOwnText={(text) => setOwnTexts((current) => new Map(current).set(question.label, text))}
          onMove={(step) => focusRow(index + step)}
        />
      ))}
      <div className="flex flex-col gap-2 px-3 pt-2.5 pb-3">
        {props.request !== undefined && props.request.defaults.length > 0 ? (
          <div className="text-xs text-muted-foreground">
            <p>
              <T>These defaults apply when you send:</T>
            </p>
            <ul className="list-disc ps-4">
              {Array.from(new Set(props.request.defaults)).map((value) => (
                <li key={value}>{value}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex items-baseline gap-2.5 rounded-lg border bg-muted px-2.5 py-2">
          <span className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            <T>Reply</T>
          </span>
          {reply.kind === "ready" ? (
            <span className="min-w-0 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
              {reply.text}
            </span>
          ) : (
            <span id={unansweredHintId} className="min-w-0 text-xs text-warning-foreground">
              {questionRoundUnansweredHint(reply.labels)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {props.request === undefined
              ? gt`With text in the composer, this button adds the reply there instead of sending.`
              : gt`Send these answers to the agent.`}
          </p>
          <span className="pointer-coarse:hidden">
            <Kbd>{SEND_SHORTCUT_LABEL}</Kbd>
          </span>
          <Button
            size="sm"
            disabled={disabled || reply.kind !== "ready"}
            aria-describedby={reply.kind === "ready" ? undefined : unansweredHintId}
            onClick={send}
          >
            {props.request?.isResponding
              ? gt`Sending...`
              : questionRoundSendLabel(reply, replyAppends)}
          </Button>
        </div>
      </div>
    </div>
  );
}

function QuestionRoundRow({
  question,
  answer,
  onPick,
  onOwnText,
  onMove,
}: {
  readonly question: QuestionRoundQuestion;
  readonly answer: QuestionRoundAnswer | null;
  readonly onPick: (pick: QuestionRoundPick) => void;
  readonly onOwnText: (text: string) => void;
  readonly onMove: (step: 1 | -1) => void;
}) {
  const gt = useGT();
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
    onPick({ kind: "option", letter: option.letter });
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
          const optionDetail =
            option.description === undefined
              ? `${option.letter}. ${option.text}`
              : `${option.letter}. ${option.text}. ${option.description}`;
          return (
            <QuestionRoundChoice
              key={option.letter}
              choice={option.letter}
              picked={picked}
              label={recommended ? gt`${{ option: optionDetail }}, recommended` : optionDetail}
              onPick={() => onPick({ kind: "option", letter: option.letter })}
            >
              <Badge size="sm" variant={picked ? "default" : "secondary"}>
                {option.letter}
              </Badge>
              <span className="flex min-w-0 flex-col gap-0.5 text-start">
                <span className="wrap-anywhere">{option.text}</span>
                {option.description === undefined ? null : (
                  <span className="text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {option.description}
                  </span>
                )}
              </span>
              {recommended ? (
                <Badge size="sm" variant="info">
                  <T>Rec</T>
                </Badge>
              ) : null}
            </QuestionRoundChoice>
          );
        })}
        <QuestionRoundChoice
          choice={OTHER_CHOICE}
          picked={choice === OTHER_CHOICE}
          label={gt`Other`}
          onPick={() => onPick({ kind: "own" })}
        >
          <span className="ps-1">
            <T>Other</T>
          </span>
        </QuestionRoundChoice>
      </div>
      <div className="h-9 sm:h-8">
        {answer?.kind === "own" ? (
          <Input
            autoFocus
            aria-label={labelled ? gt`Own answer for ${{ label: question.label }}` : gt`Own answer`}
            placeholder={gt`Your own answer`}
            autoComplete="off"
            value={answer.text}
            onValueChange={onOwnText}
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
