import {
  CommandId,
  ThreadId,
  type MessageId,
  type RunAttemptId,
  type TurnItemId,
} from "@cocode/contracts/baseSchemas";
import { StoredThreadAttachmentKey } from "@cocode/contracts/chatAttachment";
import {
  isDeliveredProviderTurn,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
} from "@cocode/contracts/orchestrationV2";
import {
  ThreadAttachmentInUseReason,
  type ThreadAttachmentsRemoveCommand,
} from "@cocode/contracts/threadAttachments";
import * as IdAllocator from "@cocode/provider-core/server/IdAllocator";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@cocode/shared/composerContextReferences";
import { isSlashCommand } from "@cocode/shared/composerTrigger";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import { unsentManualContinuationSource } from "@cocode/shared/orchestrationV2ManualContinuation";
import { latestExecutedRun } from "@cocode/shared/orchestrationV2ThreadError";
import {
  type AttachmentRecord,
  attachmentsOf,
  savedScreenshotOf,
  shownScreenshotKeys,
  withoutAttachments,
} from "@cocode/shared/threadAttachments";
import { screenshotFileOf } from "@cocode/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isDeletableAttachmentId, isThreadAttachmentId } from "../attachmentStore.ts";
import {
  canHoldStoredFile,
  ITEM_TOOL_NAME,
  NAMES_UNLISTED_FILE,
  sharedStart,
} from "./attachmentCount.ts";
import { stoppedPreparation, stoppedRunToContinue, tookItsLastPrompt } from "./CommandPolicy.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { isUnreadSteer } from "./NotificationMailbox.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { shownThreads, worksWithoutRun } from "./StepRetention.ts";

export class OrchestratorAttachmentInUseError extends Schema.TaggedError<OrchestratorAttachmentInUseError>()(
  "OrchestratorAttachmentInUseError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    keys: Schema.Array(StoredThreadAttachmentKey),
    reason: ThreadAttachmentInUseReason,
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "agent-running":
        return "An agent is using this now. Try again when it finishes.";
      case "message-not-sent":
        return "This message did not reach the agent yet. Continue it or send it again first.";
    }
  }
}

type Keys = ReadonlySet<StoredThreadAttachmentKey>;

const FILE_KEY = /^attachment:(.+)$/s;
const ITEM_KEY = /^(?:tool-image:\d+|saved-screenshot):(.+)$/s;
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const mayNameOneOf = (sql: SqlClient.SqlClient, files: ReadonlyArray<string>) =>
  sql`instr(payload_json, ${sharedStart(files)}) > 0`;
const idsIn = (keys: Keys, pattern: RegExp) =>
  [...keys].flatMap((key) => pattern.exec(key)?.[1] ?? []);

const readItems = Effect.fn("attachmentRemoval.readItems")(function* (
  threadId: ThreadId,
  rows: ReadonlyArray<{ readonly turn_item_id: TurnItemId }>,
) {
  const projections = yield* ProjectionStoreV2;
  const items = yield* Effect.forEach(rows, ({ turn_item_id: itemId }) =>
    projections.getTurnItem({ threadId, itemId }),
  );
  return items.filter((item) => item !== null);
});

const readMessages = Effect.fn("attachmentRemoval.readMessages")(function* (
  threadId: ThreadId,
  files: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStoreV2;
  const messageRows = yield* sql<{ readonly message_id: MessageId }>`
    SELECT message_id FROM orchestration_v2_projection_messages
      INDEXED BY orchestration_v2_projection_messages_attachment_idx
    WHERE thread_id = ${threadId} AND attachment_count > 0
      AND ${mayNameOneOf(sql, files)}
    ORDER BY created_at, message_id
  `.pipe(NodeSqliteClient.readOnly);
  const messageIds = messageRows.map((row) => row.message_id);
  const itemRows = yield* sql<{ readonly turn_item_id: TurnItemId }>`
    SELECT turn_item_id FROM orchestration_v2_projection_turn_items
      INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
    WHERE thread_id = ${threadId}
      AND type IN ('user_message', 'assistant_message') AND json_valid(payload_json)
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.messageId') END
        IN (SELECT value FROM json_each(${encodeIds(messageIds)}))
    ORDER BY turn_item_id
  `.pipe(NodeSqliteClient.readOnly);
  const messages = yield* projections.getMessagesById(threadId, messageIds);
  return [...messages.values(), ...(yield* readItems(threadId, itemRows))];
});

const readScreenshotReaders = Effect.fn("attachmentRemoval.readScreenshotReaders")(function* (
  screenshots: ReadonlyArray<string>,
) {
  if (screenshots.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  const mayNameScreenshot = mayNameOneOf(sql, screenshots);
  const rows = yield* sql<{
    readonly thread_id: ThreadId;
    readonly turn_item_id: TurnItemId | null;
  }>`
    WITH RECURSIVE ${shownThreads(sql)},
    reader(thread_id, turn_item_id) AS (
      SELECT thread_id, NULL FROM orchestration_v2_projection_messages
        INDEXED BY orchestration_v2_projection_messages_attachment_idx
      WHERE attachment_count > 0 AND ${mayNameScreenshot}
      UNION
      SELECT thread_id, turn_item_id FROM orchestration_v2_projection_turn_items
        INDEXED BY orchestration_v2_projection_turn_items_unlisted_file_idx
      WHERE ${sql.literal(NAMES_UNLISTED_FILE)} AND ${mayNameScreenshot}
    )
    SELECT reader.thread_id, reader.turn_item_id
    FROM reader
    JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
    WHERE thread.deleted_at IS NULL
      OR thread.thread_id IN (SELECT thread_id FROM shown WHERE thread_id IS NOT NULL)
    ORDER BY reader.thread_id, reader.turn_item_id
  `.pipe(NodeSqliteClient.readOnly);
  const readers = yield* Effect.forEach(
    Map.groupBy(rows, (row) => row.thread_id),
    ([threadId, named]) =>
      Effect.zipWith(
        readMessages(threadId, screenshots),
        readItems(
          threadId,
          named.flatMap(({ turn_item_id }) => (turn_item_id === null ? [] : [{ turn_item_id }])),
        ),
        (replies, opened) => [
          ...replies,
          ...opened.filter(({ status }) => !isOrchestrationV2WorkActive(status)),
        ],
      ),
  );
  return readers.flat();
});

const readRecords = Effect.fn("attachmentRemoval.readRecords")(function* (
  threadId: ThreadId,
  keys: Keys,
) {
  const sql = yield* SqlClient.SqlClient;
  const files = idsIn(keys, FILE_KEY);
  const indexed = yield* sql<{
    readonly turn_item_id: TurnItemId;
    readonly type: string;
    readonly tool_name: string | null;
  }>`
    SELECT turn_item_id, type, ${sql.literal(ITEM_TOOL_NAME)} AS tool_name
    FROM orchestration_v2_projection_turn_items
      INDEXED BY orchestration_v2_projection_turn_items_attachment_idx
    WHERE thread_id = ${threadId} AND attachment_count > 0
  `.pipe(NodeSqliteClient.readOnly);
  const fileRows = indexed.filter((row) => canHoldStoredFile(row.type, row.tool_name));
  const itemRows = yield* sql<{ readonly turn_item_id: TurnItemId }>`
    SELECT value AS turn_item_id FROM json_each(${encodeIds(idsIn(keys, ITEM_KEY))})
    UNION
    SELECT item.turn_item_id
    FROM json_each(${encodeIds(fileRows.map((row) => row.turn_item_id))}) AS wanted
    CROSS JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = wanted.value
    WHERE ${mayNameOneOf(sql, files)}
    ORDER BY turn_item_id
  `.pipe(NodeSqliteClient.readOnly);
  const screenshots = [...keys].flatMap((key) => screenshotFileOf(key) ?? []);
  return [
    ...(yield* readMessages(threadId, [...files, ...screenshots])),
    ...(yield* readItems(threadId, itemRows)),
  ];
});

const readWork = Effect.fn("attachmentRemoval.readWork")(function* (
  threadId: ThreadId,
  files: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStoreV2;
  const { runs: startingRuns } = yield* projections.getThreadRecords(threadId, ["runs"], {
    runStatuses: ["preparing", "starting"],
  });
  const [runless] = yield* sql<{ readonly works: number }>`
    SELECT ${worksWithoutRun(sql, sql`${threadId}`)} AS works
  `.pipe(NodeSqliteClient.readOnly);
  const working = yield* sql<{ readonly run_id: string }>`
    WITH RECURSIVE working(run_id) AS (
      SELECT run_id FROM orchestration_v2_projection_runs
        INDEXED BY orchestration_v2_projection_runs_recovery_idx
      WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        AND status <> 'queued'
      UNION
      SELECT COALESCE(
        json_extract(run.payload_json, '$.restartContinuationOfRunId'),
        json_extract(run.payload_json, '$.usageLimitContinuationOfRunId'),
        json_extract(run.payload_json, '$.manualContinuationOfRunId')
      )
      FROM working JOIN orchestration_v2_projection_runs AS run USING (run_id)
    )
    SELECT run_id FROM working WHERE run_id IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly);
  const runIds = working.map((run) => run.run_id);
  const handed = yield* sql<{ readonly file: string; readonly attempt_id: RunAttemptId }>`
    SELECT file.value AS file, attempt.attempt_id
    FROM json_each(${encodeIds(runIds)}) AS working
    CROSS JOIN orchestration_v2_projection_run_attempts AS attempt
      ON attempt.run_id = working.value,
      json_each(attempt.payload_json, '$.replayedAttachmentIds') AS file
    WHERE attempt.thread_id = ${threadId}
  `.pipe(NodeSqliteClient.readOnly);
  const { providerTurns } = yield* projections.getThreadRecords(threadId, ["providerTurns"], {
    providerTurnAttemptIds: handed.map(({ attempt_id }) => attempt_id),
  });
  const deliveredAttempts = new Set(
    providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const handedPaths = yield* sql<{ readonly file: string }>`
    SELECT file.value AS file
    FROM json_each(${encodeIds(runIds)}) AS working
    CROSS JOIN orchestration_v2_projection_runs AS run ON run.run_id = working.value
    CROSS JOIN orchestration_v2_projection_context_handoffs AS handoff
      ON handoff.thread_id = run.thread_id
        AND run.run_id IN (
          handoff.target_run_id,
          COALESCE(json_extract(handoff.payload_json, '$.delivery.runId'), run.run_id)
        )
    JOIN json_each(${encodeIds(files)}) AS file ON instr(handoff.payload_json, file.value) > 0
  `.pipe(NodeSqliteClient.readOnly);
  return {
    startsTurn: startingRuns.length > 0,
    worksWithoutRun: runless?.works === 1,
    runIds: new Set(runIds),
    handedPaths: new Set(handedPaths.map(({ file }) => file)),
    handedFiles: new Set(handed.map(({ file }) => file)),
    unreadPictures: new Set(
      handed.flatMap(({ file, attempt_id }) => (deliveredAttempts.has(attempt_id) ? [] : [file])),
    ),
  };
});

const becomesAnotherPrompt = (message: OrchestrationV2ConversationMessage, keys: Keys) => {
  const rest = withoutAttachments(message, keys);
  if (!("role" in rest) || rest.attachments.length > 0) return false;
  const kept = new Set(rest.context?.records.map((record) => record.contextId));
  const text = replaceComposerContextReferences(rest.text, (reference) =>
    kept.has(reference.contextId) ? reference.source : "",
  ).trim();
  return (
    text === "" ||
    isAttachmentOnlyBootstrapPrompt(text) ||
    isSlashCommand({ text, attachments: rest.attachments })
  );
};

const readUnsentPrompts = Effect.fn("attachmentRemoval.readUnsentPrompts")(function* (
  threadId: ThreadId,
  records: ReadonlyArray<AttachmentRecord>,
  keys: Keys,
) {
  const changed = records.flatMap((record) =>
    "role" in record && record.runId !== null && becomesAnotherPrompt(record, keys)
      ? [{ id: record.id, runId: record.runId }]
      : [],
  );
  if (changed.length === 0) return new Set<string>();
  const projections = yield* ProjectionStoreV2;
  const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
  if (tookItsLastPrompt(thread)) return new Set<string>();
  const latest = latestExecutedRun(runs);
  const ownRuns = runs.filter((run) => changed.some(({ runId }) => runId === run.id));
  const promptRecords = yield* projections.getThreadRecords(
    threadId,
    ["attempts", "nodes", "providerThreads", "providerTurns", "turnItems"],
    {
      nodeIds: ownRuns.flatMap((run) => run.rootNodeId ?? []),
      turnItemTypes: ["command_execution", "error"],
      turnItemRunIds: [...ownRuns, ...(latest === null ? [] : [latest])].map((run) => run.id),
    },
  );
  const history = { ...promptRecords, runs };
  const stopped = stoppedRunToContinue(history);
  const continued =
    stopped === null
      ? undefined
      : unsentManualContinuationSource({ manualContinuationOfRunId: stopped.id }, history);
  const unreadSteers = new Set(
    records.flatMap((record) =>
      !("role" in record) && record.type === "user_message" && isUnreadSteer(record)
        ? [record.messageId]
        : [],
    ),
  );
  const isUnsent = ({ id, runId }: (typeof changed)[number]) => {
    if (unreadSteers.has(id)) return true;
    const run = ownRuns.find((candidate) => candidate.id === runId);
    return (
      run?.userMessageId === id &&
      (run.status === "queued" ||
        continued?.id === runId ||
        stoppedPreparation(runId, history) !== null)
    );
  };
  return new Set<string>(changed.filter(isUnsent).map(({ id }) => id));
});

const readFileMakers = Effect.fn("attachmentRemoval.readFileMakers")(function* (
  threadId: ThreadId,
) {
  const projections = yield* ProjectionStoreV2;
  const makers = new Set<ThreadId>();
  let next: ThreadId | null = threadId;
  while (next !== null && !makers.has(next)) {
    makers.add(next);
    const thread: OrchestrationV2AppThread | null = yield* projections.findThread(next);
    if (thread === null) break;
    next = isProviderNativeSubagentThread(thread)
      ? thread.lineage.parentThreadId
      : thread.forkedFrom?.type === "run"
        ? thread.forkedFrom.threadId
        : null;
  }
  return [...makers];
});

const isAgentAtWork = (
  { runId }: AttachmentRecord,
  work: Effect.Success<ReturnType<typeof readWork>>,
) => work.startsTurn || (runId === null ? work.worksWithoutRun : work.runIds.has(runId));

export const removeAttachments = Effect.fn("attachmentRemoval.removeAttachments")(function* (
  command: ThreadAttachmentsRemoveCommand,
) {
  const { commandId, threadId } = command;
  const events: Array<OrchestrationV2DomainEvent> = [];
  const effects: Array<PendingOrchestrationEffectV2> = [];
  const requested = new Set(command.keys);
  const heldBy = (record: AttachmentRecord) =>
    attachmentsOf(record).filter(({ key }) => requested.has(key));
  const records = (yield* readRecords(threadId, requested)).filter(
    (record) => heldBy(record).length > 0,
  );
  if (records.length === 0) return { events, effects };

  const work = yield* readWork(threadId, idsIn(requested, FILE_KEY));
  const unsentPrompts = yield* readUnsentPrompts(threadId, records, requested);
  const keysAtWork = records.flatMap((record) => {
    const isAtWork = isAgentAtWork(record, work);
    return heldBy(record).flatMap(({ key, kind, asset }) =>
      isAtWork ||
      (asset._tag === "attachment" &&
        (work.handedPaths.has(asset.attachmentId) ||
          (kind === "image" ? work.unreadPictures : work.handedFiles).has(asset.attachmentId)))
        ? [key]
        : [],
    );
  });
  const keysNotSent = records.flatMap((record) =>
    unsentPrompts.has(record.id) ? heldBy(record).map(({ key }) => key) : [],
  );
  if (keysAtWork.length + keysNotSent.length > 0) {
    return yield* new OrchestratorAttachmentInUseError({
      commandId,
      threadId,
      keys: [...new Set([...keysAtWork, ...keysNotSent])],
      reason: keysAtWork.length > 0 ? "agent-running" : "message-not-sent",
    });
  }

  const projections = yield* ProjectionStoreV2;
  const screenshots = new Set(
    records
      .flatMap((record) => [
        savedScreenshotOf(record, requested),
        ...heldBy(record).map(({ key }) => screenshotFileOf(key)),
      ])
      .flatMap((file) => file ?? []),
  );
  const savedElsewhere = new Set(
    yield* projections.getShownFiles(
      threadId,
      { attachmentIds: [], browserScreenshots: [...screenshots] },
      { includeOwnThread: true, withoutRecords: new Set(records.map(({ id }) => id)) },
    ),
  );
  const browserScreenshots = [...screenshots].filter((name) => !savedElsewhere.has(name));
  const readers = yield* readScreenshotReaders([...screenshots]);
  const removedFrom = (record: AttachmentRecord) =>
    new Set(
      record.threadId === threadId
        ? [...requested, ...shownScreenshotKeys(record, screenshots)]
        : shownScreenshotKeys(record, new Set(browserScreenshots)),
    );
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const now = yield* DateTime.now;
  const changed = new Map([...records, ...readers].map((record) => [String(record.id), record]));
  for (const record of changed.values()) {
    const rest = withoutAttachments(record, removedFrom(record));
    if (rest === record) continue;
    const base = {
      id: yield* idAllocator.allocate.event({ threadId: record.threadId, commandId }),
      threadId: record.threadId,
      ...(record.runId === null ? {} : { runId: record.runId }),
      ...(record.nodeId === null ? {} : { nodeId: record.nodeId }),
      cleanup: true as const,
      removesAttachments: true as const,
      occurredAt: now,
    };
    events.push(
      "role" in rest
        ? { ...base, type: "message.updated", payload: rest }
        : { ...base, type: "turn-item.updated", payload: { ...rest, updatedAt: now } },
    );
  }

  const filesOf = (holders: ReadonlyArray<AttachmentRecord>) =>
    new Set(
      holders
        .flatMap(heldBy)
        .flatMap(({ asset }) => (asset._tag === "attachment" ? [asset.attachmentId] : [])),
    );
  const claimedFiles = filesOf(
    records.filter((record) => "role" in record || record.type !== "dynamic_tool"),
  );
  const makers = yield* readFileMakers(threadId);
  const attachmentIds = [...filesOf(records)]
    .filter(isDeletableAttachmentId)
    .filter(
      (id) => claimedFiles.has(id) || makers.some((maker) => isThreadAttachmentId(maker, id)),
    );
  if (attachmentIds.length > 0 || browserScreenshots.length > 0) {
    effects.push({
      id: `effect:${commandId}:attachment.cleanup`,
      commandId,
      threadId,
      request: {
        type: "attachment.cleanup",
        attachmentIds,
        ...(browserScreenshots.length === 0 ? {} : { browserScreenshots }),
        skipReferenced: true,
      },
    });
  }
  return { events, effects };
});
