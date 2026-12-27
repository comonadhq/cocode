import {
  type EnvironmentId,
  type MessageId,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type { ThreadAttachmentKey } from "@cocode/contracts/chatAttachment";
import {
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2TurnItemJson,
} from "@cocode/contracts/orchestrationV2";
import {
  THREAD_ATTACHMENTS_PAGE_SIZE,
  type ThreadAttachment,
  type ThreadAttachmentEntry,
  type ThreadAttachmentKind,
  type ThreadAttachmentMaker,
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
import { savedScreenshotName, screenshotFileOf } from "@cocode/shared/toolOutput";
import { resolveCoCodeMcpToolId } from "@cocode/shared/cocodeMcpToolPresentation";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import * as ServerConfig from "../config.ts";
import {
  ITEM_ATTACHMENT_TIME,
  ITEM_IMAGE_PATH,
  ITEM_TOOL_NAME,
  LOCAL_LAUNCHING_THREAD,
  sharedStart,
} from "./attachmentCount.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { REMOTE_DELEGATED_TASK_CONDITION } from "./remoteDelegatedTask.ts";
import { shownThreads } from "./StepRetention.ts";

interface FindInput {
  readonly threadId: ThreadId;
  readonly scope: ThreadAttachmentsListInput["scope"];
  readonly key: ThreadAttachmentKey;
}

type BatchInput = Omit<FindInput, "key"> & { readonly keys: readonly ThreadAttachmentKey[] };
interface FoundAttachment {
  readonly entry: ThreadAttachmentEntry;
  readonly workspaceRoot: string | null;
}

export class ThreadAttachments extends Context.Service<
  ThreadAttachments,
  {
    readonly findThreadAttachments: (
      input: BatchInput,
    ) => Effect.Effect<
      ReadonlyMap<ThreadAttachmentKey, FoundAttachment>,
      ThreadAttachmentsReadError
    >;
    readonly findThreadAttachment: (
      input: FindInput,
    ) => Effect.Effect<FoundAttachment | null, ThreadAttachmentsReadError>;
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
  readonly maker: ThreadAttachmentMaker;
  readonly position: number;
  readonly kind: ThreadAttachmentKind | null;
  readonly reverted: boolean;
  readonly attachment: ThreadAttachment | null;
}

const Cursor = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(
      Schema.Struct({
        threadId: ThreadId,
        time: Schema.String,
        recordId: Schema.String,
        key: Schema.String,
      }),
    ),
  ),
);
const decodeCursor = Schema.decodeUnknownEffect(Cursor);
const encodeCursor = Schema.encodeEffect(Cursor);
export const cursorAfter = (threadId: ThreadId, entry: ThreadAttachmentEntry) =>
  encodeCursor({
    threadId,
    time: DateTime.formatIso(entry.createdAt),
    recordId: entry.record._tag === "message" ? entry.record.messageId : entry.record.itemId,
    key: entry.key,
  });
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

const isLaunched = ({ threadId, rootThreadId, parentThreadId }: ThreadRow) =>
  parentThreadId !== null && rootThreadId === threadId;

function threadsToName(
  asked: ThreadRow,
  shown: ReadonlyMap<ThreadId, ShownThread>,
  listed: ReadonlyArray<ListedAttachment>,
) {
  const holders = new Set(listed.map(({ threadId }) => threadId));
  const named = new Set([asked]);
  for (const { thread } of shown.values()) {
    let next = holders.has(thread.threadId) || isLaunched(thread) ? thread : undefined;
    while (next !== undefined && !named.has(next)) {
      named.add(next);
      next = next.parentThreadId === null ? undefined : shown.get(next.parentThreadId)?.thread;
    }
  }
  return [...named].map(({ threadId, title, parentThreadId, deletedAt }) => ({
    threadId,
    title,
    parentThreadId,
    ...(deletedAt === null ? {} : { deleted: true as const }),
  }));
}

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
  const path = yield* Path.Path;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const { browserArtifactsDir } = yield* ServerConfig.ServerConfig;

  const hostPathOf = (reported: string, workspaceRoot: string | null | undefined) => {
    const source = classifyMarkdownImageSource(viewedImageMarkdownSource(reported), workspaceRoot);
    return path.normalize(source._tag === "WorkspaceFile" ? source.path : reported);
  };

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
    requiredSubstrings?: ReadonlyArray<string>,
  ) {
    if (itemIds.length === 0) return new Map<string, ReadonlyArray<ThreadAttachment>>();
    const rows = yield* sql<{ readonly payload: string }>`
      SELECT payload_json AS payload FROM orchestration_v2_projection_turn_items
      WHERE turn_item_id ${isOneOf(itemIds)}
      ${
        requiredSubstrings?.length
          ? sql`AND EXISTS (
        SELECT 1 FROM json_each(${encodeIds(requiredSubstrings)}) AS wanted
        WHERE instr(payload_json, wanted.value) > 0
      )`
          : sql``
      }
    `;
    const items = yield* Effect.forEach(rows, ({ payload }) => decodeItem(payload));
    return new Map(items.map((item) => [String(item.id), byKey(attachmentsOf(item))]));
  });

  const readItemRows = (condition: Statement.Fragment) => sql<ItemRow>`
    SELECT thread_id AS "threadId", turn_item_id AS "itemId", run_id AS "runId", type,
      ${sql.literal(ITEM_ATTACHMENT_TIME)} AS time, attachment_count AS count,
      ${sql.literal(ITEM_TOOL_NAME)} AS "toolName", ${sql.literal(ITEM_IMAGE_PATH)} AS "imagePath"
    FROM orchestration_v2_projection_turn_items
      INDEXED BY orchestration_v2_projection_turn_items_attachment_idx
    WHERE attachment_count > 0 AND ${condition}
  `;

  const readListed = Effect.fn("ThreadAttachments.readListed")(function* (
    shown: ReadonlyMap<ThreadId, ShownThread>,
    input: Pick<ThreadAttachmentsListInput, "kind">,
    cursor: typeof Cursor.Type | null,
  ) {
    const isShownThread = isOneOf([...shown.keys()]);
    const itemRows = yield* readItemRows(sql`thread_id ${isShownThread}`);
    const messageRows = yield* sql<{ readonly payload: string }>`
      SELECT payload_json AS payload
      FROM orchestration_v2_projection_messages
        INDEXED BY orchestration_v2_projection_messages_attachment_idx
      WHERE attachment_count > 0 AND thread_id ${isShownThread}
    `;
    const revertedRuns = yield* sql<{ readonly runId: RunId }>`
      SELECT run_id AS "runId" FROM orchestration_v2_projection_runs
      WHERE thread_id ${isShownThread} AND status = 'rolled_back'
    `;
    const revertedRunIds = new Set(revertedRuns.map(({ runId }) => runId));
    const forkSourceIds = [...shown.values()].flatMap(({ thread, runIds }) =>
      runIds === "all" ? [] : [thread.threadId],
    );
    const undeliveredMessages = yield* sql<{ readonly messageId: MessageId }>`
      SELECT json_extract(item.payload_json, '$.messageId') AS "messageId"
      FROM orchestration_v2_projection_runs AS run
      CROSS JOIN orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_queued_input_idx
        ON item.run_id = run.run_id AND item.type = 'user_message'
          AND CASE WHEN json_valid(item.payload_json)
            THEN json_extract(item.payload_json, '$.inputIntent') END = 'queued_turn'
      WHERE run.thread_id ${isOneOf(forkSourceIds)}
        AND run.status IN ('queued', 'cancelled', 'rolled_back')
        AND json_extract(run.payload_json, '$.startedAt') IS NULL
    `;
    const undeliveredIds = new Set(undeliveredMessages.map(({ messageId }) => messageId));

    const isShown = ({ threadId, runId }: Pick<AttachmentHolder, "threadId" | "runId">) => {
      const owner = shown.get(threadId);
      if (owner === undefined) return false;
      if (owner.runIds === "all") return true;
      return runId === null ? owner.thread.isImported === 1 : owner.runIds.has(runId);
    };
    const isReverted = ({ threadId, runId }: Pick<AttachmentHolder, "threadId" | "runId">) =>
      runId !== null && revertedRunIds.has(runId) && shown.get(threadId)?.runIds === "all";
    const hostPath = (threadId: ThreadId, reported: string) =>
      hostPathOf(reported, shown.get(threadId)?.thread.workspaceRoot);

    const items = itemRows.filter(isShown);
    const toolImagePaths = new Set(
      items.flatMap(({ threadId, imagePath }) =>
        typeof imagePath === "string" ? [hostPath(threadId, imagePath)] : [],
      ),
    );
    const isReadWithItsPage = (row: ItemRow) =>
      row.type === "dynamic_tool" &&
      row.itemId !== cursor?.recordId &&
      (input.kind === undefined || attachmentKindFromToolName(row.toolName) !== null);
    const attachmentsOfItem = yield* readItems(
      items.flatMap((row) => (isReadWithItsPage(row) ? [] : [row.itemId])),
    );
    const messages = (yield* Effect.forEach(messageRows, ({ payload }) =>
      decodeMessage(payload),
    )).filter((message) => isShown(message) && !undeliveredIds.has(message.id));

    const listOf = (
      holder: AttachmentHolder,
      attachments: ReadonlyArray<ThreadAttachment>,
    ): ReadonlyArray<ListedAttachment> =>
      attachments.map((attachment, position) => ({
        ...holder,
        position,
        maker: attachment.maker,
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
          byKey(
            [...attachmentsOf(message), ...shownImagesOf(message)].filter(
              ({ asset }) =>
                asset._tag !== "media-file" ||
                !toolImagePaths.has(hostPath(message.threadId, asset.path)),
            ),
          ),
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
        return isReadWithItsPage(row)
          ? Array.from({ length: row.count }, (_, position) => ({
              ...holder,
              position,
              maker: "agent" as const,
              kind: attachmentKindFromToolName(row.toolName),
              reverted: isReverted(holder),
              attachment: null,
            }))
          : listOf(holder, attachmentsOfItem.get(row.itemId) ?? []);
      }),
    ];
  });

  const withUserFilePath = (
    entry: ListedAttachment,
    workspaceRoot: string | null | undefined,
  ): ListedAttachment => {
    const { attachment } = entry;
    if (attachment?.asset._tag !== "media-file" || screenshotFileOf(attachment.key) === undefined) {
      return entry;
    }
    const file = hostPathOf(attachment.asset.path, workspaceRoot);
    return path.dirname(file) === browserArtifactsDir
      ? entry
      : { ...entry, attachment: { ...attachment, userFilePath: file } };
  };

  const withScreenshotOwners = Effect.fn("ThreadAttachments.withScreenshotOwners")(function* (
    shown: ReadonlyMap<ThreadId, ShownThread>,
    listed: ReadonlyArray<ListedAttachment>,
  ) {
    const fileOf = ({ attachment }: ListedAttachment) =>
      attachment === null ? undefined : screenshotFileOf(attachment.key);
    const files = listed.flatMap((entry) => fileOf(entry) ?? []);
    if (files.length === 0) return { shown, listed };
    const rows = yield* readItemRows(
      sql`instr(${sql.literal(ITEM_IMAGE_PATH)}, ${sharedStart(files)}) > 0`,
    );
    const saving = yield* readThreads(sql`
      thread.thread_id ${isOneOf(rows.map((row) => row.threadId))}
      AND (thread.deleted_at IS NULL OR thread.thread_id IN (
        WITH RECURSIVE ${shownThreads(sql)}
        SELECT thread_id FROM shown WHERE thread_id IS NOT NULL
      ))
    `);
    const savingThreads = new Set(saving.map((thread) => thread.threadId));
    const owners = new Map(
      rows.flatMap((row) => {
        if (!savingThreads.has(row.threadId)) return [];
        const file =
          typeof row.imagePath === "string" &&
          resolveCoCodeMcpToolId(row.toolName) === "preview_snapshot"
            ? savedScreenshotName(row.imagePath)
            : undefined;
        return file === undefined ? [] : [[file, row] as const];
      }),
    );
    const ownerOf = (entry: ListedAttachment) => owners.get(fileOf(entry) ?? "");
    const ownerThreads = new Set(listed.flatMap((entry) => ownerOf(entry)?.threadId ?? []));
    return {
      shown: new Map([
        ...shown,
        ...saving
          .filter((thread) => ownerThreads.has(thread.threadId) && !shown.has(thread.threadId))
          .map((thread) => [thread.threadId, { thread, runIds: "all" as const }] as const),
      ]),
      listed: listed.map((entry): ListedAttachment => {
        const owner = ownerOf(entry);
        if (owner === undefined) {
          return withUserFilePath(entry, shown.get(entry.threadId)?.thread.workspaceRoot);
        }
        const { itemId, threadId, runId, time } = owner;
        return {
          record: { _tag: "turn-item", itemId },
          recordId: itemId,
          threadId,
          runId,
          time,
          position: 0,
          maker: "agent",
          kind: "image",
          reverted: false,
          attachment: null,
        };
      }),
    };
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

  const resolveItems = Effect.fn("ThreadAttachments.resolveItems")(function* (
    rows: ReadonlyArray<ListedAttachment>,
    requiredSubstrings?: ReadonlyArray<string>,
  ) {
    const items = yield* readItems(
      [
        ...new Set(
          rows.flatMap(({ attachment, record }) =>
            attachment === null && record._tag === "turn-item" ? [record.itemId] : [],
          ),
        ),
      ],
      requiredSubstrings,
    );
    return rows.flatMap((row) => {
      const attachment = row.attachment ?? items.get(row.recordId)?.[row.position];
      return attachment === undefined ? [] : [{ ...row, attachment, kind: attachment.kind }];
    });
  });

  const toEntry = ({
    attachment,
    threadId,
    runId,
    record,
    time,
    reverted,
  }: ListedAttachment & { readonly attachment: ThreadAttachment }): ThreadAttachmentEntry => ({
    ...attachment,
    threadId,
    runId,
    record,
    createdAt: DateTime.makeUnsafe(time),
    reverted,
  });

  const readVisible = Effect.fn("ThreadAttachments.readVisible")(function* (
    input: ThreadAttachmentsListInput,
    cursor: typeof Cursor.Type | null,
    resolveAll: boolean,
  ) {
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
    const reachable = yield* readShownThreads(live);
    const read = yield* readListed(reachable, input, cursor);
    const { shown, listed: owned } = yield* withScreenshotOwners(reachable, read);
    const listed = oncePerKey(resolveAll ? yield* resolveItems(owned) : owned);
    return { asked, live, shown, listed };
  });

  const readOnly = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    input: { readonly threadId: ThreadId },
  ) =>
    effect.pipe(
      sql.withTransaction,
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) => new ThreadAttachmentsReadError({ threadId: input.threadId, cause }),
      ),
    );

  const findThreadAttachments = Effect.fn("ThreadAttachments.findThreadAttachments")(function* (
    input: BatchInput,
  ) {
    const { shown, listed } = yield* readVisible(input, null, false);
    const remaining = new Set(input.keys);
    const found = new Map<ThreadAttachmentKey, FoundAttachment>();
    const collect = (row: ListedAttachment) => {
      const { attachment } = row;
      if (!attachment || !remaining.delete(attachment.key)) return;
      const entry = toEntry({ ...row, attachment });
      found.set(entry.key, {
        entry,
        workspaceRoot: shown.get(entry.threadId)?.thread.workspaceRoot ?? null,
      });
    };
    listed.forEach(collect);
    if (remaining.size === 0) return found;
    const itemIds = new Set<string>();
    const storedAttachmentIds: string[] = [];
    for (const key of remaining) {
      if (key.startsWith("attachment:")) storedAttachmentIds.push(key.slice("attachment:".length));
      else if (key.startsWith("tool-image:"))
        itemIds.add(key.slice(key.indexOf(":", "tool-image:".length) + 1));
      else if (key.startsWith("saved-screenshot:"))
        itemIds.add(key.slice("saved-screenshot:".length));
    }
    const directCandidates: ListedAttachment[] = [];
    const storedCandidates: ListedAttachment[] = [];
    for (const row of listed) {
      if (row.attachment !== null) continue;
      if (itemIds.has(row.recordId)) directCandidates.push(row);
      else if (storedAttachmentIds.length && row.kind !== "image") storedCandidates.push(row);
    }
    oncePerKey(yield* resolveItems(directCandidates)).forEach(collect);
    oncePerKey(yield* resolveItems(storedCandidates, storedAttachmentIds)).forEach(collect);
    return found;
  }, readOnly);

  const findThreadAttachment = Effect.fn("ThreadAttachments.findThreadAttachment")(function* ({
    threadId,
    scope,
    key,
  }: FindInput) {
    return (yield* findThreadAttachments({ threadId, scope, keys: [key] })).get(key) ?? null;
  });

  const listThreadAttachments: ThreadAttachments["Service"]["listThreadAttachments"] = Effect.fn(
    "ThreadAttachments.listThreadAttachments",
  )(function* (input: ThreadAttachmentsListInput) {
    const cursor = input.cursor === undefined ? null : yield* decodeCursor(input.cursor);
    if (cursor !== null && cursor.threadId !== input.threadId) {
      return yield* Effect.fail("The cursor belongs to another thread.");
    }
    const query = input.query?.toLowerCase();
    const { asked, live, shown, listed } = yield* readVisible(input, cursor, query !== undefined);
    const matching = listed.filter(
      (entry) =>
        (input.maker === undefined || entry.maker === input.maker) &&
        (query === undefined || entry.attachment?.name.toLowerCase().includes(query)) &&
        (input.kind === undefined || entry.kind === input.kind) &&
        (input.makerThreadId === undefined || entry.threadId === input.makerThreadId),
    );
    const left = matching.filter(cursor === null ? () => true : isAfter(cursor)).sort(newestFirst);
    const page = left.slice(0, input.limit ?? THREAD_ATTACHMENTS_PAGE_SIZE);

    const entries = (yield* resolveItems(page)).map(toEntry);
    const last = entries.at(-1);
    return {
      entries,
      nextCursor:
        last === undefined || left.length === page.length
          ? null
          : yield* cursorAfter(input.threadId, last),
      total: matching.length,
      threads: threadsToName(asked, shown, listed),
      remoteTasks:
        input.scope === "thread"
          ? []
          : yield* readRemoteTasks(live.map((thread) => thread.threadId)),
    };
  }, readOnly);

  return ThreadAttachments.of({
    listThreadAttachments,
    findThreadAttachment,
    findThreadAttachments,
  });
});

export const layer = Layer.effect(ThreadAttachments, make);
