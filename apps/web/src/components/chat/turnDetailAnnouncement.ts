import type { RunId, ScreenReaderAnnouncements } from "@cocode/contracts";
import * as DateTime from "effect/DateTime";

import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  liveWorkEntryLabel,
  timelineEntryRunId,
  timelineEntryStartsResponse,
} from "./MessagesTimeline.logic";
import { markdownPlainText } from "./timelineMinimapItems";

export interface TurnMessage {
  readonly id: string;
  readonly text: string;
  readonly finished: boolean;
  readonly fresh: boolean;
}

export interface TurnDetail {
  readonly activity: string | null;
  readonly messages: ReadonlyArray<TurnMessage>;
  readonly tailId: string | null;
}

export const NO_TURN_DETAIL: TurnDetail = { activity: null, messages: [], tailId: null };

const ACTIVITY_MAX_LENGTH = 120;
const MESSAGE_MAX_LENGTH = 2_000;

/** Up to `maxLength` code points of `text` without splitting combining marks, or null when it fits. */
function cutText(text: string, maxLength: number): string | null {
  if (text.length <= maxLength) return null;
  const characters = Array.from(text);
  if (characters.length <= maxLength) return null;
  let end = maxLength;
  while (end > 0 && /\p{M}/u.test(characters[end] ?? "")) end -= 1;
  return characters.slice(0, end).join("");
}

function withVerb(work: WorkLogEntry, label: string) {
  if (work.itemType === "file_change") return `Editing ${label}`;
  if (work.itemType !== "file_search" && work.itemType !== "web_search") return label;
  if (/^search(?:ed|ing)?\s/i.test(label)) return label;
  return `${work.itemType === "web_search" ? "Searching the web for" : "Searching for"} ${label}`;
}

type MessageEntry = Extract<TimelineEntry, { kind: "message" }>;

function completedBeforeSuperseded(entry: MessageEntry) {
  const item = entry.projectedItem?.item;
  const supersededAt = entry.attempt?.completedAt ?? null;
  return (
    item?.type === "assistant_message" &&
    item.status === "completed" &&
    item.completedAt !== null &&
    supersededAt !== null &&
    DateTime.isLessThan(item.completedAt, supersededAt)
  );
}

function stepLabel(
  work: WorkLogEntry,
  workspaceRoot: string | undefined,
  windowsHost: boolean,
): string | null {
  if (work.itemType === "reasoning") return "Thinking";
  const status = work.toolLifecycleStatus;
  if (status === "failed" || status === "declined" || status === "stopped") return null;
  const label = liveWorkEntryLabel(work, workspaceRoot, true, windowsHost)
    .replace(/\s+/g, " ")
    .trim();
  if (label === "") return null;
  const spoken = withVerb(work, label);
  const cut = cutText(spoken, ACTIVITY_MAX_LENGTH);
  return cut === null ? spoken : `${cut}…`;
}

export function turnDetail(
  entries: ReadonlyArray<TimelineEntry>,
  workspaceRoot: string | undefined,
  knownTailId: string | null,
  windowsHost = false,
): TurnDetail {
  const messages: TurnMessage[] = [];
  const continuedRunIds = new Set<RunId | null>();
  const continuedAttemptIds = new Set<string>();
  const markContinued = (entry: TimelineEntry, runId: RunId | null) => {
    continuedRunIds.add(runId);
    if (entry.attempt !== undefined) continuedAttemptIds.add(entry.attempt.id);
  };
  let activity: string | null | undefined;
  let fresh = true;
  let index = entries.length - 1;
  for (; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (timelineEntryStartsResponse(entry)) break;
    if (entry.id === knownTailId) fresh = false;
    if (entry.kind === "event") continue;
    if (entry.kind === "work") {
      const work = entry.entry;
      if (work.sourceActivityKind === "context-compaction") {
        activity ??= work.toolLifecycleStatus === "inProgress" ? work.label : null;
        continue;
      }
      if (work.tone !== "tool" && work.itemType !== "reasoning") continue;
      markContinued(entry, work.runId ?? null);
      if (work.itemType === "approval_request" || work.itemType === "user_input_request") continue;
      if (activity === undefined) activity = stepLabel(work, workspaceRoot, windowsHost);
      continue;
    }
    if (entry.kind === "message" && entry.message.role !== "assistant") continue;
    activity ??= null;
    const runId = timelineEntryRunId(entry);
    if (entry.kind === "message") {
      messages.push({
        id: entry.message.id,
        text: entry.message.text,
        finished:
          !entry.message.streaming &&
          continuedRunIds.has(runId) &&
          (entry.attempt?.status !== "superseded" ||
            continuedAttemptIds.has(entry.attempt.id) ||
            completedBeforeSuperseded(entry)),
        fresh,
      });
    }
    markContinued(entry, runId);
  }
  let tailKnown = !fresh;
  if (knownTailId !== null) {
    for (; !tailKnown && index >= 0; index -= 1) tailKnown = entries[index]!.id === knownTailId;
  }
  return {
    activity: activity ?? null,
    messages: (tailKnown
      ? messages
      : messages.map((message) => ({ ...message, fresh: false }))
    ).reverse(),
    tailId: entries.at(-1)?.id ?? null,
  };
}

export interface TurnDetailSnapshot extends TurnDetail {
  readonly level: ScreenReaderAnnouncements;
  readonly status: "working" | "approval" | "input" | "idle";
}

export interface TurnDetailMemory {
  readonly activity: string | null;
  readonly messages: ReadonlyMap<string, boolean>;
  readonly tailId: string | null;
}

const MESSAGE_AUTHOR = "CoCode";

export function nextTurnDetailAnnouncement(
  previous: TurnDetailMemory | null,
  next: TurnDetailSnapshot,
): {
  readonly memory: TurnDetailMemory;
  readonly messages: ReadonlyArray<string>;
  readonly activity: string | null;
} {
  const memory: TurnDetailMemory = {
    activity: next.status === "working" ? next.activity : null,
    messages: new Map(next.messages.map((message) => [message.id, message.finished])),
    tailId: next.tailId,
  };
  if (previous === null || next.level === "status" || next.status === "idle") {
    return { memory, messages: [], activity: null };
  }
  return {
    memory,
    messages: next.messages
      .filter(
        (message) =>
          message.finished &&
          previous.messages.get(message.id) !== true &&
          (message.fresh || previous.messages.has(message.id)),
      )
      .map((message) => {
        const cut = cutText(message.text, MESSAGE_MAX_LENGTH);
        return cut === null
          ? markdownPlainText(message.text)
          : `${markdownPlainText(cut)} More in the thread.`;
      })
      .filter((text) => text !== "")
      .map((text) => `${MESSAGE_AUTHOR}: ${text}`),
    activity:
      next.level === "everything" && memory.activity !== previous.activity ? memory.activity : null,
  };
}
