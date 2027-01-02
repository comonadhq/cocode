import { ThreadId } from "@cocode/contracts/baseSchemas";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  EVENT_LOG_PRUNE_MARK,
  EVENT_LOG_PRUNED_THROUGH,
  readLatestAgentSequence,
} from "../persistence/OrchestrationEventStore.ts";
import { isMissingIndexEntry } from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { expiredOutputMark, makeStepRetention, shownThreads } from "./StepRetention.ts";

export interface ProjectionVerificationV2 {
  readonly valid: boolean;
  readonly schemaVersion: number;
  readonly expectedSequence: number;
  readonly projectionSequence: number;
  readonly unreadableThreadIds: ReadonlyArray<ThreadId>;
  readonly missingThreadIds: ReadonlyArray<ThreadId>;
  readonly unexpectedThreadIds: ReadonlyArray<ThreadId>;
}

export class ProjectionMaintenanceError extends Schema.TaggedError<ProjectionMaintenanceError>()(
  "ProjectionMaintenanceError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export type PruneBound = "prune-mark" | "projections" | "capture-cursor";

export interface ProjectionMaintenanceV2Shape {
  readonly verify: Effect.Effect<ProjectionVerificationV2, ProjectionMaintenanceError>;
  /**
   * Deletes events the projections already cover once they are older than the retained history,
   * then purges any deleted thread that still holds conversation content.
   */
  readonly pruneEventStore: (
    betweenPages?: Effect.Effect<void>,
    options?: { readonly offline?: boolean },
  ) => Effect.Effect<
    {
      readonly deletedEventCount: number;
      readonly deletedReceiptCount: number;
      readonly deletedCaptureHeaderCount: number;
      readonly purgedRowCount: number;
      readonly reclaimableBytes: number;
      readonly boundedBy: PruneBound | null;
    },
    ProjectionMaintenanceError
  >;
  /**
   * Removes a deleted thread's conversation, and that of deleted run-fork sources it alone kept.
   * Returns the number of rows removed.
   */
  readonly purgeDeletedThread: (
    threadId: ThreadId,
  ) => Effect.Effect<number, ProjectionMaintenanceError>;
  /**
   * Deletes the steps of idle threads, the tool output from before a compaction, and the nodes of
   * finished steps, which repeat their items.
   */
  readonly pruneSteps: (options?: { readonly betweenPages?: Effect.Effect<void> }) => Effect.Effect<
    {
      readonly deletedStepCount: number;
      readonly expiredOutputCount: number;
      readonly deletedNodeCount: number;
    },
    ProjectionMaintenanceError
  >;
}

export class ProjectionMaintenanceV2 extends Context.Service<
  ProjectionMaintenanceV2,
  ProjectionMaintenanceV2Shape
>()("cocode/orchestration-v2/ProjectionMaintenance/ProjectionMaintenanceV2") {}

type ProjectionMetadataRow = {
  readonly last_sequence: number | null;
};

// Bounds how long one purge statement holds the writer: on a real database a 500-row batch of
// turn items took about 400 ms, index and count-trigger work included.
const PURGE_BATCH_SIZE = 50;
// Titles default to the first message, so a tombstone cannot keep the real one.
export const DELETED_THREAD_TITLE = "Deleted thread";

// Every thread_id table that holds conversation text. The thread row stays as the tombstone, and
// the metadata that storage cleanup and usage history still read (checkpoints, provider sessions,
// provider turns, run attempts, context transfers) stays with it. Storage cleanup removes the
// checkpoint rows itself, once the refs they name are gone.
export const DELETED_THREAD_CONTENT_TABLES = [
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_plans",
  "mcp_app_model_context",
  // A legacy thread's transcript source; deleting it means the importer has nothing to restore.
  "projection_thread_messages",
] as const;

type PruneMetadataRow = {
  readonly projection_name: string;
  readonly last_sequence: number;
  readonly updated_at: string;
};

const RETAINED_EVENT_HISTORY = Duration.days(1);
export const RETAINED_RECEIPT_HISTORY = Duration.days(30);
// Small pages bound work on the reader worker and synchronous fallback.
const PAGE_SIZE = 50;
const REFERENCE_SCAN_WINDOW = 1000;
const HEAD_SCAN_STREAMS = 500;

export interface PrunePassBounds {
  readonly head: number;
  readonly projections: number;
  readonly captureCursor: number;
  readonly prunedThrough: number;
  readonly mark: { readonly sequence: number; readonly updatedAt: DateTime.Utc } | null;
}

export interface PrunePassPlan {
  readonly events: { readonly throughSequence: number; readonly boundedBy: PruneBound } | null;
  readonly nextMark: number | null;
  readonly receipts: {
    readonly throughResultSequence: number;
    readonly visitAcceptedBefore: DateTime.Utc;
    readonly acceptedBefore: DateTime.Utc;
  };
  readonly legacyThroughSequence: number;
  readonly captureHeadersThroughSequence: number;
}

const tightestPruneLimit = (limits: {
  readonly mark: number;
  readonly projections: number;
  readonly captureCursor: number;
}) => {
  const candidates: ReadonlyArray<{ readonly sequence: number; readonly bound: PruneBound }> = [
    { sequence: limits.mark, bound: "prune-mark" },
    { sequence: limits.projections, bound: "projections" },
    { sequence: limits.captureCursor - 1, bound: "capture-cursor" },
  ];
  return candidates.reduce((tightest, next) =>
    next.sequence < tightest.sequence ? next : tightest,
  );
};

export const planPrunePass = (bounds: PrunePassBounds, now: DateTime.Utc): PrunePassPlan => {
  const markIsDue =
    bounds.mark !== null &&
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(bounds.mark.updatedAt) >=
      Duration.toMillis(RETAINED_EVENT_HISTORY);
  const events =
    bounds.mark !== null && markIsDue
      ? (() => {
          const limit = tightestPruneLimit({
            mark: bounds.mark.sequence,
            projections: bounds.projections,
            captureCursor: bounds.captureCursor,
          });
          return {
            throughSequence: Math.max(0, limit.sequence),
            boundedBy: limit.bound,
          };
        })()
      : null;
  const hasCaptureCursor = bounds.captureCursor > 0;
  return {
    events,
    nextMark: bounds.mark === null || markIsDue ? bounds.head : null,
    receipts: {
      throughResultSequence: hasCaptureCursor
        ? Math.min(bounds.head, bounds.projections, bounds.captureCursor)
        : -1,
      visitAcceptedBefore: DateTime.subtractDuration(now, RETAINED_EVENT_HISTORY),
      acceptedBefore: DateTime.subtractDuration(now, RETAINED_RECEIPT_HISTORY),
    },
    legacyThroughSequence: hasCaptureCursor
      ? Math.max(0, Math.min(bounds.head, bounds.captureCursor - 1))
      : 0,
    captureHeadersThroughSequence: hasCaptureCursor ? bounds.captureCursor : 0,
  };
};

export const layer: Layer.Layer<
  ProjectionMaintenanceV2,
  never,
  ProjectionStore.ProjectionStoreV2 | SqlClient.SqlClient
> = Layer.effect(
  ProjectionMaintenanceV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;

    const verify = Effect.gen(function* () {
      const expectedThreadRows = yield* sql<{ readonly thread_id: string }>`
        SELECT DISTINCT stream_id AS thread_id
        FROM orchestration_events INDEXED BY orchestration_events_v2_created_threads_idx
        WHERE application_event_version = 2
          AND aggregate_kind = 'thread'
          AND event_type = 'thread.created'
        ORDER BY stream_id ASC
      `;
      const projectionRows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id
        FROM orchestration_v2_projection_threads
        ORDER BY thread_id ASC
      `;
      const actualIds = projectionRows.map((row) => ThreadId.make(row.thread_id));
      const expectedIds = expectedThreadRows.map((row) => ThreadId.make(row.thread_id));
      const actualSet = new Set(actualIds);
      const expectedSet = new Set(expectedIds);
      const missingThreadIds = expectedIds.filter((threadId) => !actualSet.has(threadId));
      const unexpectedThreadIds = actualIds.filter((threadId) => !expectedSet.has(threadId));
      const unreadableThreadIds = yield* projectionStore.getUnreadableThreadIds();
      const metadata = yield* sql<ProjectionMetadataRow>`
        SELECT MAX(last_sequence) AS last_sequence
        FROM orchestration_v2_projection_threads
      `;
      const expectedSequence = yield* readLatestAgentSequence(sql);
      const schemaVersion = ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION;
      const projectionSequence = metadata[0]?.last_sequence ?? 0;
      return {
        valid:
          projectionSequence === expectedSequence &&
          missingThreadIds.length === 0 &&
          unexpectedThreadIds.length === 0 &&
          unreadableThreadIds.length === 0,
        schemaVersion,
        expectedSequence,
        projectionSequence,
        unreadableThreadIds,
        missingThreadIds,
        unexpectedThreadIds,
      } satisfies ProjectionVerificationV2;
    }).pipe(sql.withTransaction);

    // Database recovery can leave blank payloads, and one malformed read fails the whole statement.
    // Only CASE guarantees that json_valid is checked first.
    const promptSequence = sql`CASE WHEN json_valid(payload_json) THEN
      CASE WHEN json_type(payload_json, '$.promptSequence') = 'integer'
        THEN json_extract(payload_json, '$.promptSequence') END
    END`;
    const isRunning = sql`(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.status') END
    ) IS 'running'`;

    const writeMetadata = (name: string, sequence: number, at: DateTime.Utc) => sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      )
      VALUES (
        ${name},
        ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
        ${sequence},
        ${DateTime.formatIso(at)}
      )
      ON CONFLICT(projection_name) DO UPDATE SET
        last_sequence = excluded.last_sequence,
        updated_at = excluded.updated_at
    `;

    const readPromptReferences = Effect.fnUntraced(function* (
      afterSequence: number,
      throughSequence: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = new Set<number>();
      for (let cursor = afterSequence; cursor < throughSequence;) {
        const windowEnd = Math.min(cursor + REFERENCE_SCAN_WINDOW, throughSequence);
        const rows = yield* sql<{ readonly prompt_sequence: number }>`
          SELECT ${promptSequence} AS prompt_sequence
          FROM orchestration_events
          WHERE sequence > ${cursor}
            AND sequence <= ${windowEnd}
            AND event_type IN ('subagent.updated', 'turn-item.updated')
            AND ${promptSequence} IS NOT NULL
        `.pipe(NodeSqliteClient.readOnly);
        for (const row of rows) referenced.add(row.prompt_sequence);
        cursor = windowEnd;
        yield* betweenPages;
      }
      return referenced;
    });

    const loadProtectedReceipts = Effect.fnUntraced(function* () {
      const [outboxRows, webhookRows, requestRows] = yield* Effect.all([
        sql<{ readonly effect_id: string; readonly command_id: string }>`
          SELECT effect_id, command_id
          FROM orchestration_v2_effect_outbox
          WHERE status IN ('pending', 'running')
        `.pipe(NodeSqliteClient.readOnly),
        sql<{ readonly task_id: string; readonly delivery_id: string }>`
          SELECT task_id, delivery_id
          FROM scheduled_task_webhook_pending
          WHERE state IN ('pending', 'dispatching', 'running')
        `.pipe(NodeSqliteClient.readOnly),
        sql<{ readonly runtime_request_id: string }>`
          SELECT runtime_request_id
          FROM orchestration_v2_projection_runtime_requests
          WHERE status = 'pending'
        `.pipe(NodeSqliteClient.readOnly),
      ]);
      const exact = new Set<string>();
      const prefixes: Array<string> = [];
      const suffixes: Array<string> = [];
      for (const row of outboxRows) {
        exact.add(row.command_id);
        exact.add(`command:mailbox-accepted:${row.effect_id}`);
        exact.add(`command:steer-follow-up:${row.effect_id}`);
        prefixes.push(`${row.command_id}:`, `${row.effect_id}:`);
      }
      for (const row of webhookRows) {
        const key = `scheduled-task:${row.task_id}:webhook:${row.delivery_id}`;
        exact.add(key);
        prefixes.push(`${key}:`);
      }
      for (const row of requestRows) {
        prefixes.push(`${row.runtime_request_id}:`);
        suffixes.push(`:${row.runtime_request_id}`);
      }
      return (commandId: string) =>
        exact.has(commandId) ||
        prefixes.some((prefix) => commandId.startsWith(prefix)) ||
        suffixes.some((suffix) => commandId.endsWith(suffix));
    });

    const pruneCommandReceiptTier = Effect.fnUntraced(function* (input: {
      readonly tier: "visit" | "other";
      readonly acceptedBeforeIso: string;
      readonly throughResultSequence: number;
      readonly throughReceiptRowId: number;
      readonly isProtected: (commandId: string) => boolean;
      readonly betweenPages: Effect.Effect<void>;
    }) {
      let deleted = 0;
      let cursorAcceptedAt = "";
      let cursorRowId = 0;
      for (;;) {
        const rows = yield* (
          input.tier === "visit"
            ? sql<{
                readonly row_id: number;
                readonly command_id: string;
                readonly accepted_at: string;
                readonly result_sequence: number;
              }>`
              SELECT
                receipt.rowid AS row_id,
                receipt.command_id,
                receipt.accepted_at,
                receipt.result_sequence
              FROM orchestration_command_receipts AS receipt
                INDEXED BY idx_orch_command_receipts_v2_visits
              WHERE receipt.command_type = 'thread.visit'
                AND receipt.accepted_at <= ${input.acceptedBeforeIso}
                AND (receipt.accepted_at, receipt.rowid) > (${cursorAcceptedAt}, ${cursorRowId})
                AND receipt.rowid <= ${input.throughReceiptRowId}
              ORDER BY receipt.accepted_at ASC, receipt.rowid ASC
              LIMIT ${PAGE_SIZE}
            `
            : sql<{
                readonly row_id: number;
                readonly command_id: string;
                readonly accepted_at: string;
                readonly result_sequence: number;
              }>`
              SELECT
                receipt.rowid AS row_id,
                receipt.command_id,
                receipt.accepted_at,
                receipt.result_sequence
              FROM orchestration_command_receipts AS receipt
                INDEXED BY idx_orch_command_receipts_v2_other
              WHERE receipt.command_type NOT IN ('legacy', 'thread.visit')
                AND receipt.accepted_at <= ${input.acceptedBeforeIso}
                AND (receipt.accepted_at, receipt.rowid) > (${cursorAcceptedAt}, ${cursorRowId})
                AND receipt.rowid <= ${input.throughReceiptRowId}
              ORDER BY receipt.accepted_at ASC, receipt.rowid ASC
              LIMIT ${PAGE_SIZE}
            `
        ).pipe(NodeSqliteClient.readOnly);
        const eligible = rows.filter(
          (row) =>
            row.result_sequence <= input.throughResultSequence &&
            !input.isProtected(row.command_id),
        );
        yield* Effect.yieldNow;
        if (eligible.length > 0) {
          deleted += yield* sql.withTransaction(
            Effect.gen(function* () {
              let batchDeleted = 0;
              for (const row of eligible) {
                const removed = yield* sql<{ readonly command_id: string }>`
                  DELETE FROM orchestration_command_receipts
                  WHERE command_id = ${row.command_id}
                    AND accepted_at = ${row.accepted_at}
                    AND result_sequence = ${row.result_sequence}
                    AND rowid = ${row.row_id}
                  RETURNING command_id
                `;
                batchDeleted += removed.length;
              }
              return batchDeleted;
            }),
          );
          yield* Effect.yieldNow;
        }
        yield* input.betweenPages;
        if (rows.length < PAGE_SIZE) break;
        const last = rows.at(-1)!;
        cursorAcceptedAt = last.accepted_at;
        cursorRowId = last.row_id;
      }
      return deleted;
    });

    const pruneCommandReceipts = Effect.fnUntraced(function* (
      receiptPlan: PrunePassPlan["receipts"],
      throughReceiptRowId: number,
      betweenPages: Effect.Effect<void>,
    ) {
      if (receiptPlan.throughResultSequence < 0 || throughReceiptRowId <= 0) return 0;
      const isProtected = yield* loadProtectedReceipts();
      let deleted = 0;
      deleted += yield* pruneCommandReceiptTier({
        tier: "visit",
        acceptedBeforeIso: DateTime.formatIso(receiptPlan.visitAcceptedBefore),
        throughResultSequence: receiptPlan.throughResultSequence,
        throughReceiptRowId,
        isProtected,
        betweenPages,
      });
      deleted += yield* pruneCommandReceiptTier({
        tier: "other",
        acceptedBeforeIso: DateTime.formatIso(receiptPlan.acceptedBefore),
        throughResultSequence: receiptPlan.throughResultSequence,
        throughReceiptRowId,
        isProtected,
        betweenPages,
      });
      return deleted;
    });

    // One row missing from an index fails the whole page, so delete such a page row by row and keep
    // that row. Repairing the index here would hold the writer for minutes on a large database.
    // Pass sequences newest first: a kept row adds the older anchor it borrows from to `referenced`.
    const deleteEvents = Effect.fnUntraced(function* (
      sequences: ReadonlyArray<number>,
      referenced: Set<number>,
    ) {
      const obsolete = sequences.filter((sequence) => !referenced.has(sequence));
      if (obsolete.length === 0) return 0;
      // The failed statement may already have changed other indexes, so each attempt rolls back.
      const remove = (batch: ReadonlyArray<number>) =>
        sql
          .withTransaction(sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(batch)}`)
          .pipe(Effect.as(batch.length));
      const removeEach = Effect.gen(function* () {
        let deleted = 0;
        for (const sequence of obsolete) {
          if (referenced.has(sequence)) continue;
          deleted += yield* remove([sequence]).pipe(
            Effect.catchIf(isMissingIndexEntry, () =>
              sql<{ readonly prompt_sequence: number | null }>`
                SELECT ${promptSequence} AS prompt_sequence
                FROM orchestration_events WHERE sequence = ${sequence}
              `.pipe(
                Effect.map(([row]) => {
                  if (row && row.prompt_sequence !== null) referenced.add(row.prompt_sequence);
                  return 0;
                }),
              ),
            ),
          );
        }
        yield* Effect.logWarning(
          "Kept history events that a damaged database index cannot delete.",
          { keptEventCount: obsolete.length - deleted },
        );
        return deleted;
      });
      return yield* remove(obsolete).pipe(Effect.catchIf(isMissingIndexEntry, () => removeEach));
    });

    // Each offline phase is one transaction, so retrying only the failed one keeps earlier counts.
    const repairIndexesOnce = <A, E, R>(phase: Effect.Effect<A, E, R>) =>
      phase.pipe(
        Effect.catchIf(isMissingIndexEntry, () =>
          sql`REINDEX orchestration_events`.pipe(Effect.andThen(phase)),
        ),
      );

    const pruneEvents = Effect.fnUntraced(function* (
      throughSequence: number,
      head: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = yield* readPromptReferences(throughSequence, head, betweenPages);
      // Stream heads at or below the boundary are kept, so the anchors they borrow must stay too.
      let below: { readonly kind: string; readonly stream: string } | undefined;
      while (true) {
        const start = below
          ? sql`SELECT ${below.kind}, ${below.stream}, NULL, 0`
          : sql`
              SELECT aggregate_kind, stream_id, sequence, 1 FROM (
                SELECT aggregate_kind, stream_id, sequence FROM orchestration_events
                ORDER BY aggregate_kind DESC, stream_id DESC, stream_version DESC
                LIMIT 1
              )
            `;
        const heads = yield* sql<{
          readonly aggregate_kind: string;
          readonly stream_id: string;
          readonly prompt_sequence: number | null;
        }>`
          WITH RECURSIVE heads(aggregate_kind, stream_id, sequence, n) AS (
            ${start}
            UNION ALL
            SELECT event.aggregate_kind, event.stream_id, event.sequence, heads.n + 1
            FROM heads
            JOIN orchestration_events AS event ON event.sequence = coalesce(
              (
                SELECT sequence FROM orchestration_events
                WHERE aggregate_kind = heads.aggregate_kind AND stream_id < heads.stream_id
                ORDER BY stream_id DESC, stream_version DESC
                LIMIT 1
              ),
              (
                SELECT sequence FROM orchestration_events
                WHERE aggregate_kind < heads.aggregate_kind
                ORDER BY aggregate_kind DESC, stream_id DESC, stream_version DESC
                LIMIT 1
              )
            )
            WHERE heads.n < ${HEAD_SCAN_STREAMS}
          )
          SELECT
            event.aggregate_kind,
            event.stream_id,
            CASE
              WHEN event.sequence <= ${throughSequence}
                AND event.event_type IN ('subagent.updated', 'turn-item.updated')
              THEN ${promptSequence}
            END AS prompt_sequence
          FROM heads
          JOIN orchestration_events AS event ON event.sequence = heads.sequence
          ORDER BY heads.n
        `.pipe(NodeSqliteClient.readOnly);
        for (const row of heads) {
          if (row.prompt_sequence !== null) referenced.add(row.prompt_sequence);
        }
        yield* betweenPages;
        const last = heads.at(-1);
        if (last === undefined || heads.length < HEAD_SCAN_STREAMS) break;
        below = { kind: last.aggregate_kind, stream: last.stream_id };
      }
      const keptReceiptReferences = yield* sql<{ readonly prompt_sequence: number }>`
        SELECT json_extract(event.payload_json, '$.promptSequence') AS prompt_sequence
        FROM orchestration_command_receipts AS receipt
        JOIN orchestration_events AS event
          INDEXED BY idx_orch_events_command_id
          ON event.command_id = receipt.command_id
        WHERE receipt.first_event_sequence IS NOT NULL
          AND receipt.first_event_sequence <= ${throughSequence}
          AND event.sequence >= receipt.first_event_sequence
          AND event.sequence <= receipt.result_sequence
          AND event.sequence <= ${throughSequence}
          AND event.event_type IN ('subagent.updated', 'turn-item.updated')
          AND json_type(event.payload_json, '$.promptSequence') = 'integer'
      `.pipe(NodeSqliteClient.readOnly);
      for (const row of keptReceiptReferences) referenced.add(row.prompt_sequence);
      yield* betweenPages;
      let referencesThrough = head;
      let deleted = 0;
      let cursor = throughSequence + 1;
      while (cursor > 1) {
        const rows = yield* sql<{ readonly sequence: number; readonly prunable: number }>`
          SELECT
            event.sequence,
            CASE
              WHEN event.application_event_version = 1 THEN 0
              WHEN event.command_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM orchestration_command_receipts AS receipt
                WHERE receipt.command_id = event.command_id
                  AND receipt.first_event_sequence IS NOT NULL
                  AND event.sequence >= receipt.first_event_sequence
                  AND event.sequence <= receipt.result_sequence
              ) THEN 0
              WHEN event.event_type = 'thread.created' THEN 0
              WHEN event.event_type = 'run.updated'
                AND ${isRunning} THEN 0
              -- The newest row keeps each stream's high water, stream_version, and snapshot sequence.
              WHEN event.stream_version = (
                SELECT MAX(newer.stream_version) FROM orchestration_events AS newer
                WHERE newer.aggregate_kind = event.aggregate_kind
                  AND newer.stream_id = event.stream_id
              ) THEN 0
              ELSE 1
            END AS prunable
          FROM orchestration_events AS event
          WHERE event.sequence < ${cursor}
          -- Newest first: a row borrowing its prompt goes before the anchor it borrows from.
          ORDER BY event.sequence DESC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const candidates = rows.filter((row) => row.prunable === 1).map((row) => row.sequence);
        // Never hold a transaction or the reader lock across a yield or a rest.
        yield* Effect.yieldNow;
        if (candidates.length > 0) {
          deleted += yield* sql.withTransaction(
            Effect.gen(function* () {
              const appended = yield* sql<{
                readonly sequence: number;
                readonly prompt_sequence: number | null;
              }>`
                SELECT
                  sequence,
                  CASE
                    WHEN event_type IN ('subagent.updated', 'turn-item.updated')
                    THEN ${promptSequence}
                  END AS prompt_sequence
                FROM orchestration_events
                WHERE sequence > ${referencesThrough}
              `;
              for (const row of appended) {
                if (row.prompt_sequence !== null) referenced.add(row.prompt_sequence);
                referencesThrough = Math.max(referencesThrough, row.sequence);
              }
              return yield* deleteEvents(candidates, referenced);
            }),
          );
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? 1;
      }
      return deleted;
    });

    const readChanges = Effect.fnUntraced(function* () {
      const [row] = yield* sql<{ readonly count: number }>`SELECT changes() AS count`;
      return row?.count ?? 0;
    });

    const pruneEventsOffline = Effect.fnUntraced(function* (throughSequence: number, head: number) {
      if (throughSequence <= 0) return 0;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`CREATE TEMP TABLE IF NOT EXISTS _prune_stream_heads (sequence INTEGER PRIMARY KEY)`;
            yield* sql`DELETE FROM _prune_stream_heads`;
            yield* sql`
              INSERT OR IGNORE INTO _prune_stream_heads (sequence)
              SELECT MAX(sequence) FROM orchestration_events
              GROUP BY aggregate_kind, stream_id
            `;
            yield* sql`CREATE TEMP TABLE IF NOT EXISTS _prune_keep_sequences (sequence INTEGER PRIMARY KEY)`;
            yield* sql`DELETE FROM _prune_keep_sequences`;
            yield* sql`
              INSERT OR IGNORE INTO _prune_keep_sequences (sequence)
              SELECT sequence FROM _prune_stream_heads
            `;
            yield* sql`
              INSERT OR IGNORE INTO _prune_keep_sequences (sequence)
              SELECT event.sequence
              FROM orchestration_command_receipts AS receipt
              JOIN orchestration_events AS event
                INDEXED BY idx_orch_events_command_id
                ON event.command_id = receipt.command_id
              WHERE receipt.first_event_sequence IS NOT NULL
                AND receipt.first_event_sequence <= ${throughSequence}
                AND event.sequence >= receipt.first_event_sequence
                AND event.sequence <= receipt.result_sequence
                AND event.sequence <= ${throughSequence}
            `;
            yield* sql`
              INSERT OR IGNORE INTO _prune_keep_sequences (sequence)
              SELECT ${promptSequence}
              FROM _prune_keep_sequences AS kept
              JOIN orchestration_events AS event ON event.sequence = kept.sequence
              WHERE kept.sequence <= ${throughSequence}
                AND event.event_type IN ('subagent.updated', 'turn-item.updated')
                AND ${promptSequence} IS NOT NULL
            `;
            yield* sql`
              INSERT OR IGNORE INTO _prune_keep_sequences (sequence)
              SELECT ${promptSequence}
              FROM orchestration_events
              WHERE sequence > ${throughSequence}
                AND sequence <= ${head}
                AND event_type IN ('subagent.updated', 'turn-item.updated')
                AND ${promptSequence} IS NOT NULL
            `;
            yield* sql`
              DELETE FROM orchestration_events
              WHERE sequence <= ${throughSequence}
                AND application_event_version <> 1
                AND event_type <> 'thread.created'
                AND NOT (
                  event_type = 'run.updated'
                  AND ${isRunning}
                )
                AND NOT EXISTS (
                  SELECT 1 FROM _prune_keep_sequences AS keep
                  WHERE keep.sequence = orchestration_events.sequence
                )
            `;
            return yield* readChanges();
          }),
        )
        .pipe(
          Effect.ensuring(
            sql`DROP TABLE IF EXISTS _prune_keep_sequences`.pipe(
              Effect.andThen(sql`DROP TABLE IF EXISTS _prune_stream_heads`),
              Effect.ignore,
            ),
          ),
        );
    });

    // Imported legacy threads are served from v2 rows; their v1 events and receipts have no reader.
    const pruneImportedLegacyHistory = Effect.fnUntraced(function* (
      throughSequence: number,
      throughReceiptRowId: number,
      betweenPages: Effect.Effect<void>,
    ) {
      let deletedEventCount = 0;
      let deletedReceiptCount = 0;
      for (let cursor = 0; ;) {
        const rows = yield* sql<{ readonly sequence: number; readonly imported: number }>`
          SELECT
            event.sequence,
            event.aggregate_kind = 'thread' AND EXISTS (
              SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
              WHERE legacy_import.thread_id = event.stream_id
                AND legacy_import.transcript_imported_at IS NOT NULL
            ) AS imported
          FROM orchestration_events AS event
            INDEXED BY idx_orchestration_events_application_sequence
          WHERE event.application_event_version = 1
            AND event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.imported === 1).map((row) => row.sequence);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          deletedEventCount += yield* deleteEvents(obsolete, new Set());
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? cursor;
      }
      for (let cursor = 0; ;) {
        const rows = yield* sql<{
          readonly row_id: number;
          readonly command_id: string;
          readonly imported: number;
        }>`
          SELECT
            receipt.rowid AS row_id,
            receipt.command_id,
            EXISTS (
              SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
              WHERE legacy_import.thread_id = receipt.aggregate_id
                AND legacy_import.transcript_imported_at IS NOT NULL
            ) AS imported
          FROM orchestration_command_receipts AS receipt
            INDEXED BY idx_orch_command_receipts_legacy_thread
          WHERE receipt.command_type = 'legacy'
            AND receipt.aggregate_kind = 'thread'
            AND receipt.rowid > ${cursor}
            AND receipt.rowid <= ${throughReceiptRowId}
          ORDER BY receipt.rowid ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.imported === 1).map((row) => row.command_id);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id IN ${sql.in(obsolete)}`;
          deletedReceiptCount += obsolete.length;
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.row_id ?? cursor;
      }
      return { deletedEventCount, deletedReceiptCount };
    });

    const pruneCaptureHeaders = Effect.fnUntraced(function* (
      throughSequence: number,
      betweenPages: Effect.Effect<void>,
    ) {
      if (throughSequence <= 0) return 0;
      let deleted = 0;
      for (let cursor = 0; ;) {
        const rows = yield* sql<{ readonly sequence: number }>`
          SELECT sequence
          FROM shared_context_capture_headers
          WHERE sequence > ${cursor}
            AND sequence <= ${throughSequence}
          ORDER BY sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const sequences = rows.map((row) => row.sequence);
        yield* Effect.yieldNow;
        if (sequences.length > 0) {
          yield* sql`
            DELETE FROM shared_context_capture_headers
            WHERE sequence IN ${sql.in(sequences)}
          `;
          deleted += sequences.length;
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? throughSequence;
      }
      return deleted;
    });

    const pruneImportedLegacyHistoryOffline = Effect.fnUntraced(function* (
      throughSequence: number,
      throughReceiptRowId: number,
    ) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM orchestration_events
            WHERE application_event_version = 1
              AND sequence <= ${throughSequence}
              AND aggregate_kind = 'thread'
              AND EXISTS (
                SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
                WHERE legacy_import.thread_id = orchestration_events.stream_id
                  AND legacy_import.transcript_imported_at IS NOT NULL
              )
          `;
          const deletedEventCount = yield* readChanges();
          if (throughReceiptRowId <= 0) {
            return { deletedEventCount, deletedReceiptCount: 0, legacyReceiptsThrough: 0 };
          }
          yield* sql`
            DELETE FROM orchestration_command_receipts
            WHERE rowid <= ${throughReceiptRowId}
              AND command_type = 'legacy'
              AND aggregate_kind = 'thread'
              AND EXISTS (
                SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
                WHERE legacy_import.thread_id = orchestration_command_receipts.aggregate_id
                  AND legacy_import.transcript_imported_at IS NOT NULL
              )
          `;
          const deletedReceiptCount = yield* readChanges();
          const [remaining] = yield* sql<{ readonly row_id: number }>`
            SELECT COALESCE(MAX(receipt.rowid), 0) AS row_id
            FROM orchestration_command_receipts AS receipt
            WHERE receipt.rowid <= ${throughReceiptRowId}
              AND receipt.command_type = 'legacy'
              AND receipt.aggregate_kind = 'thread'
              AND NOT EXISTS (
                SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
                WHERE legacy_import.thread_id = receipt.aggregate_id
                  AND legacy_import.transcript_imported_at IS NOT NULL
              )
          `;
          return {
            deletedEventCount,
            deletedReceiptCount,
            legacyReceiptsThrough: remaining?.row_id ?? 0,
          };
        }),
      );
    });

    // A run fork shows its source's history without copying it, through any chain of forks, and a
    // pending merge-back still reads its source. Such a deleted thread keeps its content until
    // every live thread that shows it is deleted too.
    const purgeableThreads = (deletedThreadId: ThreadId | undefined) =>
      sql<{
        readonly thread_id: string;
      }>`
      WITH RECURSIVE ${shownThreads(sql)},
      candidate(thread_id) AS (${
        deletedThreadId === undefined
          ? sql`SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NOT NULL`
          : // Deleting a fork can release the deleted sources it was the last to show.
            sql`
              SELECT ${deletedThreadId}
              UNION
              SELECT CASE WHEN json_valid(fork.payload_json)
                THEN json_extract(fork.payload_json, '$.forkedFrom.threadId') END
              FROM candidate
              JOIN orchestration_v2_projection_threads AS fork
                ON fork.thread_id = candidate.thread_id
              WHERE (CASE WHEN json_valid(fork.payload_json)
                THEN json_extract(fork.payload_json, '$.forkedFrom.type') END) = 'run'
            `
      })
      SELECT thread.thread_id
      FROM candidate
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = candidate.thread_id
      WHERE thread.deleted_at IS NOT NULL
        -- A damaged thread row has no valid tombstone to leave, so its thread stays as it is.
        AND json_valid(thread.payload_json)
        AND thread.thread_id NOT IN (SELECT thread_id FROM shown WHERE thread_id IS NOT NULL)
        -- Earlier effects still read the thread; a later purge or sweep takes it.
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_effect_outbox AS effect
          WHERE effect.thread_id = thread.thread_id
            AND effect.status IN ('pending', 'running')
            -- Title generation has its own lane and needs nothing the purge removes.
            AND effect.effect_type NOT IN ('thread-content.purge', 'thread-title.generate')
        )
        -- A live parent settles its delegated task from this child's runs.
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents AS task
          JOIN orchestration_v2_projection_threads AS parent ON parent.thread_id = task.thread_id
          WHERE task.child_thread_id = thread.thread_id
            AND task.status IN ('idle', 'pending', 'running', 'waiting')
            AND parent.deleted_at IS NULL
        )
        -- The delete's own purge always runs; the sweep only takes threads with something left.
        AND ${
          deletedThreadId !== undefined
            ? sql`1 = 1`
            : sql.or([
                sql`thread.title <> ${DELETED_THREAD_TITLE}`,
                // A thread renamed to the placeholder still has its first title in thread.created.
                sql`EXISTS (
            SELECT 1 FROM orchestration_events
              INDEXED BY idx_orchestration_events_agent_stream_sequence
            WHERE application_event_version = 2
              AND aggregate_kind = 'thread'
              AND stream_id = thread.thread_id
              AND event_type IN ('thread.created', 'thread.deleted')
              AND CASE WHEN json_valid(payload_json)
                THEN json_extract(payload_json, '$.title') IS NOT ${DELETED_THREAD_TITLE} END
          )`,
                sql`(CASE WHEN json_valid(thread.payload_json)
                  THEN json_type(thread.payload_json, '$.guestShare') END) IS NOT NULL`,
                // An interrupted pass leaves events the purge does not keep.
                sql`EXISTS (
                  SELECT 1 FROM orchestration_events
                    INDEXED BY idx_orchestration_events_agent_stream_sequence
                  WHERE application_event_version = 2
                    AND aggregate_kind = 'thread'
                    AND stream_id = thread.thread_id
                    AND event_type NOT IN ('thread.created', 'thread.deleted')
                    AND NOT (
                      event_type = 'run.updated'
                      AND ${isRunning}
                    )
                )`,
                // The purge deletes settled requests and clears a failed one's error.
                sql`EXISTS (
                  SELECT 1 FROM orchestration_v2_effect_outbox AS effect
                  WHERE effect.thread_id = thread.thread_id
                    AND effect.effect_type <> 'thread-content.purge'
                    AND (
                      effect.status IN ('succeeded', 'cancelled')
                      OR (effect.status = 'failed' AND effect.last_error IS NOT NULL)
                    )
                )`,
                ...DELETED_THREAD_CONTENT_TABLES.map(
                  (table) =>
                    sql`EXISTS (SELECT 1 FROM ${sql(table)} WHERE thread_id = thread.thread_id)`,
                ),
              ])
        }
    `.pipe(NodeSqliteClient.readOnly);

    const purgeThreads = Effect.fnUntraced(function* (
      deletedThreadId: ThreadId | undefined,
      betweenPages: Effect.Effect<void>,
    ) {
      const threads = yield* purgeableThreads(deletedThreadId);
      const now = DateTime.formatIso(yield* DateTime.now);
      let purged = 0;
      // Each statement commits on its own, so a huge thread never holds the writer for long.
      const drain = Effect.fnUntraced(function* (
        deleteBatch: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
      ) {
        for (;;) {
          const rows = yield* deleteBatch;
          purged += rows.length;
          yield* Effect.yieldNow;
          yield* betweenPages;
          if (rows.length < PURGE_BATCH_SIZE) return;
        }
      });
      for (const { thread_id: threadId } of threads) {
        // A re-import restores a deleted thread in one transaction, and each statement here
        // commits on its own, so each checks again that the thread is still deleted.
        const stillDeleted = sql`EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId} AND deleted_at IS NOT NULL
        )`;
        const tombstone = sql`(
          SELECT json_remove(json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE}), '$.guestShare')
          FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
        )`;
        yield* sql`
          UPDATE orchestration_events
          SET payload_json = json_remove(
            json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE}),
            '$.guestShare'
          )
          WHERE application_event_version = 2
            AND aggregate_kind = 'thread'
            AND stream_id = ${threadId}
            AND event_type IN ('thread.created', 'thread.deleted')
            AND json_valid(payload_json)
            AND ${stillDeleted}
        `;
        // The head row only holds the stream's position, so any other head becomes the tombstone.
        // First, so the head never borrows a prompt from an anchor already deleted below.
        yield* sql`
          UPDATE orchestration_events
          SET event_type = 'thread.deleted', payload_json = ${tombstone}, metadata_json = '{}'
          WHERE sequence = (
              SELECT MAX(sequence) FROM orchestration_events
              WHERE application_event_version = 2
                AND aggregate_kind = 'thread'
                AND stream_id = ${threadId}
            )
            AND event_type NOT IN ('thread.created', 'thread.deleted')
            AND NOT (
              event_type = 'run.updated' AND ${isRunning}
            )
            AND ${stillDeleted}
        `;
        for (const table of DELETED_THREAD_CONTENT_TABLES) {
          yield* drain(sql`
            DELETE FROM ${sql(table)}
            WHERE rowid IN (
              SELECT rowid FROM ${sql(table)} WHERE thread_id = ${threadId} LIMIT ${PURGE_BATCH_SIZE}
            )
              AND ${stillDeleted}
            RETURNING 1 AS purged
          `);
        }
        // Keep only what the pruner keeps for any stream: replay still delivers the deletion.
        const referenced = new Set<number>();
        for (let cursor = Number.MAX_SAFE_INTEGER; ;) {
          const page = yield* sql.withTransaction(
            Effect.gen(function* () {
              const rows = yield* sql<{ readonly sequence: number }>`
                SELECT sequence FROM orchestration_events
                  INDEXED BY idx_orchestration_events_agent_stream_sequence
                WHERE application_event_version = 2
                  AND aggregate_kind = 'thread'
                  AND stream_id = ${threadId}
                  AND event_type NOT IN ('thread.created', 'thread.deleted')
                  AND NOT (
                    event_type = 'run.updated' AND ${isRunning}
                  )
                  AND sequence < ${cursor}
                  AND sequence < (
                    SELECT MAX(sequence) FROM orchestration_events
                    WHERE application_event_version = 2
                      AND aggregate_kind = 'thread'
                      AND stream_id = ${threadId}
                  )
                  AND ${stillDeleted}
                ORDER BY sequence DESC
                LIMIT ${PURGE_BATCH_SIZE}
              `;
              const sequences = rows.map((row) => row.sequence);
              return { sequences, deleted: yield* deleteEvents(sequences, referenced) };
            }),
          );
          purged += page.deleted;
          yield* Effect.yieldNow;
          yield* betweenPages;
          if (page.sequences.length < PURGE_BATCH_SIZE) break;
          cursor = page.sequences.at(-1) ?? 0;
        }
        // Settled requests can hold answers, feedback, and titles. A failed one stays as the
        // marker that keeps a deleted thread's worktree, so only its text goes.
        yield* sql`
          DELETE FROM orchestration_v2_effect_outbox
          WHERE thread_id = ${threadId} AND status IN ('succeeded', 'cancelled')
            AND ${stillDeleted}
        `;
        yield* sql`
          UPDATE orchestration_v2_effect_outbox
          SET payload_json = CASE
            WHEN NOT json_valid(payload_json) THEN payload_json
            WHEN json_type(payload_json, '$.title') = 'text'
              THEN json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE})
            ELSE json_remove(payload_json, '$.feedback', '$.answers')
          END,
            last_error = NULL
          WHERE thread_id = ${threadId} AND status = 'failed' AND ${stillDeleted}
        `;
        yield* sql`
          DELETE FROM orchestration_v2_projection_metadata
          WHERE projection_name = ${expiredOutputMark(threadId)} AND ${stillDeleted}
        `;
        // Its v1 events then go with the imported-history prune, and no import refills it.
        yield* sql`
          UPDATE orchestration_v2_legacy_imports
          SET transcript_imported_at = ${now}
          WHERE thread_id = ${threadId} AND transcript_imported_at IS NULL AND ${stillDeleted}
        `;
        // Last, because the new title is what marks the purge as done.
        yield* sql`
          UPDATE projection_threads SET title = ${DELETED_THREAD_TITLE}
          WHERE thread_id = ${threadId} AND ${stillDeleted}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET title = ${DELETED_THREAD_TITLE}, payload_json = ${tombstone}
          WHERE thread_id = ${threadId} AND deleted_at IS NOT NULL
        `;
      }
      return purged;
    });

    const purgeThreadsOffline = Effect.fnUntraced(function* () {
      const threads = yield* purgeableThreads(undefined);
      if (threads.length === 0) return 0;
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          let purged = 0;
          for (const { thread_id: threadId } of threads) {
            const tombstone = sql`(
              SELECT json_remove(json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE}), '$.guestShare')
              FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
            )`;
            yield* sql`
              UPDATE orchestration_events
              SET payload_json = json_remove(
                json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE}),
                '$.guestShare'
              )
              WHERE application_event_version = 2
                AND aggregate_kind = 'thread'
                AND stream_id = ${threadId}
                AND event_type IN ('thread.created', 'thread.deleted')
                AND json_valid(payload_json)
            `;
            yield* sql`
              UPDATE orchestration_events
              SET event_type = 'thread.deleted', payload_json = ${tombstone}, metadata_json = '{}'
              WHERE sequence = (
                  SELECT MAX(sequence) FROM orchestration_events
                  WHERE application_event_version = 2
                    AND aggregate_kind = 'thread'
                    AND stream_id = ${threadId}
                )
                AND event_type NOT IN ('thread.created', 'thread.deleted')
                AND NOT (
                  event_type = 'run.updated' AND ${isRunning}
                )
            `;
            for (const table of DELETED_THREAD_CONTENT_TABLES) {
              yield* sql`DELETE FROM ${sql(table)} WHERE thread_id = ${threadId}`;
              purged += yield* readChanges();
            }
            yield* sql`
              DELETE FROM orchestration_events
              WHERE application_event_version = 2
                AND aggregate_kind = 'thread'
                AND stream_id = ${threadId}
                AND event_type NOT IN ('thread.created', 'thread.deleted')
                AND NOT (
                  event_type = 'run.updated' AND ${isRunning}
                )
                AND sequence < (
                  SELECT MAX(sequence) FROM orchestration_events
                  WHERE application_event_version = 2
                    AND aggregate_kind = 'thread'
                    AND stream_id = ${threadId}
                )
            `;
            purged += yield* readChanges();
            yield* sql`
              DELETE FROM orchestration_v2_effect_outbox
              WHERE thread_id = ${threadId} AND status IN ('succeeded', 'cancelled')
            `;
            yield* sql`
              UPDATE orchestration_v2_effect_outbox
              SET payload_json = CASE
                WHEN NOT json_valid(payload_json) THEN payload_json
                WHEN json_type(payload_json, '$.title') = 'text'
                  THEN json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE})
                ELSE json_remove(payload_json, '$.feedback', '$.answers')
              END,
                last_error = NULL
              WHERE thread_id = ${threadId} AND status = 'failed'
            `;
            yield* sql`
              DELETE FROM orchestration_v2_projection_metadata
              WHERE projection_name = ${expiredOutputMark(threadId)}
            `;
            yield* sql`
              UPDATE orchestration_v2_legacy_imports
              SET transcript_imported_at = ${now}
              WHERE thread_id = ${threadId} AND transcript_imported_at IS NULL
            `;
            yield* sql`
              UPDATE projection_threads SET title = ${DELETED_THREAD_TITLE}
              WHERE thread_id = ${threadId}
            `;
            yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET title = ${DELETED_THREAD_TITLE}, payload_json = ${tombstone}
              WHERE thread_id = ${threadId} AND deleted_at IS NOT NULL
            `;
          }
          return purged;
        }),
      );
    });

    const purgeDeletedThread: ProjectionMaintenanceV2Shape["purgeDeletedThread"] = (threadId) =>
      purgeThreads(threadId, Effect.void).pipe(
        Effect.withSpan("ProjectionMaintenance.purgeDeletedThread"),
        Effect.mapError(
          (cause) => new ProjectionMaintenanceError({ operation: "purge deleted thread", cause }),
        ),
      );

    // A pass prunes expired v2 receipts before events so no retained receipt loses its events,
    // then prunes covered events, purges deleted threads, sweeps legacy rows, and trims capture headers.
    const pruneEventStore = Effect.fn("ProjectionMaintenance.pruneEventStore")(
      function* (
        betweenPages: Effect.Effect<void> = Effect.void,
        options?: { readonly offline?: boolean },
      ) {
        const offline = options?.offline === true;
        const now = yield* DateTime.now;
        const metadata = yield* sql<PruneMetadataRow>`
          SELECT projection_name, last_sequence, updated_at
          FROM orchestration_v2_projection_metadata
          WHERE projection_name IN (
            ${EVENT_LOG_PRUNE_MARK}, ${EVENT_LOG_PRUNED_THROUGH}
          )
        `.pipe(NodeSqliteClient.readOnly);
        const read = (name: string) => metadata.find((row) => row.projection_name === name);
        const mark = read(EVENT_LOG_PRUNE_MARK);
        const prunedThrough = read(EVENT_LOG_PRUNED_THROUGH)?.last_sequence ?? 0;
        const bounds = yield* sql<{
          readonly sequence: number;
          readonly projected_sequence: number;
          readonly receipt_row_id: number;
          readonly capture_cursor: number;
        }>`
          SELECT
            COALESCE((SELECT MAX(sequence) FROM orchestration_events), 0) AS sequence,
            COALESCE(
              (SELECT MAX(last_sequence) FROM orchestration_v2_projection_threads), 0
            ) AS projected_sequence,
            COALESCE((SELECT MAX(rowid) FROM orchestration_command_receipts), 0) AS receipt_row_id,
            COALESCE(
              (SELECT sequence FROM shared_context_capture_cursor WHERE singleton = 1), 0
            ) AS capture_cursor
        `.pipe(NodeSqliteClient.readOnly);
        const head = bounds[0]?.sequence ?? 0;
        const projected = bounds[0]?.projected_sequence ?? 0;
        const receiptRowId = bounds[0]?.receipt_row_id ?? 0;
        const captureCursor = bounds[0]?.capture_cursor ?? 0;
        const parsedMark =
          mark === undefined
            ? null
            : {
                sequence: mark.last_sequence,
                updatedAt: DateTime.makeUnsafe(Date.parse(mark.updated_at)),
              };
        const plan = planPrunePass(
          {
            head,
            projections: projected,
            captureCursor,
            prunedThrough,
            mark: parsedMark,
          },
          now,
        );

        let deletedEventCount = 0;
        let deletedReceiptCount = 0;
        let boundedBy: PruneBound | null = null;

        deletedReceiptCount += yield* pruneCommandReceipts(
          plan.receipts,
          receiptRowId,
          betweenPages,
        );

        if (plan.events !== null) {
          boundedBy = plan.events.boundedBy;
          const throughSequence = plan.events.throughSequence;
          if (throughSequence > prunedThrough) {
            yield* writeMetadata(EVENT_LOG_PRUNED_THROUGH, throughSequence, now);
          }
          deletedEventCount += offline
            ? yield* repairIndexesOnce(pruneEventsOffline(throughSequence, head))
            : yield* pruneEvents(throughSequence, head, betweenPages);
        }
        if (plan.nextMark !== null) {
          yield* writeMetadata(EVENT_LOG_PRUNE_MARK, plan.nextMark, now);
        }

        // Catches threads deleted before purging existed, and any purge a crash interrupted.
        // It runs first so the legacy prune below takes the v1 events of threads it marks.
        const purgedRowCount = offline
          ? yield* repairIndexesOnce(purgeThreadsOffline())
          : yield* purgeThreads(undefined, betweenPages);

        const legacy = offline
          ? yield* repairIndexesOnce(
              pruneImportedLegacyHistoryOffline(plan.legacyThroughSequence, receiptRowId),
            )
          : yield* pruneImportedLegacyHistory(
              plan.legacyThroughSequence,
              receiptRowId,
              betweenPages,
            );
        deletedEventCount += legacy.deletedEventCount;
        deletedReceiptCount += legacy.deletedReceiptCount;

        const deletedCaptureHeaderCount = yield* pruneCaptureHeaders(
          plan.captureHeadersThroughSequence,
          betweenPages,
        );

        const freelistRows = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        const pageSizeRows = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`;
        const reclaimableBytes =
          (freelistRows[0]?.freelist_count ?? 0) * (pageSizeRows[0]?.page_size ?? 0);

        return {
          deletedEventCount,
          deletedReceiptCount,
          deletedCaptureHeaderCount,
          purgedRowCount,
          reclaimableBytes,
          boundedBy,
        };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "prune event store", cause }),
      ),
    );

    const steps = makeStepRetention(sql);
    const pruneSteps = Effect.fn("ProjectionMaintenance.pruneSteps")(
      function* ({
        betweenPages = Effect.void,
      }: {
        readonly betweenPages?: Effect.Effect<void>;
      } = {}) {
        const now = yield* DateTime.now;
        return {
          deletedStepCount: yield* steps.deleteIdleSteps(now, betweenPages),
          expiredOutputCount: yield* steps.expireCompactedOutput(now, betweenPages),
          deletedNodeCount: yield* steps.deleteStepNodes(betweenPages),
        };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "prune steps", cause }),
      ),
    );

    return ProjectionMaintenanceV2.of({
      verify: verify.pipe(
        Effect.mapError((cause) => new ProjectionMaintenanceError({ operation: "verify", cause })),
      ),
      pruneEventStore,
      purgeDeletedThread,
      pruneSteps,
    });
  }),
);
