import {
  WS_METHODS,
  PullRequestActivity,
  PullRequestDetail as PullRequestDetailSchema,
  PullRequestPreview,
  PullRequestReviewGuideResult,
  PullRequestStack,
  PullRequestListResult,
  PullRequestChecks,
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestChangeBreakdown,
  PullRequestFilesViewedResult,
  PullRequestLinkedThreadsResult,
  EnvironmentId,
  type PullRequestActor,
  type PullRequestActionInput,
  type PullRequestListInput,
  type PullRequestListStatsInput,
  type PullRequestListStatsResult,
  type PullRequestUpdateInput,
  type PullRequestDetail,
  type PullRequestListEntry,
  PullRequestRef,
  type PullRequestMergeMethod,
  type PullRequestLabel,
  type PullRequestLabelCandidateList,
  type PullRequestState,
  PullRequestOperationError,
  PullRequestSummary,
  type VcsStatusResult,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { persistPullRequestStats } from "./pullRequestStatsPersistence.ts";
import { persistQuery, type QueryPersistence } from "./queryPersistence.ts";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  type AtomCommand,
  awaitAtomResult,
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentQueryAtomFamily,
  environmentConnectionAtom,
  queryPersistenceKey,
  type QueryAnswerHandler,
} from "./runtime.ts";
import { createPullRequestRouter } from "./pullRequestRouting.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { isStalePullRequestReply } from "../pullRequestReply.ts";
import { parsePullRequestQuery } from "../pullRequestQuery.ts";
import { reuseUnchanged } from "./serverConfigProjection.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import type { RpcSession } from "../rpc/session.ts";

export {
  type PullRequestDiffLoadError,
  PullRequestDiffCredentialRejectedError,
} from "./pullRequestDiffHttp.ts";
export * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";

/** @public Required to name the error in consumers' inferred pull request results. */
export class EnvironmentHttpConnectionNotReadyError extends Schema.TaggedError<EnvironmentHttpConnectionNotReadyError>()(
  "EnvironmentHttpConnectionNotReadyError",
  { message: Schema.String },
) {}

const LINKED_PULL_REQUEST_IDLE_TTL_MS = 5_000;
const decodeDiffFilesKey = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      environmentId: EnvironmentId,
      input: PullRequestDiffInput,
      paths: Schema.Array(Schema.NonEmptyString),
    }),
  ),
);

function normalizePullRequestQuery<A>(
  query: (target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef }) => A,
) {
  return ({
    environmentId,
    input: { projectId, host, repository, number, allowStale, expectedAccountId },
  }: Parameters<typeof query>[0]) =>
    query({
      environmentId,
      input: {
        projectId,
        ...(host === undefined ? {} : { host }),
        repository,
        number,
        ...(allowStale === undefined ? {} : { allowStale }),
        ...(expectedAccountId === undefined ? {} : { expectedAccountId }),
      },
    });
}

function writableQuery<A, E>(
  source: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  idleTtlMs = 5 * 60_000,
) {
  return Atom.writable(
    (get) => {
      const result = get(source);
      if (result._tag === "Success" && !result.waiting) return result;
      const previous = get.self<AsyncResult.AsyncResult<A, E>>();
      const value = Option.flatMap(previous, AsyncResult.value);
      if (Option.isNone(value)) return result;
      return result._tag === "Failure"
        ? AsyncResult.failureWithPrevious(result.cause, { previous, waiting: result.waiting })
        : AsyncResult.success<A, E>(value.value, result);
    },
    (context, value: AsyncResult.AsyncResult<A, E>) => context.setSelf(value),
    (refresh) => refresh(source),
  ).pipe(Atom.setIdleTTL(idleTtlMs));
}

function writableQueryFamily<A, E>(
  family: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) {
  const writable = Atom.family((source: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    writableQuery(source),
  );
  return normalizePullRequestQuery((target) => writable(family(target)));
}

/** Restart pre-mutation reads before patching so they cannot restore stale values. */
function updateCached<A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Writable<AsyncResult.AsyncResult<A, E>>,
  update: (value: A) => A,
  refresh = false,
) {
  if (refresh || registry.get(atom).waiting) registry.refresh(atom);
  registry.update(atom, AsyncResult.map(update));
}

interface ActionReplyPatch {
  readonly pendingRead: (registry: AtomRegistry.AtomRegistry) => object | undefined;
  readonly apply: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    reference: PullRequestRef,
    reply: PullRequestSummary | undefined,
    readsBeforeSend: ReadonlySet<object>,
  ) => Effect.Effect<void>;
}

const actionReplyPatches = new WeakMap<object, ActionReplyPatch>();

/** What a write in flight will change, shown by every reader until the host answers. */
export interface PullRequestPendingEdit {
  readonly reference: PullRequestRef;
  readonly state?: PullRequestState;
  readonly isDraft?: boolean;
  readonly autoMergeEnabled?: boolean;
  readonly title?: string;
  readonly body?: string;
  readonly labels?: {
    readonly applied: boolean;
    readonly labels: ReadonlyArray<PullRequestLabel>;
  };
}

type EditedField = "state" | "isDraft" | "autoMergeEnabled" | "title" | "body";

interface EditableReader<A> {
  readonly environmentId: EnvironmentId;
  readonly concerns: (reference: PullRequestRef) => boolean;
  readonly edit: (
    value: A,
    edits: ReadonlyArray<PullRequestPendingEdit>,
    pending?: ReadonlyArray<PullRequestPendingEdit>,
  ) => A;
}

export const pullRequestPendingEditsAtom = Atom.family((_environmentId: EnvironmentId | null) =>
  Atom.make<ReadonlyArray<PullRequestPendingEdit>>([]).pipe(Atom.keepAlive),
);
const pendingEditSettlers = new WeakMap<
  object,
  (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    edit: PullRequestPendingEdit,
    pending: ReadonlyArray<PullRequestPendingEdit>,
    readsAfterWrite: boolean,
  ) => void
>();

const decodePendingEditsKey = Schema.decodeSync(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, PullRequestRef])),
);
const pendingEditsByPullRequest = Atom.family((key: string) => {
  const [environmentId, reference] = decodePendingEditsKey(key);
  return Atom.make((get) =>
    get(pullRequestPendingEditsAtom(environmentId)).filter((edit) =>
      samePullRequest(reference, edit.reference),
    ),
  ).pipe(
    Atom.withEquality(
      (previous: ReadonlyArray<PullRequestPendingEdit>, next) =>
        previous.length === next.length && previous.every((edit, index) => edit === next[index]),
    ),
  );
});
const noPendingEdits = Atom.make<ReadonlyArray<PullRequestPendingEdit>>([]);

export function pullRequestPendingEditsFor(
  environmentId: EnvironmentId | null,
  reference: PullRequestRef | null,
): Atom.Atom<ReadonlyArray<PullRequestPendingEdit>> {
  return environmentId === null || reference === null
    ? noPendingEdits
    : pendingEditsByPullRequest(JSON.stringify([environmentId, pullRequestReference(reference)]));
}

function loadedValue<A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) {
  return registry.getNodes().has(atom) ? AsyncResult.value(registry.get(atom)) : Option.none();
}

function clearPreviousMergeState<
  T extends Pick<PullRequestSummary, "autoMergeMethod" | "mergeQueue">,
>(value: T, reply: PullRequestSummary) {
  if (reply.autoMergeEnabled === undefined) return value;
  const { autoMergeMethod: _method, mergeQueue: _entry, ...rest } = value;
  return rest;
}

function withEdit<
  T extends { readonly [Field in EditedField]?: PullRequestPendingEdit[Field] | undefined } & {
    autoMergeMethod?: PullRequestSummary["autoMergeMethod"];
    mergeQueue?: PullRequestSummary["mergeQueue"];
  },
>(value: T, edit: PullRequestPendingEdit, fields: ReadonlyArray<EditedField>): T {
  const changed = fields.filter(
    (field) => edit[field] !== undefined && value[field] !== edit[field],
  );
  const disarmed =
    edit.autoMergeEnabled === false &&
    (value.autoMergeMethod !== undefined || value.mergeQueue !== undefined);
  if (changed.length === 0 && !disarmed) return value;
  const next = {
    ...value,
    ...Object.fromEntries(changed.map((field) => [field, edit[field]])),
  };
  if (disarmed) {
    delete next.autoMergeMethod;
    delete next.mergeQueue;
  }
  return next;
}

function withLabelEdit<T extends { readonly labels: ReadonlyArray<PullRequestLabel> }>(
  value: T,
  edit: PullRequestPendingEdit,
): T {
  if (edit.labels === undefined) return value;
  const { applied, labels: changed } = edit.labels;
  const names = new Set(changed.map((label) => label.name));
  const labels = applied
    ? [
        ...value.labels,
        ...changed.filter((label) => !value.labels.some((held) => held.name === label.name)),
      ]
    : value.labels.filter((label) => !names.has(label.name));
  return labels.length === value.labels.length ? value : { ...value, labels };
}

function withLabelCandidateEdit(
  value: PullRequestLabelCandidateList,
  edit: PullRequestPendingEdit,
): PullRequestLabelCandidateList {
  if (edit.labels === undefined) return value;
  const { applied, labels } = edit.labels;
  let changed = false;
  const candidates = value.candidates.map((candidate) => {
    if (candidate.isApplied === applied || !labels.some((label) => label.name === candidate.name))
      return candidate;
    changed = true;
    return { ...candidate, isApplied: applied };
  });
  return changed ? { ...value, candidates } : value;
}

function editedQuery<A, E>(
  inner: Atom.Writable<AsyncResult.AsyncResult<A, E>>,
  reader: EditableReader<A>,
  idleTtlMs = 5 * 60_000,
): Atom.Writable<AsyncResult.AsyncResult<A, E>> {
  pendingEditSettlers.set(inner, (registry, environmentId, edit, pending, readsAfterWrite) => {
    if (reader.environmentId !== environmentId || !reader.concerns(edit.reference)) return;
    const current = registry.get(inner);
    const value = AsyncResult.value(current);
    if (Option.isSome(value) && reader.edit(value.value, [edit], pending) === value.value) return;
    if (!readsAfterWrite && current.waiting) registry.refresh(inner);
    if (Option.isSome(value))
      registry.update(
        inner,
        AsyncResult.map((held) => reader.edit(held, [edit], pending)),
      );
  });
  return Atom.writable(
    (get) => {
      const result = get(inner);
      const edits = get(pullRequestPendingEditsAtom(reader.environmentId)).filter((edit) =>
        reader.concerns(edit.reference),
      );
      const value = AsyncResult.value(result);
      if (Option.isNone(value)) return result;
      const next = reader.edit(value.value, edits);
      return next === value.value ? result : AsyncResult.map(result, () => next);
    },
    (context, value: AsyncResult.AsyncResult<A, E>) => context.set(inner, value),
    (refresh) => refresh(inner),
  ).pipe(Atom.setIdleTTL(idleTtlMs));
}

function showWhileInFlight<Target extends { readonly environmentId: EnvironmentId }, A, E, C>(
  command: C & AtomCommand<Target, A, E>,
  editOf: (registry: AtomRegistry.AtomRegistry, target: Target) => PullRequestPendingEdit | null,
): C {
  return {
    ...command,
    run: (registry, target) =>
      Effect.suspend(() => {
        const edit = editOf(registry, target);
        if (edit === null) return command.run(registry, target);
        const edits = pullRequestPendingEditsAtom(target.environmentId);
        return Effect.acquireUseRelease(
          Effect.sync(() => registry.update(edits, (current) => [...current, edit])),
          () => command.run(registry, target),
          () =>
            Effect.sync(() =>
              registry.update(edits, (current) => current.filter((entry) => entry !== edit)),
            ),
        );
      }),
  } satisfies AtomCommand<Target, A, E>;
}

function settleEdit(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  edit: PullRequestPendingEdit | null,
  readsAfterWrite = false,
) {
  if (edit === null) return;
  const pending = registry.get(pullRequestPendingEditsAtom(environmentId));
  for (const atom of registry.getNodes().keys()) {
    if (typeof atom !== "string")
      pendingEditSettlers.get(atom)?.(registry, environmentId, edit, pending, readsAfterWrite);
  }
}

function pullRequestReference(input: PullRequestRef): PullRequestRef {
  const { projectId, host, repository, number, expectedAccountId } = input;
  return {
    projectId,
    ...(host === undefined ? {} : { host }),
    repository,
    number,
    ...(expectedAccountId === undefined ? {} : { expectedAccountId }),
  };
}

function actionEdit(input: PullRequestActionInput): PullRequestPendingEdit | null {
  if (input.stackNumber !== undefined) return null;
  const reference = pullRequestReference(input);
  switch (input.action) {
    case "close":
      return { reference, state: "closed" };
    case "reopen":
      return { reference, state: "open" };
    case "ready":
      return { reference, isDraft: false };
    case "draft":
      return { reference, isDraft: true };
    case "enable-auto-merge":
      return { reference, autoMergeEnabled: true };
    case "disable-auto-merge":
      return { reference, autoMergeEnabled: false };
    default:
      return null;
  }
}

function updateEdit(input: PullRequestUpdateInput): PullRequestPendingEdit | null {
  if (input.title === undefined && input.body === undefined) return null;
  return {
    reference: pullRequestReference(input),
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.body === undefined ? {} : { body: input.body }),
  };
}

function samePullRequest(reader: PullRequestRef, acted: PullRequestRef) {
  return (
    reader.projectId === acted.projectId &&
    reader.host?.toLowerCase() === acted.host?.toLowerCase() &&
    reader.repository.toLowerCase() === acted.repository.toLowerCase() &&
    reader.number === acted.number &&
    reader.expectedAccountId === acted.expectedAccountId
  );
}

export function applyPullRequestSummaryEdits(
  reference: PullRequestRef | null,
  summary: PullRequestSummary | null,
  edits: ReadonlyArray<PullRequestPendingEdit>,
): PullRequestSummary | null {
  if (reference === null || summary === null) return summary;
  return edits.reduce(
    (current, edit) =>
      samePullRequest(reference, edit.reference)
        ? withEdit(current, edit, ["state", "isDraft", "autoMergeEnabled", "title"])
        : current,
    summary,
  );
}

function pickDefined<T extends object, K extends keyof T>(
  source: T,
  keys: ReadonlyArray<K>,
): { [P in K]?: Exclude<T[P], undefined> } {
  const picked: { [P in K]?: T[P] } = {};
  for (const key of keys) if (source[key] !== undefined) picked[key] = source[key];
  return picked as { [P in K]?: Exclude<T[P], undefined> };
}

function listAccepts(input: PullRequestListInput, state: string, isDraft: boolean | undefined) {
  const draft = parsePullRequestQuery(input.query ?? "").filters.draft ?? input.filters?.draft;
  return (
    (input.state === "all" || input.state === state) &&
    (draft !== "only" || isDraft !== false) &&
    (draft !== "hide" || isDraft !== true)
  );
}

function listKeeps(
  input: PullRequestListInput,
  entry: PullRequestListEntry,
  pending: ReadonlyArray<PullRequestPendingEdit>,
) {
  if (listAccepts(input, entry.state, entry.isDraft)) return true;
  const edited = pending.reduce(
    (current, edit) =>
      samePullRequest(entry, edit.reference)
        ? withEdit(current, edit, ["state", "isDraft"])
        : current,
    entry,
  );
  return edited !== entry && listAccepts(input, edited.state, edited.isDraft);
}

/**
 * Listing rows with an action's reply applied, the same array when it changes none, and `refresh`
 * when the reply adds the pull request to a listing, which only a read can place.
 */
export function patchPullRequestListEntries<Entry extends PullRequestListEntry>(
  input: PullRequestListInput,
  entries: ReadonlyArray<Entry>,
  reference: PullRequestRef,
  reply: PullRequestSummary,
  pending: ReadonlyArray<PullRequestPendingEdit> = [],
): ReadonlyArray<Entry> | "refresh" {
  let found = false;
  let changed = false;
  const patched = entries.flatMap((entry): Entry[] => {
    if (!samePullRequest(entry, reference)) return [entry];
    found = true;
    if (isStalePullRequestReply(entry, reply)) return [entry];
    changed = true;
    const next = {
      ...entry,
      ...pickDefined(reply, [
        "title",
        "url",
        "author",
        "headBranch",
        "baseBranch",
        "state",
        "isDraft",
        "mergeability",
        "updatedAt",
      ]),
    };
    return listKeeps(input, next, pending) ? [next] : [];
  });
  if (!found) {
    return input.cursors === undefined && listAccepts(input, reply.state, reply.isDraft)
      ? "refresh"
      : entries;
  }
  return changed
    ? patched.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    : entries;
}

function editPullRequestListEntries<Entry extends PullRequestListEntry>(
  input: PullRequestListInput,
  entries: ReadonlyArray<Entry>,
  edits: ReadonlyArray<PullRequestPendingEdit>,
  pending = edits,
): ReadonlyArray<Entry> {
  let changed = false;
  const edited = entries.flatMap((entry): Entry[] => {
    const next = edits.reduce(
      (current, edit) =>
        samePullRequest(entry, edit.reference)
          ? withLabelEdit(withEdit(current, edit, ["state", "isDraft", "title"]), edit)
          : current,
      entry,
    );
    if (next === entry && listAccepts(input, next.state, next.isDraft)) return [entry];
    changed = true;
    return listKeeps(input, next, pending) ? [next] : [];
  });
  return changed ? edited : entries;
}

export function editHeldPullRequestListEntries<Entry extends PullRequestListEntry>(
  input: PullRequestListInput,
  entries: ReadonlyArray<Entry>,
  editsOf: (entry: Entry) => ReadonlyArray<PullRequestPendingEdit>,
  pending?: ReadonlyArray<PullRequestPendingEdit>,
): ReadonlyArray<Entry> {
  let changed = false;
  const shown = entries.flatMap((entry) => {
    const edits = editsOf(entry);
    const next = editPullRequestListEntries(input, [entry], edits, pending);
    if (next[0] !== entry) changed = true;
    return next;
  });
  return changed ? shown : entries;
}

export function heldPullRequestListEntriesAtom<Entry extends PullRequestListEntry>(
  environmentId: EnvironmentId,
  input: PullRequestListInput,
  entries: ReadonlyArray<Entry>,
) {
  return actionPatchedQuery(() => Atom.make(AsyncResult.success(entries)), {
    label: "pull-requests:held-list-entries",
    concerns: (_input: PullRequestListInput, reference) =>
      entries.some((entry) => samePullRequest(entry, reference)),
    edit: editPullRequestListEntries<Entry>,
    patch: patchPullRequestListEntries<Entry>,
  })({ environmentId, input });
}

function patchListWithReply(
  input: PullRequestListInput,
  value: PullRequestListResult,
  reference: PullRequestRef,
  reply: PullRequestSummary,
  pending: ReadonlyArray<PullRequestPendingEdit>,
): PullRequestListResult | "refresh" {
  const entries = patchPullRequestListEntries(input, value.entries, reference, reply, pending);
  if (entries === "refresh") return entries;
  return entries === value.entries ? value : { ...value, entries };
}

function actionPatchedQuery<Input, A, E>(
  source: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Input;
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  options: {
    readonly label: string;
    readonly persistence?: QueryPersistence<A> | undefined;
    readonly onAnswer?: QueryAnswerHandler<Input, A> | undefined;
    readonly idleTtlMs?: number | undefined;
    readonly concerns: (input: Input, reference: PullRequestRef) => boolean;
    readonly patch: (
      input: Input,
      value: A,
      reference: PullRequestRef,
      reply: PullRequestSummary,
      pending: ReadonlyArray<PullRequestPendingEdit>,
    ) => A | "refresh";
    readonly rereads?: (value: A, reply: PullRequestSummary) => boolean;
    readonly rereadWithoutReply?: boolean;
    readonly refreshedByServer?: (input: Input) => boolean;
    readonly edit?: (
      input: Input,
      value: A,
      edits: ReadonlyArray<PullRequestPendingEdit>,
      pending?: ReadonlyArray<PullRequestPendingEdit>,
    ) => A;
  },
) {
  const writable = Atom.family((atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    writableQuery(atom, options.idleTtlMs),
  );
  const readers = new WeakMap<
    ReturnType<typeof writable>,
    { readonly host: ReturnType<typeof writable>; readonly shown: ReturnType<typeof writable> }
  >();
  const resolve = (target: { readonly environmentId: EnvironmentId; readonly input: Input }) => {
    const query = source(target);
    const atom = writable(query);
    const previous = readers.get(atom);
    if (previous !== undefined) return previous;
    const edit = options.edit;
    const reader =
      edit === undefined
        ? atom
        : editedQuery(
            atom,
            {
              environmentId: target.environmentId,
              concerns: (reference) => options.concerns(target.input, reference),
              edit: (value, edits, pending) => edit(target.input, value, edits, pending),
            },
            options.idleTtlMs,
          );
    const entry = { host: atom, shown: reader };
    readers.set(atom, entry);
    const pendingRead = (registry: AtomRegistry.AtomRegistry) => {
      const result = Option.getOrUndefined(
        registry.getNodes().get(query)?.valueOption() ?? Option.none(),
      ) as AsyncResult.AsyncResult<A, E> | undefined;
      return result?.waiting === true ? result : undefined;
    };
    actionReplyPatches.set(atom, {
      pendingRead,
      apply: Effect.fnUntraced(
        function* (registry, environmentId, reference, reply, readsBeforeSend) {
          if (environmentId !== target.environmentId || !options.concerns(target.input, reference))
            return;
          const pending = pendingRead(registry);
          const unrefreshed = options.refreshedByServer?.(target.input) === false;
          const freshRead = pending !== undefined && !unrefreshed && !readsBeforeSend.has(pending);
          const reread = () => (freshRead ? undefined : registry.refresh(atom));
          if (reply === undefined) {
            return options.rereadWithoutReply === true ? reread() : undefined;
          }
          const shown = Option.flatMap(
            registry.getNodes().get(atom)?.valueOption() ?? Option.none(),
            (current: AsyncResult.AsyncResult<A, E>) => AsyncResult.value(current),
          );
          if (Option.isNone(shown)) return reread();
          const patched = options.patch(
            target.input,
            shown.value,
            reference,
            reply,
            registry.get(pullRequestPendingEditsAtom(environmentId)),
          );
          if (patched === "refresh") return reread();
          const lacking = options.rereads?.(shown.value, reply) === true;
          const next = reuseUnchanged(shown.value, patched);
          if (next === shown.value)
            return lacking || (unrefreshed && pending !== undefined) ? reread() : undefined;
          yield* options.onAnswer?.(target, next, registry) ?? Effect.void;
          const mounted = [atom, reader].some(
            (shownBy) => (registry.getNodes().get(shownBy)?.listeners.size ?? 0) > 0,
          );
          if (!freshRead && (pending !== undefined || lacking || (unrefreshed && mounted)))
            registry.refresh(atom);
          registry.update(
            atom,
            AsyncResult.map(() => next),
          );
          if (options.persistence !== undefined) {
            yield* options.persistence.save(
              environmentId,
              queryPersistenceKey(options.label, target.input),
              next,
            );
          }
        },
      ),
    });
    return entry;
  };
  return Object.assign((target: Parameters<typeof resolve>[0]) => resolve(target).shown, {
    hostAnswer: (target: Parameters<typeof resolve>[0]) => resolve(target).host,
  });
}

function makePullRequestRefreshAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pull-requests:turn-refreshes",
    tag: WS_METHODS.pullRequestsSubscribeRefreshes,
  });
}

const refreshFamiliesByRuntime = new WeakMap<
  object,
  ReturnType<typeof makePullRequestRefreshAtomFamily>
>();

function createPullRequestRefreshAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
): ReturnType<typeof makePullRequestRefreshAtomFamily<R, E>> {
  const existing = refreshFamiliesByRuntime.get(runtime);
  if (existing) return existing as ReturnType<typeof makePullRequestRefreshAtomFamily<R, E>>;
  const refreshes = makePullRequestRefreshAtomFamily(runtime);
  refreshFamiliesByRuntime.set(runtime, refreshes);
  return refreshes;
}

export function createLinkedPullRequestSummaryAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
  onAnswer?: QueryAnswerHandler<PullRequestRef, PullRequestSummary>,
) {
  const routedRequest = createPullRequestRouter();
  const label = "environment-data:pull-requests:linked-summary";
  const persistence = persistQuery(PullRequestSummary);
  return actionPatchedQuery(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label,
      persistence,
      tag: WS_METHODS.pullRequestsSummary,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSummary, input),
      staleTimeMs: 60_000,
      refreshIntervalMs: 60_000,
      idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
      isFinal: (summary) => summary.state === "merged",
      ...(onAnswer === undefined ? {} : { onAnswer }),
    }),
    {
      label,
      persistence,
      onAnswer,
      idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
      concerns: samePullRequest,
      patch: (_input, value, _reference, reply) =>
        isStalePullRequestReply(value, reply)
          ? value
          : {
              ...clearPreviousMergeState(value, reply),
              ...reply,
              projectId: value.projectId,
              repository: value.repository,
              number: value.number,
              ...(value.observedAt === undefined ? {} : { observedAt: value.observedAt }),
            },
      edit: (_input, value, edits) =>
        edits.reduce(
          (current, edit) =>
            withEdit(current, edit, ["state", "isDraft", "autoMergeEnabled", "title"]),
          value,
        ),
    },
  );
}

/** Lets a client record what each answer says where it lands, rather than watching the data. */
export interface PullRequestAnswerHandlers {
  readonly list?: QueryAnswerHandler<PullRequestListInput, PullRequestListResult>;
  readonly listStats?: QueryAnswerHandler<PullRequestListStatsInput, PullRequestListStatsResult>;
  readonly detail?: QueryAnswerHandler<PullRequestRef, PullRequestDetail>;
  readonly filesViewed?: QueryAnswerHandler<PullRequestRef, PullRequestFilesViewedResult>;
  readonly checks?: QueryAnswerHandler<PullRequestRef, PullRequestChecks | null>;
  readonly reviewGuide?: QueryAnswerHandler<PullRequestRef, PullRequestReviewGuideResult>;
  /** Once per action reply, after the loaded readers show it; unscoped references only. */
  readonly actionReply?: QueryAnswerHandler<PullRequestRef, PullRequestSummary>;
  readonly acceptedEdit?: QueryAnswerHandler<PullRequestRef, PullRequestPendingEdit>;
}

export function createPullRequestStackAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
) {
  const routedRequest = createPullRequestRouter();
  const readStackTarget = Schema.decodeSync(
    Schema.fromJsonString(Schema.Tuple([EnvironmentId, PullRequestRef])),
  );
  const stackKey = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => JSON.stringify([target.environmentId, target.input]);
  const sessions = Atom.family((environmentId: EnvironmentId) =>
    environmentConnectionAtom(runtime, environmentId).pipe(
      Atom.map((result) => {
        const connection = AsyncResult.getOrElse(result, () => null);
        return connection?.[0].phase === "connected" ? Option.getOrNull(connection[1]) : null;
      }),
    ),
  );
  const hostAnswers = Atom.family((_key: string) =>
    Atom.make<RpcSession | null>(null).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const confirmed = Atom.family((key: string) => {
    const [environmentId] = readStackTarget(key);
    return Atom.make((get) => {
      const current = get(sessions(environmentId));
      return current !== null && get(hostAnswers(key)) === current;
    });
  });
  const stack = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:stack",
    persistence: persistQuery(Schema.NullOr(PullRequestStack)),
    tag: WS_METHODS.pullRequestsStack,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsStack, input),
    staleTimeMs: 60_000,
    idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
    refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
    onAnswer: (target, _value, registry) =>
      Effect.sync(() =>
        registry.set(hostAnswers(stackKey(target)), registry.get(sessions(target.environmentId))),
      ),
  });
  const answered = normalizePullRequestQuery((target) => confirmed(stackKey(target)));
  return Object.assign(normalizePullRequestQuery(stack), { answered });
}

export function pullRequestDetailToVcsStatus(
  detail: PullRequestDetail | PullRequestSummary,
): NonNullable<VcsStatusResult["pr"]> {
  return {
    number: detail.number,
    title: detail.title,
    url: detail.url,
    baseRef: detail.baseBranch,
    headRef: detail.headBranch,
    state: detail.state,
    ...(detail.isDraft === true ? { isDraft: true } : {}),
    updatedAt: detail.updatedAt,
  };
}

export function createPullRequestEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | PullRequestDiffLoader.PullRequestDiffLoader | R,
    E
  >,
  onAnswer: PullRequestAnswerHandlers = {},
) {
  const refreshes = createPullRequestRefreshAtomFamily(runtime);
  const sessions = createEnvironmentSessionAtoms(runtime);
  const linkedThreadSignals = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pull-requests:linked-thread-refreshes",
    tag: WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  });
  const linkedThreadsRefreshes = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): unknown => {
      const signal = get(refreshes({ environmentId, input: {} }));
      const config = get(sessions.initialConfigValueAtom(environmentId));
      if (config?.environment.capabilities.linkedThreadRefreshes === true) {
        return [signal, get(linkedThreadSignals({ environmentId, input: {} }))];
      }
      // @effect-diagnostics-next-line globalTimers:off - Mirrors `Atom.withRefresh`, outside an Effect runtime.
      const handle = setTimeout(() => get.refreshSelf(), 10_000);
      get.addFinalizer(() => clearTimeout(handle));
      return {};
    }),
  );
  const commandScheduler = createAtomCommandScheduler();
  const routedRequest = createPullRequestRouter();
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  const activity = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:activity",
      persistence: persistQuery(PullRequestActivity),
      tag: WS_METHODS.pullRequestsActivity,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsActivity, input),
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
    }),
  );
  const detailAnswerAtoms = Atom.family((_key: string) =>
    Atom.make<{ readonly value: PullRequestDetail; readonly version: number } | null>(null).pipe(
      Atom.setIdleTTL(5 * 60_000),
    ),
  );
  const detailAnswers = normalizePullRequestQuery((target) =>
    detailAnswerAtoms(JSON.stringify(target)),
  );
  const detailLabel = "environment-data:pull-requests:detail";
  const detailPersistence = persistQuery(PullRequestDetailSchema);
  const detailQueries = actionPatchedQuery(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: detailLabel,
      persistence: detailPersistence,
      tag: WS_METHODS.pullRequestsDetail,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsDetail, input),
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
      onAnswer: (target, value, registry) =>
        Effect.sync(() => {
          registry.update(detailAnswers(target), (previous) => ({
            value,
            version: (previous?.version ?? 0) + 1,
          }));
        }).pipe(Effect.andThen(() => onAnswer.detail?.(target, value, registry) ?? Effect.void)),
    }),
    {
      label: detailLabel,
      persistence: detailPersistence,
      onAnswer: onAnswer.detail,
      concerns: samePullRequest,
      rereadWithoutReply: true,
      rereads: (value, reply) =>
        !isStalePullRequestReply(value, reply) &&
        ((value.state === "closed" && reply.state === "open") ||
          (reply.headSha !== undefined && reply.headSha !== value.headSha)),
      patch: (_input, value, _reference, reply) => {
        if (isStalePullRequestReply(value, reply)) return value;
        return {
          ...clearPreviousMergeState(value, reply),
          ...pickDefined(reply, [
            "title",
            "url",
            "author",
            "state",
            "isDraft",
            "mergeability",
            "additions",
            "deletions",
            "changedFiles",
            "headBranch",
            "baseBranch",
            "updatedAt",
            "mergedAt",
            "closedAt",
            "autoMergeEnabled",
            "autoMergeMethod",
            "mergeQueue",
          ]),
        };
      },
      edit: (_input, value, edits) =>
        edits.reduce(
          (current, edit) =>
            withLabelEdit(
              withEdit(current, edit, ["state", "isDraft", "autoMergeEnabled", "title", "body"]),
              edit,
            ),
          value,
        ),
    },
  );
  const detail = normalizePullRequestQuery(detailQueries);
  const detailHost = normalizePullRequestQuery(detailQueries.hostAnswer);
  const loadedDetails = (
    registry: AtomRegistry.AtomRegistry,
    target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef },
  ) =>
    [
      detailHost({ ...target, input: { ...target.input, allowStale: undefined } }),
      detailHost({ ...target, input: { ...target.input, allowStale: false } }),
    ].filter((atom) => registry.getNodes().has(atom));
  const detailReadVersions = Atom.family((source: ReturnType<typeof detail>) =>
    Atom.family((answer: ReturnType<typeof detailAnswers>) =>
      Atom.make((get) => {
        const result = get(source);
        const latest = get(answer);
        return result._tag === "Success" && !result.waiting && result.value === latest?.value
          ? latest.version
          : Option.getOrElse(get.self<number>(), () => 0);
      }).pipe(Atom.setIdleTTL(5 * 60_000)),
    ),
  );
  const detailReadVersion = normalizePullRequestQuery((target) =>
    detailReadVersions(detail(target))(detailAnswers(target)),
  );
  const previewPersistence = persistQuery(PullRequestPreview);
  const previewQuery = (label: string) =>
    normalizePullRequestQuery(
      actionPatchedQuery(
        createEnvironmentRpcQueryAtomFamily(runtime, {
          label,
          persistence: previewPersistence,
          tag: WS_METHODS.pullRequestsPreview,
          execute: (input) => routedRequest(WS_METHODS.pullRequestsPreview, input),
          staleTimeMs: 60_000,
          refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
        }),
        {
          label,
          persistence: previewPersistence,
          concerns: samePullRequest,
          rereadWithoutReply: true,
          // Servers before action replies send unstamped previews, which only a read can order.
          patch: (_input, value, _reference, reply) =>
            value.updatedAt === undefined && value.observedAt === undefined
              ? "refresh"
              : isStalePullRequestReply(value, reply)
                ? value
                : {
                    ...value,
                    ...pickDefined(reply, [
                      "title",
                      "url",
                      "author",
                      "state",
                      "isDraft",
                      "updatedAt",
                      "observedAt",
                    ]),
                  },
          edit: (_input, value, edits) =>
            edits.reduce(
              (current, edit) => withEdit(current, edit, ["state", "isDraft", "title"]),
              value,
            ),
        },
      ),
    );
  const preview = previewQuery("environment-data:pull-requests:preview");
  // Hover cards read their own atoms, so a pending or failed hover read never decides where a
  // click on the same link goes.
  const previewCard = previewQuery("environment-data:pull-requests:preview-card");
  const labelCandidateQueries = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:label-candidates",
      tag: WS_METHODS.pullRequestsLabelCandidates,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsLabelCandidates, input),
      staleTimeMs: 60_000,
    }),
  );
  const labelCandidateReaders = new WeakMap<
    ReturnType<typeof labelCandidateQueries>,
    ReturnType<typeof labelCandidateQueries>
  >();
  const labelCandidates = normalizePullRequestQuery((target) => {
    const inner = labelCandidateQueries(target);
    const existing = labelCandidateReaders.get(inner);
    if (existing !== undefined) return existing;
    const shown = editedQuery(inner, {
      environmentId: target.environmentId,
      concerns: (reference) => samePullRequest(target.input, reference),
      edit: (value, edits) => edits.reduce(withLabelCandidateEdit, value),
    });
    labelCandidateReaders.set(inner, shown);
    return shown;
  });
  const labelEdit = (
    registry: AtomRegistry.AtomRegistry,
    target: {
      readonly environmentId: EnvironmentId;
      readonly input: PullRequestRef & {
        readonly labels: ReadonlyArray<string>;
        readonly applied: boolean;
      };
    },
  ): PullRequestPendingEdit => {
    const candidates = Option.getOrUndefined(
      loadedValue(registry, labelCandidates(target)),
    )?.candidates;
    return {
      reference: pullRequestReference(target.input),
      labels: {
        applied: target.input.applied,
        labels: target.input.labels.map((name) => ({
          name,
          color: candidates?.find((candidate) => candidate.name === name)?.color ?? null,
        })),
      },
    };
  };
  const reviewGuide = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:review-guide",
      persistence: persistQuery(PullRequestReviewGuideResult),
      tag: WS_METHODS.pullRequestsReviewGuide,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewGuide, input),
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
      ...(onAnswer.reviewGuide === undefined ? {} : { onAnswer: onAnswer.reviewGuide }),
    }),
  );
  const reviewerCandidates = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:reviewer-candidates",
      tag: WS_METHODS.pullRequestsReviewerCandidates,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewerCandidates, input),
      staleTimeMs: 60_000,
    }),
  );
  const reviewerSearch = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:reviewer-search",
    tag: WS_METHODS.pullRequestsReviewerCandidates,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewerCandidates, input),
    staleTimeMs: 60_000,
  });
  const loadDiff = Effect.fn("PullRequests.loadDiff")(function* (input: PullRequestDiffInput) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const loader = yield* PullRequestDiffLoader.PullRequestDiffLoader;
    const prepared = yield* SubscriptionRef.get(supervisor.prepared);
    if (Option.isNone(prepared)) {
      return yield* new EnvironmentHttpConnectionNotReadyError({
        message: "The environment HTTP connection is not ready.",
      });
    }
    return yield* loader.load(prepared.value, input);
  });
  const diff = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:diff",
    persistence: persistQuery(PullRequestDiffResult),
    staleTimeMs: 60_000,
    execute: ({
      cacheHeadSha: _cacheHeadSha,
      ...input
    }: PullRequestDiffInput & { readonly cacheHeadSha?: string }) => loadDiff(input),
  });
  const diffFiles = Atom.family((key: string) => {
    const { environmentId, input, paths } = decodeDiffFilesKey(key);
    return Atom.make((get) =>
      paths.map((path) => get(diff({ environmentId, input: { ...input, path } }))),
    );
  });

  const runAction = Effect.fn("PullRequests.runAction")(function* (
    input: PullRequestActionInput & {
      readonly resolveMergeMethod?: (detail: PullRequestDetail) => PullRequestMergeMethod;
    },
  ) {
    const { resolveMergeMethod, ...actionInput } = input;
    let preparedInput = actionInput;
    if (actionInput.action === "merge" && resolveMergeMethod !== undefined) {
      const { projectId, host, repository, number } = actionInput;
      const reference = { projectId, host, repository, number, allowStale: false };
      const detail = yield* routedRequest(WS_METHODS.pullRequestsDetail, reference);
      if (
        detail.state !== "open" ||
        detail.isDraft ||
        detail.mergeQueue !== undefined ||
        !detail.capabilities.actions.includes("merge") ||
        !detail.viewerPermissions.actions.includes("merge")
      ) {
        return yield* new PullRequestOperationError({
          operation: "runAction",
          detail: "This pull request cannot be merged.",
        });
      }
      if (detail.capabilities.stackActions) {
        const stack = yield* routedRequest(WS_METHODS.pullRequestsStack, reference);
        if (stack !== null) {
          return yield* new PullRequestOperationError({
            operation: "runAction",
            detail: "Open this pull request to merge its stack.",
          });
        }
      }
      const mergeMethod = yield* Effect.try({
        try: () => resolveMergeMethod(detail),
        catch: (cause) =>
          new PullRequestOperationError({
            operation: "runAction",
            detail: cause instanceof Error ? cause.message : "Could not choose a merge method.",
          }),
      });
      // Without a head the caller showed, pin to the one this read judged mergeable.
      preparedInput = {
        ...actionInput,
        mergeMethod,
        ...(actionInput.expectedHeadSha === undefined && detail.headSha !== undefined
          ? { expectedHeadSha: detail.headSha }
          : {}),
      };
    }
    return yield* routedRequest(WS_METHODS.pullRequestsRunAction, {
      ...preparedInput,
      replyWithSummary: true,
    });
  });
  const actionReplyReaders = (registry: AtomRegistry.AtomRegistry) =>
    Array.from(registry.getNodes().keys()).flatMap((atom) => {
      const patch = typeof atom === "string" ? undefined : actionReplyPatches.get(atom);
      return patch === undefined ? [] : [patch];
    });
  const readsInFlight = (registry: AtomRegistry.AtomRegistry): ReadonlySet<object> =>
    new Set(actionReplyReaders(registry).flatMap((reader) => reader.pendingRead(registry) ?? []));
  const applyActionReply = Effect.fn("PullRequests.applyActionReply")(function* (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    reference: PullRequestRef,
    reply: PullRequestSummary | undefined,
    readsBeforeSend: ReadonlySet<object>,
  ) {
    for (const reader of actionReplyReaders(registry)) {
      yield* reader.apply(registry, environmentId, reference, reply, readsBeforeSend);
    }
    if (reply !== undefined && reference.expectedAccountId === undefined) {
      yield* (
        onAnswer.actionReply?.({ environmentId, input: reference }, reply, registry) ?? Effect.void
      );
    }
  });
  const checksLabel = "environment-data:pull-requests:checks";
  const checksPersistence = persistQuery(Schema.NullOr(PullRequestChecks));
  const checks = normalizePullRequestQuery(
    actionPatchedQuery(
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: checksLabel,
        persistence: checksPersistence,
        tag: WS_METHODS.pullRequestsChecks,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsChecks, input),
        staleTimeMs: 45_000,
        refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
        ...(onAnswer.checks === undefined ? {} : { onAnswer: onAnswer.checks }),
      }),
      {
        label: checksLabel,
        persistence: checksPersistence,
        onAnswer: onAnswer.checks,
        concerns: samePullRequest,
        patch: (_input, value, _reference, reply) =>
          value === null || value.state === reply.state || isStalePullRequestReply(value, reply)
            ? value
            : { ...value, state: reply.state },
        edit: (_input, value, edits) => {
          const state = edits.findLast((edit) => edit.state !== undefined)?.state;
          return value === null || state === undefined || value.state === state
            ? value
            : { ...value, state };
        },
      },
    ),
  );
  const acceptEdit = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    edit: PullRequestPendingEdit | null,
    readsAfterWrite = false,
  ) =>
    Effect.sync(() => settleEdit(registry, environmentId, edit, readsAfterWrite)).pipe(
      Effect.andThen(() =>
        edit === null
          ? Effect.void
          : (onAnswer.acceptedEdit?.({ environmentId, input: edit.reference }, edit, registry) ??
            Effect.void),
      ),
    );
  const listLabel = "environment-data:pull-requests:list";
  const listPersistence = persistQuery(PullRequestListResult);

  return {
    refreshes,
    linkedThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads",
      persistence: persistQuery(PullRequestLinkedThreadsResult),
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      refreshTrigger: ({ environmentId }) => linkedThreadsRefreshes(environmentId),
    }),
    // For callers that open a thread from the answer: a persisted one reads as final before
    // the connection is known, and a kept one can predate the thread.
    linkedThreadsUncached: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads-uncached",
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    list: actionPatchedQuery(
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: listLabel,
        persistence: listPersistence,
        tag: WS_METHODS.pullRequestsList,
        staleTimeMs: 30_000,
        refreshTrigger: ({ environmentId, input }) =>
          input.cursors === undefined ? refreshes({ environmentId, input: {} }) : undefined,
        ...(onAnswer.list === undefined ? {} : { onAnswer: onAnswer.list }),
      }),
      {
        label: listLabel,
        persistence: listPersistence,
        onAnswer: onAnswer.list,
        concerns: (input, reference) =>
          reference.expectedAccountId === undefined &&
          (input.projectId === undefined || input.projectId === reference.projectId) &&
          (input.projectIds === undefined || input.projectIds.includes(reference.projectId)) &&
          (input.host === undefined ||
            reference.host === undefined ||
            input.host.toLowerCase() === reference.host.toLowerCase()),
        refreshedByServer: (input) => input.cursors === undefined,
        patch: patchListWithReply,
        edit: (input, value, edits, pending) => {
          const entries = editPullRequestListEntries(input, value.entries, edits, pending);
          return entries === value.entries ? value : { ...value, entries };
        },
      },
    ),
    /**
     * Its own query because the listing is quicker without them — measured over twelve
     * repositories, ~4.0s against ~7.1s — so the rows arrive first and their stats a moment
     * later.
     */
    listStats: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:list-stats",
      persistence: persistPullRequestStats(),
      tag: WS_METHODS.pullRequestsListStats,
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
      ...(onAnswer.listStats === undefined ? {} : { onAnswer: onAnswer.listStats }),
    }),
    filterOptions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:filter-options",
      tag: WS_METHODS.pullRequestsFilterOptions,
      staleTimeMs: 5 * 60_000,
    }),
    detail,
    detailReadVersion,
    preview,
    previewCard,
    checks,
    activity,
    threadComments: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:thread-comments",
      tag: WS_METHODS.pullRequestsThreadComments,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsThreadComments, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.cursor]),
      },
    }),
    diff,
    diffFiles: (target: Parameters<typeof diff>[0], paths: ReadonlyArray<string>) =>
      diffFiles(JSON.stringify({ ...target, paths })),
    diffFileContents: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:diff-file-contents",
      tag: WS_METHODS.pullRequestsDiffFileContents,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsDiffFileContents, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.projectId,
            input.host?.toLowerCase() ?? null,
            input.repository,
            input.number,
            input.commit ?? null,
            input.changeType,
            input.oldPath,
            input.newPath,
          ]),
      },
    }),
    filesViewed: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:files-viewed",
      ...(onAnswer.filesViewed === undefined ? {} : { onAnswer: onAnswer.filesViewed }),
      persistence: persistQuery(PullRequestFilesViewedResult),
      tag: WS_METHODS.pullRequestsFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsFilesViewed, input),
      staleTimeMs: 15_000,
    }),
    changeBreakdown: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:change-breakdown",
      persistence: persistQuery(PullRequestChangeBreakdown),
      tag: WS_METHODS.pullRequestsChangeBreakdown,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsChangeBreakdown, input),
      staleTimeMs: 60_000,
      refreshTrigger: ({ environmentId }) => refreshes({ environmentId, input: {} }),
    }),
    /**
     * One write in flight per change request: the host applies these in order, and a reader
     * ticking down a file list faster than the round trip would otherwise race their own presses.
     */
    setFilesViewed: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-files-viewed",
      tag: WS_METHODS.pullRequestsSetFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetFilesViewed, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.projectId, input.repository, input.number]),
      },
    }),
    runAction: showWhileInFlight(
      createEnvironmentRpcCommand(runtime, {
        tag: WS_METHODS.pullRequestsRunAction,
        label: "environment-data:pull-requests:run-action",
        // Preparation belongs to the write's lane. Refreshable queries would restart it after
        // every preceding action, and preparing outside the lane could reorder the clicks.
        execute: runAction,
        onStart: (_target, registry) => readsInFlight(registry),
        // Loaded readers show the reply, or re-read when the host's reply lacked the pull request.
        onSuccess: Effect.fnUntraced(function* (
          { environmentId, input },
          registry,
          reply,
          readsBeforeSend: ReadonlySet<object> | undefined,
        ) {
          const reference = pullRequestReference(input);
          yield* applyActionReply(
            registry,
            environmentId,
            reference,
            reply,
            readsBeforeSend ?? new Set(),
          );
          // The re-read a bare reply starts would otherwise show the old state until it answers.
          if (reply === undefined)
            yield* acceptEdit(registry, environmentId, actionEdit(input), true);
          if (input.action !== "approve-workflows") return;
          const query = checks({ environmentId, input: reference });
          if (!registry.getNodes().get(query)?.listeners.size) return;
          if (Option.getOrUndefined(loadedValue(registry, query)) === null) return;
          // A pending read may have started before GitHub applied the approval.
          if (registry.get(query).waiting) registry.refresh(query);
          yield* awaitAtomResult(registry, query, { refresh: true }).pipe(Effect.ignore);
        }),
        scheduler: commandScheduler,
        concurrency: serialPerEnvironment,
      }),
      (_registry, { input }) => actionEdit(input),
    ),
    update: showWhileInFlight(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:pull-requests:update",
        tag: WS_METHODS.pullRequestsUpdate,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdate, input),
        onSuccess: (target, registry) =>
          acceptEdit(registry, target.environmentId, updateEdit(target.input)),
        scheduler: commandScheduler,
        concurrency: serialPerEnvironment,
      }),
      (_registry, { input }) => updateEdit(input),
    ),
    comment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:comment",
      tag: WS_METHODS.pullRequestsComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    updateComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:update-comment",
      tag: WS_METHODS.pullRequestsUpdateComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdateComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input: { projectId, host, repository, number } }, registry) =>
        Effect.sync(() =>
          registry.refresh(
            activity({
              environmentId,
              input: { projectId, ...(host === undefined ? {} : { host }), repository, number },
            }),
          ),
        ),
    }),
    submitReview: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:submit-review",
      tag: WS_METHODS.pullRequestsSubmitReview,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSubmitReview, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    replyToThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:reply-to-thread",
      tag: WS_METHODS.pullRequestsReplyToThread,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReplyToThread, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    reviewerCandidates,
    /** The host's search for reviewers past the first page, keyed by what was typed. */
    reviewerSearch,
    requestReviewers: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:request-reviewers",
      tag: WS_METHODS.pullRequestsRequestReviewers,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsRequestReviewers, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: (target, registry) =>
        Effect.sync(() => {
          const { reviewers, requested } = target.input;
          const candidatesAtom = reviewerCandidates(target);
          const candidates = AsyncResult.getOrElse(registry.get(candidatesAtom), () => null);
          const selected =
            candidates?.candidates.filter((candidate) =>
              reviewers.some(
                (reviewer) => reviewer.id === candidate.id && reviewer.kind === candidate.kind,
              ),
            ) ?? [];
          const missingIdentities = selected.length < reviewers.length;
          // Somebody found only by the host's search is not in the loaded list yet; the host
          // puts requested reviewers first, so reading it again brings them in.
          updateCached(
            registry,
            candidatesAtom,
            (value) => ({
              ...value,
              candidates: value.candidates.map((candidate) =>
                selected.includes(candidate) ? { ...candidate, isRequested: requested } : candidate,
              ),
            }),
            missingIdentities,
          );
          const selectedLogins = new Set(
            selected.map((candidate) => candidate.login.toLowerCase()),
          );
          const updateReviewers = (
            actors: ReadonlyArray<PullRequestActor>,
            keep = (_actor: PullRequestActor) => false,
          ) =>
            requested
              ? [
                  ...actors,
                  ...selected
                    .filter(
                      (candidate) =>
                        !actors.some(
                          (actor) => actor.login.toLowerCase() === candidate.login.toLowerCase(),
                        ),
                    )
                    .map(({ login, name, avatarUrl }) => ({ login, name, avatarUrl })),
                ]
              : actors.filter(
                  (actor) => !selectedLogins.has(actor.login.toLowerCase()) || keep(actor),
                );
          for (const atom of loadedDetails(registry, target)) {
            updateCached(
              registry,
              atom,
              (value) => ({
                ...value,
                reviewers: updateReviewers(value.reviewers),
              }),
              missingIdentities,
            );
          }
          updateCached(
            registry,
            activity(target),
            (value) => ({
              ...value,
              reviewers:
                value.reviewers === undefined
                  ? undefined
                  : updateReviewers(value.reviewers, (actor) =>
                      value.comments.some(
                        (comment) =>
                          (comment.kind === "review" || comment.kind === "review-comment") &&
                          comment.author?.login.toLowerCase() === actor.login.toLowerCase(),
                      ),
                    ),
            }),
            missingIdentities,
          );
        }),
    }),
    reviewGuide,
    generateReviewGuide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:generate-review-guide",
      tag: WS_METHODS.pullRequestsGenerateReviewGuide,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsGenerateReviewGuide, input),
      onSuccess: (target, registry, result) =>
        Effect.sync(() => {
          updateCached(registry, reviewGuide(target), () => result, true);
        }),
    }),
    labelCandidates,
    setLabels: showWhileInFlight(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:pull-requests:set-labels",
        tag: WS_METHODS.pullRequestsSetLabels,
        execute: (input) => routedRequest(WS_METHODS.pullRequestsSetLabels, input),
        scheduler: commandScheduler,
        concurrency: serialPerEnvironment,
        onSuccess: (target, registry) =>
          acceptEdit(registry, target.environmentId, labelEdit(registry, target)),
      }),
      labelEdit,
    ),
    setThreadResolution: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-thread-resolution",
      tag: WS_METHODS.pullRequestsSetThreadResolution,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetThreadResolution, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    setReaction: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-reaction",
      tag: WS_METHODS.pullRequestsSetReaction,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetReaction, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    /**
     * A separate request rather than a flag on a read, so only a person's refresh spends
     * host requests while every silent re-read shares the cache.
     */
    invalidate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:invalidate",
      tag: WS_METHODS.pullRequestsInvalidate,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsInvalidate, input),
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          if (input.reference !== undefined) {
            registry.refresh(preview({ environmentId, input: input.reference }));
            registry.refresh(previewCard({ environmentId, input: input.reference }));
          }
        }),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
