import {
  createPullRequestEnvironmentAtoms,
  editHeldPullRequestListEntries,
  createPullRequestStackAtomFamily,
  patchPullRequestListEntries,
  pullRequestPendingEditsAtom,
} from "@cocode/client-runtime/state/pull-requests";
import { EnvironmentId, PullRequestListInput, type PullRequestRef } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  EMPTY_PULL_REQUEST_STATS_CACHE,
  pullRequestListHead,
  withAnsweredPullRequestStats,
  withListedPullRequests,
  type PullRequestListPages,
  type PullRequestStatsCache,
} from "../features/pull-requests/pullRequestList";

export const pullRequestListPagesKey = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestListInput;
}) => JSON.stringify([target.environmentId, target.input]);

const pullRequestListPagesTargets = new WeakMap<
  object,
  {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestListInput;
    readonly atom: Atom.Writable<PullRequestListPages | null>;
  }
>();
const decodePullRequestListPagesKey = Schema.decodeSync(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, PullRequestListInput])),
);
/** The pages loaded past each listing's head, keyed by {@link pullRequestListPagesKey}. */
export const pullRequestListPagesFamily = Atom.family((key: string) => {
  const [environmentId, input] = decodePullRequestListPagesKey(key);
  const atom = Atom.make<PullRequestListPages | null>(null).pipe(Atom.setIdleTTL(5 * 60_000));
  pullRequestListPagesTargets.set(atom, { environmentId, input, atom });
  return atom;
});

/** Diff stats each environment has answered so far, so rows keep them when they scroll away. */
export const pullRequestListStatsFamily = Atom.family((_environmentId: string) =>
  Atom.make<PullRequestStatsCache>(EMPTY_PULL_REQUEST_STATS_CACHE).pipe(
    Atom.setIdleTTL(5 * 60_000),
  ),
);

export const filesViewedReadsKey = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestRef;
}) => JSON.stringify([target.environmentId, target.input]);

/** Completed server reads of each viewed-files query; unchanged answers are structurally shared. */
export const filesViewedReadsFamily = Atom.family((_key: string) =>
  Atom.make(0).pipe(Atom.setIdleTTL(5 * 60_000)),
);

function patchListPages(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  patch: (
    input: PullRequestListInput,
    entries: PullRequestListPages["entries"],
  ) => PullRequestListPages["entries"] | "refresh",
) {
  for (const key of registry.getNodes().keys()) {
    const listing = typeof key === "string" ? undefined : pullRequestListPagesTargets.get(key);
    if (listing?.environmentId !== environmentId) continue;
    registry.update(listing.atom, (pages) => {
      if (pages === null) return pages;
      const entries = patch(listing.input, pages.entries);
      return entries === "refresh" || entries === pages.entries ? pages : { ...pages, entries };
    });
  }
}

export const composerPullRequests = createPullRequestEnvironmentAtoms(connectionAtomRuntime, {
  actionReply: (target, reply, registry) =>
    Effect.sync(() => {
      const pending = registry.get(pullRequestPendingEditsAtom(target.environmentId));
      patchListPages(registry, target.environmentId, (input, entries) =>
        patchPullRequestListEntries(input, entries, target.input, reply, pending),
      );
    }),
  acceptedEdit: (target, edit, registry) =>
    Effect.sync(() => {
      const pending = registry.get(pullRequestPendingEditsAtom(target.environmentId));
      patchListPages(registry, target.environmentId, (input, entries) =>
        editHeldPullRequestListEntries(input, entries, () => [edit], pending),
      );
    }),
  // A new head can change which files GitHub still counts as viewed, so the viewed-files read is
  // refreshed where the new head lands. The detail atom still holds the previous answer here.
  detail: (target, value, registry) =>
    Effect.sync(() => {
      const previous = AsyncResult.value(registry.get(composerPullRequests.detail(target)));
      if (Option.isSome(previous) && previous.value.headSha !== value.headSha)
        registry.refresh(composerPullRequests.filesViewed(target));
    }),
  filesViewed: (target, _value, registry) =>
    Effect.sync(() =>
      registry.update(filesViewedReadsFamily(filesViewedReadsKey(target)), (reads) => reads + 1),
    ),
  list: (target, value, registry) =>
    Effect.sync(() => {
      const statsAtom = pullRequestListStatsFamily(target.environmentId);
      const { cache, refresh } = withListedPullRequests(registry.get(statsAtom), value.entries);
      registry.set(statsAtom, cache);
      for (const input of refresh)
        registry.refresh(
          composerPullRequests.listStats({ environmentId: target.environmentId, input }),
        );
      if (target.input.cursors === undefined)
        registry.update(pullRequestListPagesFamily(pullRequestListPagesKey(target)), (previous) =>
          pullRequestListHead(previous, value),
        );
    }),
  listStats: (target, value, registry) =>
    Effect.sync(() =>
      registry.update(pullRequestListStatsFamily(target.environmentId), (previous) =>
        withAnsweredPullRequestStats(previous, target.input, value.stats),
      ),
    ),
});
export const pullRequestStackAtom = createPullRequestStackAtomFamily(
  connectionAtomRuntime,
  composerPullRequests.refreshes,
);
