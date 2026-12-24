import {
  type EnvironmentId,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import {
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2TurnItemJson,
} from "@cocode/contracts/orchestrationV2";
import {
  THREAD_ATTACHMENTS_PAGE_SIZE,
  type ThreadAttachment,
  type ThreadAttachmentEntry,
  type ThreadAttachmentKind,
  type ThreadAttachmentsListInput,
  type ThreadAttachmentsListResult,
  ThreadAttachmentsReadError,
} from "@cocode/contracts/threadAttachments";
import {
  classifyMarkdownImageSource,
  viewedImageMarkdownSource,
} from "@cocode/shared/markdownLinks";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import {
  attachmentKindFromToolName,
  attachmentsOf,
  shownImagesOf,
} from "@cocode/shared/threadAttachments";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import {
  ITEM_ATTACHMENT_TIME,
  ITEM_IMAGE_PATH,
  ITEM_TOOL_NAME,
  LOCAL_LAUNCHING_THREAD,
} from "./attachmentCount.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { REMOTE_DELEGATED_TASK_CONDITION } from "./remoteDelegatedTask.ts";

export class ThreadAttachments extends Context.Service<
  ThreadAttachments,
  {
    readonly listThreadAttachments: (
      input: ThreadAttachmentsListInput,
    ) => Effect.Effect<ThreadAttachmentsListResult, ThreadAttachmentsReadError>;
  }
>()("cocode/orchestration-v2/ThreadAttachments") {}

interface ThreadRow {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly parentThreadId: ThreadId | null;
  readonly rootThreadId: ThreadId;
  readonly forkSourceId: ThreadId | null;
  readonly isImported: 0 | 1;
  readonly deletedAt: string | null;
  readonly workspaceRoot: string | null;
}

interface ItemRow {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly runId: RunId | null;
  readonly type: string;
  readonly time: string;
  readonly count: number;
  readonly toolName: string | null;
  readonly imagePath: unknown;
}

interface ShownThread {
  readonly thread: ThreadRow;
  readonly runIds: "all" | ReadonlySet<RunId>;
}

interface AttachmentHolder {
  readonly record: ThreadAttachmentEntry["record"];
  readonly recordId: string;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly time: string;
}

interface ListedAttachment extends AttachmentHolder {
  readonly position: number;
  readonly kind: ThreadAttachmentKind;
  readonly reverted: boolean;
  readonly attachment: ThreadAttachment | null;
}

const Cursor = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(
      Schema.Struct({ time: Schema.String, recordId: Schema.String, key: Schema.String }),
    ),
  ),
);
const decodeCursor = Schema.decodeUnknownEffect(Cursor);
const encodeCursor = Schema.encodeEffect(Cursor);
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeItem = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));

const ascending = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const newestFirst = (left: ListedAttachment, right: ListedAttachment) =>
  ascending(right.time, left.time) ||
  ascending(left.recordId, right.recordId) ||
  left.position - right.position;

const byKey = (attachments: ReadonlyArray<ThreadAttachment>) =>
  attachments.toSorted((left, right) => ascending(left.key, right.key));

const isAfter = (cursor: typeof Cursor.Type) => (entry: ListedAttachment) =>
  (ascending(cursor.time, entry.time) ||
    ascending(entry.recordId, cursor.recordId) ||
    ascending(entry.attachment?.key ?? "", cursor.key)) > 0;

const oldestHolder = (left: ListedAttachment, right: ListedAttachment): ListedAttachment => ({
  ...((ascending(left.time, right.time) || ascending(left.recordId, right.recordId)) <= 0
    ? left
    : right),
  reverted: left.reverted && right.reverted,
});

function oncePerKey(listed: ReadonlyArray<ListedAttachment>): ReadonlyArray<ListedAttachment> {
  const holders = new Map<string, ListedAttachment>();
  for (const entry of listed) {
    const key = entry.attachment?.key ?? `${entry.recordId}:${entry.position}`;
    const other = holders.get(key);
    holders.set(key, other === undefined ? entry : oldestHolder(other, entry));
  }
  return [...holders.values()];
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;

  const isOneOf = (ids: ReadonlyArray<string>) =>
    sql`IN (SELECT value FROM json_each(${encodeIds(ids)}))`;

  const readThreads = (condition: Statement.Fragment) => sql<ThreadRow>`
    SELECT thread.thread_id AS "threadId", thread.title, thread.deleted_at AS "deletedAt",
      COALESCE(
        json_extract(thread.payload_json, '$.lineage.parentThreadId'),
        ${sql.literal(LOCAL_LAUNCHING_THREAD)}
      ) AS "parentThreadId",
      json_extract(thread.payload_json, '$.lineage.rootThreadId') AS "rootThreadId",
      CASE WHEN json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
          AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
        THEN json_extract(thread.payload_json, '$.forkedFrom.threadId')
      END AS "forkSourceId",
      json_extract(thread.payload_json, '$.historyOrigin') IS 'v1_import' AS "isImported",
      COALESCE(
        json_extract(thread.payload_json, '$.worktreePath'), project.workspace_root
      ) AS "workspaceRoot"
    FROM orchestration_v2_projection_threads AS thread
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
    WHERE ${condition}
    ORDER BY thread.created_at, thread.thread_id
  `;

  const readTreeWithDeleted = Effect.fn("ThreadAttachments.readTreeWithDeleted")(function* (
    asked: ThreadRow,
  ) {
    const tree = new Map([[asked.threadId, asked]]);
    let entered: ReadonlyArray<ThreadRow> = [asked];
    while (entered.length > 0) {
      const family = yield* readThreads(sql`
        CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.lineage.rootThreadId') END
        ${isOneOf(entered.map((thread) => thread.rootThreadId))}
      `);
      const childrenOf = Map.groupBy(family, (thread) => thread.parentThreadId);
      const found = [...entered];
      for (const { threadId } of found) {
        for (const child of childrenOf.get(threadId) ?? []) {
          if (tree.has(child.threadId)) continue;
          tree.set(child.threadId, child);
          found.push(child);
        }
      }
      const launched = yield* readThreads(sql`
        ${sql.literal(LOCAL_LAUNCHING_THREAD)} IS NOT NULL
        AND ${sql.literal(LOCAL_LAUNCHING_THREAD)} ${isOneOf(found.map((thread) => thread.threadId))}
      `);
      entered = launched.filter((thread) => !tree.has(thread.threadId));
      for (const thread of entered) tree.set(thread.threadId, thread);
    }
    return [...tree.values()];
  });

  const readShownThreads = Effect.fn("ThreadAttachments.readShownThreads")(function* (
    live: ReadonlyArray<ThreadRow>,
  ) {
    const shown = new Map<ThreadId, ShownThread>(
      live.map((thread) => [thread.threadId, { thread, runIds: "all" }]),
    );
    for (const { thread: fork } of shown.values()) {
      if (fork.forkSourceId === null) continue;
      const known = shown.get(fork.forkSourceId);
      if (known?.runIds === "all") continue;
      const source =
        known?.thread ?? (yield* readThreads(sql`thread.thread_id = ${fork.forkSourceId}`))[0];
      if (source === undefined) continue;
      const runIds = yield* projectionStore.getForkSourceRunIds(fork.threadId);
      shown.set(source.threadId, {
        thread: source,
        runIds: new Set([...(known?.runIds ?? []), ...runIds]),
      });
    }
    return shown;
  });

  const readItems = Effect.fn("ThreadAttachments.readItems")(function* (
    itemIds: ReadonlyArray<TurnItemId>,
  ) {
    if (itemIds.length === 0) return new Map<string, ReadonlyArray<ThreadAttachment>>();
    const rows = yield* sql<{ readonly payload: string }>`
      SELECT payload_json AS payload FROM orchestration_v2_projection_turn_items
      WHERE turn_item_id ${isOneOf(itemIds)}
    `;
    const items = yield* Effect.forEach(rows, ({ payload }) => decodeItem(payload));
    return new Map(items.map((item) => [String(item.id), byKey(attachmentsOf(item))]));
  });

  const readListed = Effect.fn("ThreadAttachments.readListed")(function* (
    shown: ReadonlyMap<ThreadId, ShownThread>,
    cursor: typeof Cursor.Type | null,
  ) {
    const isShownThread = isOneOf([...shown.keys()]);
    const itemRows = yield* sql<ItemRow>`
      SELECT thread_id AS "threadId", turn_item_id AS "itemId", run_id AS "runId", type,
        ${sql.literal(ITEM_ATTACHMENT_TIME)} AS time, attachment_count AS count,
        ${sql.literal(ITEM_TOOL_NAME)} AS "toolName", ${sql.literal(ITEM_IMAGE_PATH)} AS "imagePath"
      FROM orchestration_v2_projection_turn_items
        INDEXED BY orchestration_v2_projection_turn_items_attachment_idx
      WHERE attachment_count > 0 AND thread_id ${isShownThread}
    `;
    const messageRows = yield* sql<{ readonly payload: string }>`
      SELECT payload_json AS payload
      FROM orchestration_v2_projection_messages
        INDEXED BY orchestration_v2_projection_messages_attachment_idx
      WHERE attachment_count > 0 AND thread_id ${isShownThread}
    `;
    const endedRuns = yield* sql<{
      readonly runId: RunId;
      readonly status: string;
      readonly neverStarted: 0 | 1;
    }>`
      SELECT run_id AS "runId", status,
        json_extract(payload_json, '$.startedAt') IS NULL AS "neverStarted"
      FROM orchestration_v2_projection_runs
      WHERE thread_id ${isShownThread} AND status IN ('queued', 'cancelled', 'rolled_back')
    `;
    const revertedRunIds = new Set(
      endedRuns.flatMap((run) => (run.status === "rolled_back" ? [run.runId] : [])),
    );
    const undeliveredRunIds = new Set(
      endedRuns.flatMap((run) => (run.neverStarted === 1 ? [run.runId] : [])),
    );

    const isShown = ({ threadId, runId }: Pick<AttachmentHolder, "threadId" | "runId">) => {
      const owner = shown.get(threadId);
      if (owner === undefined) return false;
      if (owner.runIds === "all") return true;
      return runId === null
        ? owner.thread.isImported === 1
        : owner.runIds.has(runId) && !undeliveredRunIds.has(runId);
    };
    const isReverted = ({ threadId, runId }: Pick<AttachmentHolder, "threadId" | "runId">) =>
      runId !== null && revertedRunIds.has(runId) && shown.get(threadId)?.runIds === "all";
    const hostPath = (threadId: ThreadId, path: string) => {
      const source = classifyMarkdownImageSource(
        viewedImageMarkdownSource(path),
        shown.get(threadId)?.thread.workspaceRoot,
      );
      return source._tag === "WorkspaceFile" ? source.path : path;
    };

    const items = itemRows.filter(isShown);
    const toolImagePaths = new Set(
      items.flatMap(({ threadId, imagePath }) =>
        typeof imagePath === "string" ? [hostPath(threadId, imagePath)] : [],
      ),
    );
    const kindOf = (row: ItemRow) =>
      row.type === "dynamic_tool" && row.itemId !== cursor?.recordId
        ? attachmentKindFromToolName(row.toolName)
        : null;
    const readItemIds = items.flatMap((row) => (kindOf(row) === null ? [row.itemId] : []));
    const attachmentsOfItem = yield* readItems(readItemIds);
    const messages = (yield* Effect.forEach(messageRows, ({ payload }) =>
      decodeMessage(payload),
    )).filter(isShown);

    const listOf = (
      holder: AttachmentHolder,
      attachments: ReadonlyArray<ThreadAttachment>,
    ): ReadonlyArray<ListedAttachment> =>
      attachments.map((attachment, position) => ({
        ...holder,
        position,
        kind: attachment.kind,
        reverted: isReverted(holder),
        attachment,
      }));
    return [
      ...messages.flatMap((message) =>
        listOf(
          {
            record: { _tag: "message", messageId: message.id },
            recordId: message.id,
            threadId: message.threadId,
            runId: message.runId,
            time: DateTime.formatIso(message.createdAt),
          },
          byKey([
            ...attachmentsOf(message),
            ...shownImagesOf(message).filter(
              ({ userFilePath }) =>
                userFilePath === undefined ||
                !toolImagePaths.has(hostPath(message.threadId, userFilePath)),
            ),
          ]),
        ),
      ),
      ...items.flatMap((row): ReadonlyArray<ListedAttachment> => {
        const holder: AttachmentHolder = {
          record: { _tag: "turn-item", itemId: row.itemId },
          recordId: row.itemId,
          threadId: row.threadId,
          runId: row.runId,
          time: row.time,
        };
        const kind = kindOf(row);
        return kind === null
          ? listOf(holder, attachmentsOfItem.get(row.itemId) ?? [])
          : Array.from({ length: row.count }, (_, position) => ({
              ...holder,
              position,
              kind,
              reverted: isReverted(holder),
              attachment: null,
            }));
      }),
    ];
  });

  const readRemoteTasks = (threadIds: ReadonlyArray<ThreadId>) => sql<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly threadId: ThreadId;
  }>`
    SELECT json_extract(payload_json, '$.remoteChild.environmentId') AS "environmentId",
      json_extract(payload_json, '$.remoteChild.label') AS "environmentLabel",
      json_extract(payload_json, '$.remoteChild.threadId') AS "threadId"
    FROM orchestration_v2_projection_subagents
      INDEXED BY orchestration_v2_projection_subagents_remote_idx
    WHERE ${sql.literal(REMOTE_DELEGATED_TASK_CONDITION)} AND thread_id ${isOneOf(threadIds)}
    GROUP BY 1, 3
    ORDER BY MIN(started_at), 1, 3
  `;

  const listThreadAttachments: ThreadAttachments["Service"]["listThreadAttachments"] = Effect.fn(
    "ThreadAttachments.listThreadAttachments",
  )(
    function* (input: ThreadAttachmentsListInput) {
      const cursor = input.cursor === undefined ? null : yield* decodeCursor(input.cursor);
      const [asked] = yield* readThreads(sql`thread.thread_id = ${input.threadId}`);
      if (asked === undefined || asked.deletedAt !== null) {
        return yield* new ProjectionStore.ProjectionStoreThreadNotFoundError({
          threadId: input.threadId,
        });
      }
      const live =
        input.scope === "thread"
          ? [asked]
          : (yield* readTreeWithDeleted(asked)).filter((thread) => thread.deletedAt === null);
      const shown = yield* readShownThreads(live);
      const matching = oncePerKey(yield* readListed(shown, cursor)).filter(
        (entry) =>
          (input.kind === undefined || entry.kind === input.kind) &&
          (input.makerThreadId === undefined || entry.threadId === input.makerThreadId),
      );
      const left = matching
        .filter(cursor === null ? () => true : isAfter(cursor))
        .sort(newestFirst);
      const page = left.slice(0, input.limit ?? THREAD_ATTACHMENTS_PAGE_SIZE);

      const attachmentsOfItem = yield* readItems(
        page.flatMap(({ attachment, record }) =>
          attachment === null && record._tag === "turn-item" ? [record.itemId] : [],
        ),
      );
      const entries = page.flatMap((entry): ReadonlyArray<ThreadAttachmentEntry> => {
        const attachment =
          entry.attachment ?? attachmentsOfItem.get(entry.recordId)?.[entry.position];
        if (attachment === undefined) return [];
        const { threadId, runId, record, time, reverted } = entry;
        return [
          {
            ...attachment,
            threadId,
            runId,
            record,
            createdAt: DateTime.makeUnsafe(time),
            reverted,
          },
        ];
      });
      const last = page.at(-1);
      const lastKey = entries.at(-1)?.key;
      return {
        entries,
        nextCursor:
          last === undefined || lastKey === undefined || left.length === page.length
            ? null
            : yield* encodeCursor({ time: last.time, recordId: last.recordId, key: lastKey }),
        total: matching.length,
        threads: [...shown.values()].map(({ thread }) => ({
          threadId: thread.threadId,
          title: thread.title,
          parentThreadId: thread.parentThreadId,
        })),
        remoteTasks:
          input.scope === "thread"
            ? []
            : yield* readRemoteTasks(live.map((thread) => thread.threadId)),
      };
    },
    (effect, input) =>
      effect.pipe(
        sql.withTransaction,
        NodeSqliteClient.readOnly,
        Effect.mapError(
          (cause) => new ThreadAttachmentsReadError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return ThreadAttachments.of({ listThreadAttachments });
});

export const layer = Layer.effect(ThreadAttachments, make);
