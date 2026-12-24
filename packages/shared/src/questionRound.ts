import type { OrchestrationV2UserInputQuestion } from "@cocode/contracts/orchestrationV2";
import type {
  AskQuestionsInput,
  QuestionnaireResult,
  QuestionnaireSubmission,
} from "@cocode/contracts/questionnaireMcp";

export interface QuestionRoundOption {
  /** As the agent wrote it, "a" or "A", because the reply echoes it. */
  readonly letter: string;
  /** The first sentence, without the letter, emphasis, code marks or a "(recommended)" marker. */
  readonly text: string;
  readonly description?: string;
}

export interface QuestionRoundQuestion {
  /** As the agent wrote it, "Q1" or "1". Empty for a round of one unlabelled question. */
  readonly label: string;
  readonly title: string;
  readonly options: readonly [QuestionRoundOption, QuestionRoundOption, ...QuestionRoundOption[]];
  /** The letter of one entry in `options`, or null when the agent marked none or several. */
  readonly recommended: string | null;
}

/** The trailing question round of a finished assistant message. The message still renders as written. */
export interface QuestionRound {
  readonly questions: readonly [QuestionRoundQuestion, ...QuestionRoundQuestion[]];
  /** True when bullets under a "Defaults." line follow the questions. An "agree" reply accepts them. */
  readonly hasDefaults: boolean;
}

export type QuestionRoundAnswer =
  | { readonly kind: "option"; readonly letter: string }
  | { readonly kind: "own"; readonly text: string };

/** Keyed by question label. An absent label means the question's recommendation. */
export type QuestionRoundAnswers = ReadonlyMap<string, QuestionRoundAnswer>;

export type QuestionRoundReply =
  | { readonly kind: "ready"; readonly text: string; readonly agreesToAll: boolean }
  | { readonly kind: "unanswered"; readonly labels: readonly [string, ...string[]] };

export function questionRoundRequestQuestions(
  questions: AskQuestionsInput["questions"],
): readonly [OrchestrationV2UserInputQuestion, ...OrchestrationV2UserInputQuestion[]] {
  const stored = (question: AskQuestionsInput["questions"][number], index: number) => ({
    id: `Q${index + 1}`,
    header: `Q${index + 1}`,
    question: question.question,
    options: question.options.map((option, optionIndex) => ({
      label: option.label,
      description: option.description ?? option.label,
      value: String.fromCharCode(97 + optionIndex),
      ...(option.recommended === true ? { recommended: true as const } : {}),
    })),
    allowCustomAnswer: true,
    required: true,
  });
  const [first, ...rest] = questions;
  return [stored(first, 0), ...rest.map((question, index) => stored(question, index + 1))];
}

export function questionRoundFromRequest(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  defaults: ReadonlyArray<string>,
): QuestionRound | null {
  const result: QuestionRoundQuestion[] = [];
  for (const question of questions) {
    const options: QuestionRoundOption[] = [];
    for (const option of question.options) {
      if (option.value === undefined) return null;
      options.push({
        letter: option.value,
        text: option.label,
        ...(option.description === option.label ? {} : { description: option.description }),
      });
    }
    const [first, second, ...rest] = options;
    if (first === undefined || second === undefined) return null;
    const recommended = question.options.filter((option) => option.recommended === true);
    result.push({
      label: question.id,
      title: question.question,
      options: [first, second, ...rest],
      recommended: recommended.length === 1 ? (recommended[0]?.value ?? null) : null,
    });
  }
  const [first, ...rest] = result;
  return first === undefined
    ? null
    : { questions: [first, ...rest], hasDefaults: defaults.length > 0 };
}

export function questionRoundSubmission(
  round: QuestionRound,
  answers: QuestionRoundAnswers,
):
  | { readonly kind: "ready"; readonly submission: QuestionnaireSubmission }
  | Extract<QuestionRoundReply, { readonly kind: "unanswered" }> {
  const explicit: Record<string, QuestionnaireSubmission["answers"][string]> = {};
  const unanswered: string[] = [];
  for (const question of round.questions) {
    const answer = resolveQuestionRoundAnswer(question, answers);
    if (answer === null) {
      unanswered.push(question.label);
    } else if (answer.kind === "option") {
      if (!question.options.some((option) => option.letter === answer.letter)) {
        unanswered.push(question.label);
      } else {
        explicit[question.label] = { kind: "option", optionId: answer.letter };
      }
    } else {
      const text = answer.text.trim();
      if (text === "") unanswered.push(question.label);
      else explicit[question.label] = { kind: "own", text };
    }
  }
  const [first, ...rest] = unanswered;
  return first === undefined
    ? { kind: "ready", submission: { answers: explicit, defaultsAccepted: round.hasDefaults } }
    : { kind: "unanswered", labels: [first, ...rest] };
}

export function validateQuestionRoundSubmission(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  defaults: ReadonlyArray<string>,
  submission: QuestionnaireSubmission,
):
  | ({ readonly kind: "valid" } & Pick<
      Extract<QuestionnaireResult, { readonly status: "answered" }>,
      "answers" | "acceptedDefaults"
    >)
  | {
      readonly kind: "invalid";
      readonly reason:
        | "unknown_question"
        | "missing_answer"
        | "unknown_option"
        | "defaults_not_accepted";
    } {
  if (
    Object.keys(submission.answers).some((id) => !questions.some((question) => question.id === id))
  ) {
    return { kind: "invalid", reason: "unknown_question" };
  }
  if (defaults.length > 0 && !submission.defaultsAccepted) {
    return { kind: "invalid", reason: "defaults_not_accepted" };
  }
  const answers: Extract<
    QuestionnaireResult,
    { readonly status: "answered" }
  >["answers"][number][] = [];
  for (const question of questions) {
    const answer = submission.answers[question.id];
    if (answer === undefined) return { kind: "invalid", reason: "missing_answer" };
    switch (answer.kind) {
      case "option": {
        const option = question.options.find((option) => option.value === answer.optionId);
        if (option === undefined) return { kind: "invalid", reason: "unknown_option" };
        answers.push({
          questionId: question.id,
          question: question.question,
          answer: {
            kind: "option",
            optionId: answer.optionId,
            label: option.label,
            recommended: option.recommended === true,
          },
        });
        break;
      }
      case "own":
        answers.push({ questionId: question.id, question: question.question, answer });
        break;
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
  }
  const [first, ...rest] = answers;
  return first === undefined
    ? { kind: "invalid", reason: "missing_answer" }
    : {
        kind: "valid",
        answers: [first, ...rest],
        acceptedDefaults: submission.defaultsAccepted ? defaults : [],
      };
}

interface ParsedOption {
  readonly letter: string;
  readonly text: string;
  readonly isRecommended: boolean;
}

type Line =
  | { readonly kind: "barrier" }
  | { readonly kind: "blank" }
  | { readonly kind: "defaults" }
  | {
      readonly kind: "header";
      readonly label: string;
      readonly title: string;
      readonly asks: boolean;
    }
  | {
      readonly kind: "question";
      readonly label: string;
      readonly title: string;
      readonly options: readonly ParsedOption[];
    }
  | { readonly kind: "option"; readonly option: ParsedOption }
  | { readonly kind: "text"; readonly text: string; readonly isBullet: boolean };

const MAX_TRAILER_LINES = 6;

const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const BULLET = /^[-*+][ \t]+/;
const CODE_AND_STRONG_MARKS = /\*\*|`/g;
const NUMBERED_HEADER = /^[ \t]{0,3}(\d+)\.[ \t]+\*\*(.+?)\*\*/;
const Q_HEADER = /(?:^(?:#{1,6}[ \t]+)?|[.!?][ \t]+)(Q\d+)[.:)][ \t]+(\S.*)$/;
const OPTION = /^([A-Za-z])(?:[ \t]*\(recommended\))?[.):][ \t]+(\S.*)$/i;
const RECOMMENDED = /\(recommended\)|(?:^|[.!?][ \t]+)recommended\b/i;
const RECOMMENDED_MARKER = /(?<![ \t])[ \t]*\(recommended\)/i;
const FIRST_SENTENCE = /^.*?(?<!\b(?:e\.g|i\.e))[.!?](?=\s|$)/i;
const SENTENCE_BREAK = /(?<!\b(?:e\.g|i\.e))[.!?]\s+/i;
const DEFAULTS = /^Defaults[.:]/;
const INLINE_OPTIONS_START = /^[aA][.)][ \t]/;
const ENDS_WITH_QUESTION = /[?？][\s"'“”‘’«»)\]}*_~!\\]*$/;

const BARRIER: Line = { kind: "barrier" };
const BLANK: Line = { kind: "blank" };
const DEFAULTS_LINE: Line = { kind: "defaults" };

const isBlank = (line: string): boolean => line.trim() === "";
const carriesOptions = (line: Line | undefined): boolean =>
  line?.kind === "option" || line?.kind === "question";
const plain = (text: string): string => text.replace(CODE_AND_STRONG_MARKS, "").trim();
const withoutClosingStop = (text: string): string => text.trim().replace(/[.:]$/, "");
const firstSentence = (text: string): string => FIRST_SENTENCE.exec(text)?.[0] ?? text;

function fenceOf(line: string): string | undefined {
  const match = FENCE.exec(line);
  const fence = match?.[1];
  if (match === null || fence === undefined) return undefined;
  return fence.startsWith("`") && line.slice(match[0].length).includes("`") ? undefined : fence;
}

function fencedLineFlags(lines: readonly string[]): readonly boolean[] {
  let opener: string | null = null;
  return lines.map((line) => {
    const fence = fenceOf(line);
    if (opener === null) {
      opener = fence ?? null;
      return fence !== undefined;
    }
    if (
      fence !== undefined &&
      fence[0] === opener[0] &&
      fence.length >= opener.length &&
      line.trim() === fence
    ) {
      opener = null;
    }
    return true;
  });
}

function parseOption(content: string): ParsedOption | null {
  const [, letter, body] = OPTION.exec(content) ?? [];
  if (letter === undefined || body === undefined) return null;
  return {
    letter,
    text: withoutClosingStop(firstSentence(body.replace(RECOMMENDED_MARKER, ""))),
    isRecommended: RECOMMENDED.test(content),
  };
}

function inlineOptions(text: string): readonly ParsedOption[] | null {
  if (!INLINE_OPTIONS_START.test(text)) return null;
  const options: ParsedOption[] = [];
  let rest = text;
  for (let code = text.charCodeAt(0) + 1; ; code += 1) {
    const letter = String.fromCharCode(code);
    const next = /^[a-z]$/i.test(letter) ? new RegExp(`\\s${letter}[.)]\\s`).exec(rest) : null;
    const option = parseOption(next === null ? rest : rest.slice(0, next.index));
    if (option === null) return null;
    options.push(option);
    if (next === null) return options;
    rest = rest.slice(next.index + 1);
  }
}

function classifyLine(raw: string): Line {
  if (isBlank(raw)) return BLANK;
  const [, number, boldTitle] = NUMBERED_HEADER.exec(raw) ?? [];
  if (number !== undefined && boldTitle !== undefined) {
    const title = withoutClosingStop(plain(boldTitle));
    return { kind: "header", label: number, title, asks: ENDS_WITH_QUESTION.test(title) };
  }
  const plainLine = plain(raw);
  const bullet = BULLET.exec(plainLine);
  const content = bullet === null ? plainLine : plainLine.slice(bullet[0].length);
  const option = parseOption(content);
  if (option !== null) return { kind: "option", option };
  const [, label, rest] = Q_HEADER.exec(content) ?? [];
  if (label !== undefined && rest !== undefined) {
    const sentence = firstSentence(rest);
    const title = withoutClosingStop(sentence);
    const options = inlineOptions(rest.slice(sentence.length).trim());
    return options === null
      ? {
          kind: "header",
          label,
          title,
          asks:
            ENDS_WITH_QUESTION.test(title) ||
            ENDS_WITH_QUESTION.test(rest) ||
            rest.trimEnd().endsWith(":"),
        }
      : { kind: "question", label, title, options };
  }
  if (HEADING.test(raw)) return BARRIER;
  if (DEFAULTS.test(content)) return DEFAULTS_LINE;
  return { kind: "text", text: content, isBullet: bullet !== null };
}

function buildQuestion(
  label: string,
  title: string,
  parsed: readonly ParsedOption[],
): QuestionRoundQuestion | null {
  const [first, second, ...rest] = parsed;
  if (first === undefined || second === undefined) return null;
  if (first.letter !== "a" && first.letter !== "A") return null;
  const start = first.letter.charCodeAt(0);
  if (!parsed.every((option, index) => option.letter.charCodeAt(0) === start + index)) return null;
  const [recommended, ...alsoRecommended] = parsed.filter((option) => option.isRecommended);
  const toOption = ({ letter, text }: ParsedOption): QuestionRoundOption => ({ letter, text });
  return {
    label,
    title,
    options: [toOption(first), toOption(second), ...rest.map(toOption)],
    recommended:
      recommended !== undefined && alsoRecommended.length === 0 ? recommended.letter : null,
  };
}

function followsLabel(previous: string, label: string): boolean {
  const [, prefix, ordinal] = /^(Q?)(\d+)$/.exec(previous) ?? [];
  return ordinal !== undefined && label === `${prefix ?? ""}${Number(ordinal) + 1}`;
}

function isFirstLabel(label: string): boolean {
  return label === "Q1" || label === "1";
}

function labelsRunInOrder(
  questions: QuestionRound["questions"],
  hasOptionsAbove: boolean,
): boolean {
  const [first] = questions;
  const standsAlone = questions.length === 1 && !hasOptionsAbove;
  if (!isFirstLabel(first.label) && !standsAlone) return false;
  return questions.every((question, index) => {
    const previous = questions[index - 1];
    return previous === undefined || followsLabel(previous.label, question.label);
  });
}

function unlabelledTitle(line: Line | undefined): string | null {
  if (line?.kind !== "text" || !line.text.endsWith("?")) return null;
  return line.text.split(SENTENCE_BREAK).at(-1) ?? null;
}

function headerIndexAbove(lines: readonly Line[], index: number): number {
  if (lines[index]?.kind === "header") return index;
  let headerIndex = index;
  let textAsks = false;
  for (;;) {
    const line = lines[headerIndex];
    if (line?.kind === "text") textAsks ||= ENDS_WITH_QUESTION.test(line.text);
    else if (line?.kind !== "blank") break;
    headerIndex -= 1;
  }
  const header = lines[headerIndex];
  return header?.kind === "header" && header.label.startsWith("Q") && (header.asks || textAsks)
    ? headerIndex
    : -1;
}

interface CollectedQuestions {
  readonly questions: readonly QuestionRoundQuestion[];
  readonly startIndex: number;
}

function collectQuestions(
  lines: readonly Line[],
  lastOptionIndex: number,
): CollectedQuestions | null {
  const questions: QuestionRoundQuestion[] = [];
  let index = lastOptionIndex;
  for (;;) {
    const line = lines[index];
    if (line?.kind === "question") {
      const question = buildQuestion(line.label, line.title, line.options);
      if (question === null) return null;
      questions.unshift(question);
      index -= 1;
    } else {
      const options: ParsedOption[] = [];
      for (;;) {
        const current = lines[index];
        if (current?.kind === "option") options.unshift(current.option);
        else if (current?.kind !== "blank") break;
        index -= 1;
      }
      const headerIndex = headerIndexAbove(lines, index);
      const header = lines[headerIndex];
      if (header?.kind !== "header") {
        const title = questions.length === 0 ? unlabelledTitle(lines[index]) : null;
        if (title === null) return null;
        const question = buildQuestion("", title, options);
        return question === null ? null : { questions: [question], startIndex: index };
      }
      const question = buildQuestion(header.label, header.title, options);
      if (question === null) return null;
      questions.unshift(question);
      index = headerIndex - 1;
    }
    while (lines[index]?.kind === "blank") index -= 1;
    if (!carriesOptions(lines[index])) return { questions, startIndex: index + 1 };
  }
}

interface Tail {
  readonly hasDefaults: boolean;
}

function parseTail(lines: readonly Line[]): Tail | null {
  let index = 0;
  while (lines[index]?.kind === "blank") index += 1;
  let hasDefaults = false;
  if (lines[index]?.kind === "defaults") {
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index];
      if (line?.kind === "text" && line.isBullet) hasDefaults = true;
      else if (line?.kind !== "blank") break;
    }
  }
  const trailer = lines.slice(index).filter((line) => line.kind !== "blank");
  if (trailer.length > MAX_TRAILER_LINES) return null;
  return trailer.every((line) => line.kind === "text") ? { hasDefaults } : null;
}

function lastOptionIndex(lines: readonly Line[]): number {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (carriesOptions(lines[index])) return index;
  }
  return -1;
}

/**
 * Finds the question round at the end of finished `text`. Null means "render the message as it
 * is". Text inside a code fence never belongs to a round.
 */
export function parseQuestionRound(text: string): QuestionRound | null {
  const rawLines = text.split(/\r?\n/);
  const fenced = fencedLineFlags(rawLines);
  const lines = rawLines.map((raw, index) =>
    fenced[index] === true ? BARRIER : classifyLine(raw),
  );
  const last = lastOptionIndex(lines);
  if (last < 0) return null;
  const tail = parseTail(lines.slice(last + 1));
  if (tail === null) return null;
  const collected = collectQuestions(lines, last);
  if (collected === null) return null;
  const [first, ...rest] = collected.questions;
  if (first === undefined) return null;
  const questions: QuestionRound["questions"] = [first, ...rest];
  const hasOptionsAbove = lines.findIndex(carriesOptions) < collected.startIndex;
  if (!labelsRunInOrder(questions, hasOptionsAbove)) return null;
  return { questions, hasDefaults: tail.hasDefaults };
}

/** The answer the sheet shows as picked: the user's answer, else the recommendation. */
export function resolveQuestionRoundAnswer(
  question: QuestionRoundQuestion,
  answers: QuestionRoundAnswers,
): QuestionRoundAnswer | null {
  const answer = answers.get(question.label);
  if (answer !== undefined) return answer;
  return question.recommended === null ? null : { kind: "option", letter: question.recommended };
}

export type QuestionRoundPick =
  | { readonly kind: "option"; readonly letter: string }
  | { readonly kind: "own" };

/** Sheet answers. Only an own pick sends the own text that the sheet keeps by label. */
export function questionRoundAnswersFromPicks(
  picks: ReadonlyMap<string, QuestionRoundPick>,
  ownTexts: ReadonlyMap<string, string>,
): QuestionRoundAnswers {
  return new Map(
    Array.from(picks, ([label, pick]): [string, QuestionRoundAnswer] => [
      label,
      pick.kind === "own" ? { kind: "own", text: ownTexts.get(label) ?? "" } : pick,
    ]),
  );
}

function withLabel(label: string, separator: string, text: string): string {
  return label === "" ? text : `${label}${separator}${text}`;
}

/**
 * "agree" when every question takes its recommendation. Otherwise the changed codes, then
 * "agree to the rest" while a recommendation or a default remains, such as "Q2 b, agree to the
 * rest". Each own answer takes its own line, such as "Q3. <text>".
 */
export function formatQuestionRoundReply(
  round: QuestionRound,
  answers: QuestionRoundAnswers,
): QuestionRoundReply {
  const unanswered: string[] = [];
  const codes: string[] = [];
  const ownLines: string[] = [];
  let agreesToRest = round.hasDefaults;
  for (const question of round.questions) {
    const answer = resolveQuestionRoundAnswer(question, answers);
    if (answer === null) {
      unanswered.push(question.label);
      continue;
    }
    switch (answer.kind) {
      case "option":
        if (answer.letter === question.recommended) agreesToRest = true;
        else codes.push(withLabel(question.label, " ", answer.letter));
        break;
      case "own": {
        const text = answer.text.replace(/\s+/g, " ").trim();
        if (text === "") unanswered.push(question.label);
        else ownLines.push(withLabel(question.label, ". ", text));
        break;
      }
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
  }
  const [firstUnanswered, ...moreUnanswered] = unanswered;
  if (firstUnanswered !== undefined) {
    return { kind: "unanswered", labels: [firstUnanswered, ...moreUnanswered] };
  }
  if (codes.length === 0 && ownLines.length === 0) {
    return { kind: "ready", text: "agree", agreesToAll: true };
  }
  const summary = [...codes, ...(agreesToRest ? ["agree to the rest"] : [])].join(", ");
  const text = [summary, ...ownLines].filter((line) => line !== "").join("\n");
  return { kind: "ready", text, agreesToAll: false };
}

/** True when a reply joins the composer draft instead of sending, because the draft has content. */
export function questionRoundReplyAppends(composer: {
  readonly draftText: string;
  readonly hasOtherContent: boolean;
}): boolean {
  return composer.draftText.trim() !== "" || composer.hasOtherContent;
}

/**
 * The text to add at the end of `draftText` to append `reply`. It starts with a newline when
 * the draft has text and no line break at its end.
 */
export function questionRoundReplyAfterDraft(draftText: string, reply: string): string {
  return draftText.trim() !== "" && !draftText.endsWith("\n") ? `\n${reply}` : reply;
}

export function questionRoundHeading(round: QuestionRound): string {
  const count = round.questions.length;
  return count === 1 ? "Answer the question" : `Answer ${count} questions`;
}

export function questionRoundUnansweredHint(labels: readonly string[]): string {
  const named = labels.filter((label) => label !== "");
  return named.length === 0 ? "Answer the question to send" : `Answer ${named.join(", ")} to send`;
}

/** The sheet button label. "Add to message" wins when the reply goes into a draft that has content. */
export function questionRoundSendLabel(
  reply: QuestionRoundReply,
  appendsToDraft: boolean,
): "Add to message" | "Agree" | "Send" {
  if (appendsToDraft) return "Add to message";
  return reply.kind === "ready" && reply.agreesToAll ? "Agree" : "Send";
}

function opensRound(line: string): boolean {
  const letter = OPTION.exec(plain(line))?.[1];
  return letter === "a" || letter === "A";
}

function endsWithBackslashBreak(line: string): boolean {
  const body = line.endsWith("\r") ? line.slice(0, -1) : line;
  let backslashes = 0;
  while (body[body.length - 1 - backslashes] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
}

function withHardBreak(line: string): string {
  return endsWithBackslashBreak(line) ? line : line.replace(/(?<![ \t])[ \t]*(\r?)$/, "  $1");
}

/**
 * Ends each line of a round paragraph, except its last, with a CommonMark hard break, so the
 * question and its options render line by line. Cheap enough for streaming text.
 */
export function withQuestionRoundLineBreaks(text: string): string {
  const lines = text.split("\n");
  const fenced = fencedLineFlags(lines);
  const paragraphs: number[][] = [];
  let paragraph: number[] = [];
  lines.forEach((line, index) => {
    if (fenced[index] === true || isBlank(line)) {
      paragraphs.push(paragraph);
      paragraph = [];
    } else if (BULLET.test(plain(line))) {
      paragraphs.push(paragraph);
      paragraph = [index];
    } else {
      paragraph.push(index);
    }
  });
  paragraphs.push(paragraph);
  const breaks = new Set(
    paragraphs
      .filter((indexes) => indexes.some((index) => opensRound(lines[index] ?? "")))
      .flatMap((indexes) => indexes.slice(0, -1)),
  );
  if (breaks.size === 0) return text;
  return lines.map((line, index) => (breaks.has(index) ? withHardBreak(line) : line)).join("\n");
}
