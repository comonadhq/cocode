import {
  isCompactionCommandMessage,
  type ChatAttachment,
  type MessageId,
  type RunId,
  type ThreadGuestMessage,
  type ThreadGuestShare,
} from "@cocode/contracts";
import { LIVE_ACTIVITY_ROW_ID, type ThreadFeedEntry } from "../../lib/threadActivity";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { threadHasCaughtUpTo } from "@cocode/client-runtime/state/threads";
import { resolveUserMessageGrouping } from "@cocode/client-runtime/user-message";
import type {
  AcknowledgedThreadMessage,
  QueuedThreadMessage,
} from "../../state/thread-outbox-model";

/**
 * A guest's message waiting for the owner's Send or Dismiss. It is a feed row, not the list
 * footer, so the feed follows it arriving and leaving the way it follows any row.
 */
export interface GuestPendingFeedEntry {
  readonly type: "guest-pending";
  readonly id: string;
  readonly createdAt: string;
  readonly guestName: string;
  readonly message: ThreadGuestMessage;
}

export type PendingThreadFeedEntry = ThreadFeedEntry & {
  readonly pendingMessage?: QueuedThreadMessage;
  readonly acknowledged?: boolean;
};

export function messageMediaPreviewKey(
  message: Pick<QueuedThreadMessage, "environmentId" | "threadId" | "messageId">,
  position: number,
  attachment: Pick<ChatAttachment, "name" | "mimeType" | "sizeBytes">,
): string {
  return JSON.stringify([
    message.environmentId,
    message.threadId,
    message.messageId,
    position,
    attachment.name,
    attachment.mimeType.toLowerCase(),
    attachment.sizeBytes,
  ]);
}

// An acknowledged row stops being pending once the thread catches up to it,
// even when the feed hides that message (a rolled-back or cancelled run).
export function selectPendingAcknowledgedMessages(
  acknowledged: ReadonlyArray<AcknowledgedThreadMessage>,
  thread: {
    readonly threadKey: string | null;
    readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
    readonly sequence: number;
    readonly projectedMessages: ReadonlyArray<{ readonly id: string }> | undefined;
  },
): ReadonlyArray<AcknowledgedThreadMessage> {
  return acknowledged.filter(
    (message) =>
      scopedThreadKey(message.environmentId, message.threadId) === thread.threadKey &&
      !thread.queuedMessages.some((queued) => queued.messageId === message.messageId) &&
      !threadHasCaughtUpTo(message, {
        sequence: thread.sequence,
        messages: thread.projectedMessages,
      }),
  );
}

interface PendingTurnFoldFeedEntry {
  readonly type: "pending-fold";
  readonly id: string;
  readonly createdAt: string;
  readonly messageId: MessageId;
}

/** A row of the thread feed's list. */
export type ThreadFeedRow =
  | PendingThreadFeedEntry
  | GuestPendingFeedEntry
  | PendingTurnFoldFeedEntry;

export function appendPendingTurnRows(
  feed: ReadonlyArray<PendingThreadFeedEntry>,
  options: {
    readonly dispatchingMessageId: MessageId | null;
    readonly mayStart: boolean;
    readonly zen: boolean;
  },
): ReadonlyArray<ThreadFeedRow> {
  const last = feed.at(-1);
  if (
    !options.mayStart ||
    last?.type !== "message" ||
    last.message.role !== "user" ||
    last.pendingMessage === undefined ||
    (last.acknowledged !== true &&
      last.pendingMessage.messageId !== options.dispatchingMessageId) ||
    isCompactionCommandMessage({ ...last.message, attachments: last.pendingMessage.attachments }) ||
    feed.some(
      (entry) =>
        entry.id === LIVE_ACTIVITY_ROW_ID ||
        (entry.type === "run-fold" && entry.workingSince !== undefined),
    )
  ) {
    return feed;
  }
  const { messageId, createdAt } = last.pendingMessage;
  const thinking: ThreadFeedEntry = {
    type: "thinking",
    id: LIVE_ACTIVITY_ROW_ID,
    createdAt,
    runId: null,
    label: last.acknowledged === true ? "Starting…" : "Sending…",
  };
  return options.zen
    ? [...feed, thinking]
    : [
        ...feed,
        { type: "pending-fold", id: `pending-fold:${messageId}`, createdAt, messageId },
        thinking,
      ];
}

export type GroupedThreadFeedRow = ThreadFeedRow & {
  readonly userMessageGrouping: ReturnType<typeof resolveUserMessageGrouping>;
};

export function createThreadFeedGrouping() {
  const rows = new WeakMap<ThreadFeedRow, GroupedThreadFeedRow>();
  const ungrouped = resolveUserMessageGrouping(undefined, undefined, undefined);
  return (
    feed: ReadonlyArray<ThreadFeedRow>,
    options: { readonly workflowOpeningMessageId?: string; readonly setupAnchorIndex?: number },
  ): ReadonlyArray<GroupedThreadFeedRow> => {
    const groupingMessage = (index: number) => {
      const entry = feed[index];
      return entry?.type === "message" &&
        entry.message.role === "user" &&
        !isCompactionCommandFeedEntry(entry) &&
        entry.message.id !== options.workflowOpeningMessageId
        ? entry.message
        : undefined;
    };
    return feed.map((entry, index) => {
      const message = groupingMessage(index);
      const grouping =
        message === undefined
          ? ungrouped
          : resolveUserMessageGrouping(
              message,
              index - 1 === options.setupAnchorIndex ? undefined : groupingMessage(index - 1),
              index === options.setupAnchorIndex ? undefined : groupingMessage(index + 1),
            );
      const previous = rows.get(entry);
      if (
        previous?.userMessageGrouping.groupedWithPrevious === grouping.groupedWithPrevious &&
        previous.userMessageGrouping.groupedWithNext === grouping.groupedWithNext &&
        previous.userMessageGrouping.continuesSteer === grouping.continuesSteer
      )
        return previous;
      const row = { ...entry, userMessageGrouping: grouping };
      rows.set(entry, row);
      return row;
    });
  };
}

function feedRowMayTrailAnswer(row: ThreadFeedRow, runId: RunId): boolean {
  switch (row.type) {
    case "message":
    case "thinking":
    case "pending-fold":
    case "html-render":
    case "sent-message":
    case "mcp-app":
      return false;
    case "guest-pending":
      return true;
    case "activity-group":
      return (
        (row.runId === null || row.runId === runId) &&
        !row.activities.some(
          (activity) =>
            activity.live === true || activity.projectedItem.item.type === "proposed_plan",
        )
      );
    case "work-toggle":
      return !row.live && (row.runId === null || row.runId === runId);
    case "viewed-images":
      return row.runId === null || row.runId === runId;
    case "run-fold":
      return row.runId === runId;
    default: {
      const unhandled: never = row;
      return unhandled;
    }
  }
}

export function deriveQuestionRoundMessageId(
  presentedFeed: ReadonlyArray<ThreadFeedRow>,
  waitsOnUser: boolean,
): MessageId | null {
  if (!waitsOnUser) return null;
  const answerIndex = presentedFeed.findLastIndex((entry) => entry.type === "message");
  const answer = presentedFeed[answerIndex];
  if (
    answer?.type !== "message" ||
    answer.message.role !== "assistant" ||
    answer.message.streaming ||
    answer.message.runId === null
  ) {
    return null;
  }
  const { runId } = answer.message;
  return presentedFeed.slice(answerIndex + 1).every((row) => feedRowMayTrailAnswer(row, runId))
    ? answer.message.id
    : null;
}

/** Waiting guest messages go after the transcript, oldest first. */
export function appendGuestPendingMessages(
  presentedFeed: ReadonlyArray<ThreadFeedRow>,
  share: ThreadGuestShare | null,
): ReadonlyArray<ThreadFeedRow> {
  const pending = share?.messages.filter((message) => message.status === "pending") ?? [];
  if (share === null || pending.length === 0) return presentedFeed;
  const guestName = share.guestName ?? "Guest";
  return [
    ...presentedFeed,
    ...pending.map((message): GuestPendingFeedEntry => ({
      type: "guest-pending",
      id: `guest-pending:${message.id}`,
      createdAt: message.submittedAt,
      guestName,
      message,
    })),
  ];
}

export function appendPendingThreadMessages(
  presentedFeed: ReadonlyArray<ThreadFeedEntry>,
  feed: ReadonlyArray<ThreadFeedEntry>,
  queuedMessages: ReadonlyArray<QueuedThreadMessage>,
): ReadonlyArray<PendingThreadFeedEntry> {
  if (queuedMessages.length === 0) return presentedFeed;
  const deliveredIds = new Set(
    feed.flatMap((entry) => (entry.type === "message" ? [entry.message.id] : [])),
  );
  return [
    ...presentedFeed.map((entry): PendingThreadFeedEntry => {
      const pendingMessage = queuedMessages.find(
        (message) => message.creation !== undefined && message.messageId === entry.id,
      );
      return pendingMessage ? { ...entry, pendingMessage, acknowledged: false } : entry;
    }),
    ...queuedMessages
      .filter((message) => !deliveredIds.has(message.messageId))
      .map((pendingMessage): PendingThreadFeedEntry => ({
        type: "message",
        id: pendingMessage.messageId,
        createdAt: pendingMessage.createdAt,
        pendingMessage,
        message: {
          id: pendingMessage.messageId,
          role: "user",
          text: pendingMessage.text,
          attachments: [],
          context: pendingMessage.context,
          createdAt: pendingMessage.createdAt,
          updatedAt: pendingMessage.createdAt,
          runId: null,
          streaming: false,
          visibility: "local",
          sourceThreadId: pendingMessage.threadId,
        },
      })),
  ];
}

export function isCompactionCommandFeedEntry(entry: PendingThreadFeedEntry): boolean {
  return (
    entry.type === "message" &&
    entry.pendingMessage === undefined &&
    isCompactionCommandMessage(entry.message)
  );
}

export function appendAcceptedThreadMessages(
  feed: ReadonlyArray<ThreadFeedEntry>,
  acknowledged: ReadonlyArray<QueuedThreadMessage>,
  creation: QueuedThreadMessage | null,
): ReadonlyArray<PendingThreadFeedEntry> {
  const anchoredCreation =
    creation !== null &&
    !feed.some(
      (entry) =>
        entry.type === "message" &&
        entry.message.id === creation.messageId &&
        entry.message.projectedItem !== undefined,
    )
      ? creation
      : null;
  const accepted =
    anchoredCreation === null
      ? acknowledged
      : [
          ...acknowledged.filter(({ messageId }) => messageId !== anchoredCreation.messageId),
          anchoredCreation,
        ];
  if (accepted.length === 0) return feed;
  return appendPendingThreadMessages(feed, feed, accepted).map((entry) =>
    entry.pendingMessage ? { ...entry, acknowledged: true } : entry,
  );
}
