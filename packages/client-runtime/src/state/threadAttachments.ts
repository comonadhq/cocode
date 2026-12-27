import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  type ChatAttachment,
  getProviderAttachmentLimitError,
  StoredThreadAttachmentKey,
} from "@cocode/contracts/chatAttachment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ThreadShell,
} from "@cocode/contracts/orchestrationV2";
import {
  THREAD_ATTACHMENTS_REMOVE_MAX_KEYS,
  type ThreadAttachmentEntry,
  type ThreadAttachmentsListInput,
  type ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  type EnvironmentRpcFailure,
  type EnvironmentRpcUnavailableError,
  request,
} from "../rpc/client.ts";
import { requestError } from "./attachments.ts";
import { createEnvironmentQueryAtomFamily } from "./runtime.ts";

export type ThreadAttachmentsFilter = Omit<ThreadAttachmentsListInput, "cursor">;

export interface ThreadAttachmentsTarget {
  readonly environmentId: EnvironmentId;
  readonly input: ThreadAttachmentsFilter;
}

type Page = ThreadAttachmentsListResult;
export type ThreadAttachmentPages = Arr.NonEmptyReadonlyArray<Page>;

const LIST_METHOD = ORCHESTRATION_V2_WS_METHODS.listThreadAttachments;
const RUNNING_AGENT_REFRESH_MS = 10_000;
const CLOSED_LIST_TTL_MS = 60_000;

const listsSameEntries = (left: Page, right: Page) =>
  left.total === right.total &&
  left.nextCursor === right.nextCursor &&
  left.entries.length === right.entries.length &&
  left.entries.every((entry, index) => {
    const other = right.entries[index];
    return other?.key === entry.key && other.reverted === entry.reverted;
  });

/** Later pages stay when page one did not change, so a refresh costs one request. */
export const readThreadAttachmentPages = Effect.fn("ThreadAttachments.readPages")(function* <
  E,
  R,
>(input: {
  readonly readPage: (cursor?: string) => Effect.Effect<Page, E, R>;
  readonly pageCount: number;
  readonly previous: Option.Option<ThreadAttachmentPages>;
}) {
  const first = yield* input.readPage();
  const unchangedLaterPages = Option.match(input.previous, {
    onNone: () => [],
    onSome: ([shown, ...later]) => (listsSameEntries(shown, first) ? later : []),
  });
  const pages: Arr.NonEmptyArray<Page> = [first, ...unchangedLaterPages];
  while (pages.length < input.pageCount) {
    const cursor = Arr.lastNonEmpty(pages).nextCursor;
    if (cursor === null) break;
    pages.push(yield* input.readPage(cursor));
  }
  return pages;
});

type AttachmentOfThread = Pick<ThreadAttachmentEntry, "threadId" | "key">;

export const attachmentIdentity = ({ threadId, key }: AttachmentOfThread) => `${threadId}/${key}`;

export const deletedAttachmentsAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive),
);

export function loadedThreadAttachments(
  pages: ThreadAttachmentPages,
  deleted: ReadonlyArray<string> = [],
): Page {
  const hidden = new Set(deleted);
  const first = Arr.headNonEmpty(pages);
  const loaded = new Map(
    pages.flatMap((page) => page.entries).map((entry) => [attachmentIdentity(entry), entry]),
  );
  const entries = [...loaded].flatMap(([identity, entry]) => (hidden.has(identity) ? [] : [entry]));
  return {
    ...first,
    entries,
    total: first.total - (loaded.size - entries.length),
    nextCursor: Arr.lastNonEmpty(pages).nextCursor,
  };
}

type ActivityShell = Pick<
  OrchestrationV2ThreadShell,
  "id" | "lineage" | "forkedFrom" | "status" | "activeRunId" | "latestRunId"
>;

const parentOf = ({ lineage, forkedFrom }: ActivityShell) =>
  lineage.parentThreadId ?? (forkedFrom?.type === "run" ? forkedFrom.threadId : undefined);

const withNested = (shells: ReadonlyArray<ActivityShell>, roots: ReadonlyArray<ThreadId>) => {
  const childrenOf = Arr.groupBy(shells, (shell) => parentOf(shell) ?? "");
  const nested = new Set(roots);
  for (const parent of nested) {
    for (const child of childrenOf[parent] ?? []) nested.add(child.id);
  }
  return nested;
};

/**
 * Changes when the list must be read again. A shell does not name the thread that launched it, so
 * `listed` adds the threads of the last answer.
 */
export function threadTreeActivity(
  shells: ReadonlyArray<ActivityShell>,
  threadId: ThreadId,
  listed: ReadonlyArray<ThreadId>,
) {
  const nested = withNested(shells, [threadId]);
  const known = withNested(shells, [threadId, ...listed]);
  return {
    running: shells.some((shell) => known.has(shell.id) && shell.activeRunId !== null),
    signature: shells
      .filter((shell) => nested.has(shell.id))
      .map((shell) => `${shell.id}:${shell.status}:${shell.latestRunId}`)
      .join(),
  };
}

const everyTenSecondsWhile = (running: Atom.Atom<boolean>, isReading: () => boolean) =>
  Atom.make((get): number => {
    const ticks = () => Option.getOrElse(get.self<number>(), () => 0);
    if (get(running)) {
      // oxlint-disable-next-line effecttsgo/global-timers -- An atom has no Effect runtime for a schedule.
      const timer = setInterval(() => {
        if (!isReading()) get.setSelf(ticks() + 1);
      }, RUNNING_AGENT_REFRESH_MS);
      get.addFinalizer(() => clearInterval(timer));
    }
    return ticks();
  });

export function createThreadAttachmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  threadShells: (environmentId: EnvironmentId) => Atom.Atom<ReadonlyArray<ActivityShell>>,
) {
  const keyOf = ({ environmentId, input }: ThreadAttachmentsTarget) =>
    JSON.stringify([
      environmentId,
      input.threadId,
      input.scope,
      input.kind ?? null,
      input.maker ?? null,
      input.query ?? null,
      input.makerThreadId ?? null,
      input.limit ?? null,
    ]);
  const pageCount = Atom.family((_target: string) =>
    Atom.make(1).pipe(Atom.setIdleTTL(CLOSED_LIST_TTL_MS)),
  );
  const listedThreads = Atom.family((_target: string) =>
    Atom.make<ReadonlyArray<ThreadId>>([]).pipe(Atom.setIdleTTL(CLOSED_LIST_TTL_MS)),
  );
  const openReads = new Map<string, number>();
  const countOpenRead = (key: string, step: 1 | -1) =>
    Effect.sync(() => openReads.set(key, (openReads.get(key) ?? 0) + step));
  const listPages = Effect.fn("ThreadAttachments.list")(function* (
    input: ThreadAttachmentsFilter,
    _emit: (pages: ThreadAttachmentPages) => Effect.Effect<void>,
    previous: Option.Option<ThreadAttachmentPages>,
  ): Effect.fn.Return<
    ThreadAttachmentPages,
    EnvironmentRpcFailure<typeof LIST_METHOD> | EnvironmentRpcUnavailableError,
    EnvironmentSupervisor.EnvironmentSupervisor | AtomRegistry.AtomRegistry
  > {
    const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const registry = yield* AtomRegistry.AtomRegistry;
    const key = keyOf({ environmentId: target.environmentId, input });
    return yield* Effect.acquireUseRelease(
      countOpenRead(key, 1),
      () =>
        readThreadAttachmentPages({
          readPage: (cursor) =>
            request(LIST_METHOD, cursor === undefined ? input : { ...input, cursor }),
          pageCount: registry.get(pageCount(key)),
          previous,
        }),
      () => countOpenRead(key, -1),
    );
  });
  const pages = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:thread-attachments",
    staleTimeMs: 0,
    idleTtlMs: CLOSED_LIST_TTL_MS,
    refreshTrigger: (target: ThreadAttachmentsTarget) => {
      const shells = threadShells(target.environmentId);
      const listed = listedThreads(keyOf(target));
      const count = pageCount(keyOf(target));
      const activity = Atom.make((get) =>
        threadTreeActivity(get(shells), target.input.threadId, get(listed)),
      );
      const running = Atom.make((get) => get(activity).running);
      const ticks = everyTenSecondsWhile(running, () => (openReads.get(keyOf(target)) ?? 0) > 0);
      return Atom.make((get) =>
        JSON.stringify([
          get(count),
          get(ticks),
          get(running),
          get(activity).signature,
          get(deletedAttachmentsAtom(target.environmentId)).length,
        ]),
      );
    },
    onAnswer: (target, [first], registry) =>
      Effect.sync(() =>
        registry.set(
          listedThreads(keyOf(target)),
          first.threads.map((thread) => thread.threadId),
        ),
      ),
    execute: listPages,
  });
  return {
    pages,
    loadMore: (registry: AtomRegistry.AtomRegistry, target: ThreadAttachmentsTarget) => {
      const loaded = Option.getOrNull(AsyncResult.value(registry.get(pages(target))));
      if (loaded === null || Arr.lastNonEmpty(loaded).nextCursor === null) return;
      registry.set(pageCount(keyOf(target)), loaded.length + 1);
    },
  };
}

const isStoredKey = Schema.is(StoredThreadAttachmentKey);
const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);
const DELETES_AT_ONCE = 3;

export const canDeleteThreadAttachment = (entry: Pick<ThreadAttachmentEntry, "key">) =>
  isStoredKey(entry.key);

/** One command takes the entries of one thread, so a selection over a tree gives several. */
export function threadAttachmentRemovals(
  entries: ReadonlyArray<Pick<ThreadAttachmentEntry, "threadId" | "key">>,
) {
  return Object.values(Arr.groupBy(entries, (entry) => entry.threadId)).flatMap((ofThread) => {
    const { threadId } = Arr.headNonEmpty(ofThread);
    const keys = Arr.dedupe(ofThread.map((entry) => entry.key)).filter(isStoredKey);
    return Arr.chunksOf(keys, THREAD_ATTACHMENTS_REMOVE_MAX_KEYS)
      .filter(Arr.isReadonlyArrayNonEmpty)
      .map((chunk) => ({ threadId, keys: chunk }));
  });
}

type AttachmentRemoval = ReturnType<typeof threadAttachmentRemovals>[number];

export interface DeletedThreadAttachments<Entry> {
  readonly deleted: ReadonlyArray<Entry>;
  readonly inUse: ReadonlyArray<Entry>;
  readonly notSent: ReadonlyArray<Entry>;
  readonly failed: ReadonlyArray<Entry>;
  readonly error: Option.Option<unknown>;
}

const refusedKeys = (error: unknown): ReadonlyArray<string> =>
  isDispatchError(error) ? (error.attachmentsInUse ?? []) : [];
const isNotSentYet = (error: unknown) =>
  isDispatchError(error) && error.attachmentsInUseReason === "message-not-sent";

export const deleteThreadAttachments = Effect.fn("ThreadAttachments.delete")(function* <
  Entry extends Pick<ThreadAttachmentEntry, "threadId" | "key">,
  E,
  R,
>(input: {
  readonly entries: ReadonlyArray<Entry>;
  readonly remove: (removal: AttachmentRemoval) => Effect.Effect<unknown, E, R>;
}) {
  const inUse = new Set<Entry["key"]>();
  const notSent = new Set<Entry["key"]>();
  const failed = new Set<Entry["key"]>();
  let firstError = Option.none<unknown>();
  const removeUnused = (removal: AttachmentRemoval): Effect.Effect<void, never, R> =>
    input.remove(removal).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) => {
        const error = requestError(cause);
        const refused = removal.keys.filter((key) => refusedKeys(error).includes(key));
        if (refused.length === 0) {
          for (const key of removal.keys) failed.add(key);
          firstError = Option.orElse(firstError, () => Option.some(error));
          return Effect.void;
        }
        const refusedFor = isNotSentYet(error) ? notSent : inUse;
        for (const key of refused) refusedFor.add(key);
        const unused = removal.keys.filter((key) => !refusedFor.has(key));
        return Arr.isArrayNonEmpty(unused)
          ? removeUnused({ ...removal, keys: unused })
          : Effect.void;
      }),
    );
  yield* Effect.forEach(threadAttachmentRemovals(input.entries), removeUnused, {
    concurrency: DELETES_AT_ONCE,
    discard: true,
  });
  const entries = input.entries.filter(canDeleteThreadAttachment);
  return {
    deleted: entries.filter(({ key }) => ![inUse, notSent, failed].some((left) => left.has(key))),
    inUse: entries.filter(({ key }) => inUse.has(key)),
    notSent: entries.filter(({ key }) => notSent.has(key)),
    failed: entries.filter(({ key }) => failed.has(key)),
    error: firstError,
  } satisfies DeletedThreadAttachments<Entry>;
});

type ForkShell = Pick<OrchestrationV2ThreadShell, "id" | "lineage" | "forkedFrom" | "createdAt">;

export function forksOf(
  shells: ReadonlyArray<ForkShell>,
  threadId: ThreadId,
  since?: DateTime.DateTime,
): ReadonlyArray<ThreadId> {
  const forks = shells.filter(
    ({ lineage, createdAt }) =>
      lineage.sideChat !== true &&
      (since === undefined || DateTime.isGreaterThanOrEqualTo(createdAt, since)),
  );
  const found = new Set([threadId]);
  for (const source of found) {
    for (const { id, forkedFrom } of forks) {
      if (forkedFrom?.type === "run" && forkedFrom.threadId === source) found.add(id);
    }
  }
  found.delete(threadId);
  return [...found];
}

export const forksMadeAfter = (
  shells: ReadonlyArray<ForkShell>,
  entries: ReadonlyArray<Pick<ThreadAttachmentEntry, "threadId" | "createdAt">>,
): ReadonlyArray<ThreadId> =>
  Arr.dedupe(entries.flatMap((entry) => forksOf(shells, entry.threadId, entry.createdAt)));

type DraftFile = Pick<ChatAttachment, "type" | "mimeType" | "sizeBytes">;

export interface AttachmentDraft<File extends DraftFile> {
  readonly isOpen: () => boolean;
  readonly files: () => ReadonlyArray<DraftFile>;
  readonly attach: (file: File) => boolean;
}

export interface AddedToDraft<Item> {
  readonly added: ReadonlyArray<Item>;
  readonly didNotFit: ReadonlyArray<Item>;
  readonly failed: ReadonlyArray<Item>;
}

const LOADS_AT_ONCE = 3;

/** Adds only to the draft that was open at the start. Items after a closed draft count as failed. */
export const addThreadAttachmentsToDraft = Effect.fn("ThreadAttachments.addToDraft")(function* <
  Item,
  File extends DraftFile,
  E,
  R,
>(input: {
  readonly items: ReadonlyArray<Item>;
  readonly draft: AttachmentDraft<File>;
  readonly load: (item: Item) => Effect.Effect<File, E, R>;
}) {
  const { draft } = input;
  const outcomes = yield* Stream.fromIterable(input.items).pipe(
    Stream.mapEffect((item) => Effect.result(input.load(item)), { concurrency: LOADS_AT_ONCE }),
    Stream.takeWhile(() => draft.isOpen()),
    Stream.map((loaded): keyof AddedToDraft<Item> => {
      if (Result.isFailure(loaded)) return "failed";
      if (getProviderAttachmentLimitError([...draft.files(), loaded.success]) !== undefined)
        return "didNotFit";
      return draft.attach(loaded.success) ? "added" : "failed";
    }),
    Stream.runCollect,
  );
  const itemsWith = (outcome: keyof AddedToDraft<Item>) =>
    input.items.filter((_, index) => (outcomes[index] ?? "failed") === outcome);
  return {
    added: itemsWith("added"),
    didNotFit: itemsWith("didNotFit"),
    failed: itemsWith("failed"),
  } satisfies AddedToDraft<Item>;
});
