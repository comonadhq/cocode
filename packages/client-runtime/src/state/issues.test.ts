import { AuthOrchestrationOperateScope, type AuthSessionState } from "@cocode/contracts/auth";
import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import {
  IssueTrackerKind,
  type IssueComment,
  type IssueCommentsPage,
  type IssueListEntry,
  type IssueListResult,
  type IssueMemoryDraftInput,
  type IssueMemoryDraftResult,
} from "@cocode/contracts/issue";
import { WS_METHODS } from "@cocode/contracts/rpc";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createIssueCommentPager,
  createIssueEnvironmentAtoms,
  createMergedIssueListAtoms,
  issueListPersistence,
  issueMemoryDraftKey,
  mergeIssueListPage,
  type IssueListTarget,
} from "./issues.ts";
import * as PullRequestRefreshes from "./pullRequestRefreshes.ts";
import { EnvironmentQueryStore } from "./queryPersistence.ts";

function entry(overrides: Partial<IssueListEntry> & { key: string }): IssueListEntry {
  return {
    tracker: "github" as IssueTrackerKind,
    host: "github.com",
    scope: "acme/app",
    displayKey: `#${overrides.key}`,
    title: `Issue ${overrides.key}`,
    url: `https://github.com/acme/app/issues/${overrides.key}`,
    author: null,
    state: { category: "open", name: "open" },
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    closedAt: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    projectId: "project-1" as ProjectId,
    projectTitle: "App",
    ...overrides,
  };
}

describe("mergeIssueListPage", () => {
  it("[control:sync-fix-50581-merge] keeps rows from scopes the page did not continue and orders by update", () => {
    const held = [
      entry({ key: "1", updatedAt: "2026-10-03T00:00:00.000Z" }),
      entry({ key: "9", scope: "acme/other", updatedAt: "2026-10-02T00:00:00.000Z" }),
    ];
    const page = [entry({ key: "2", updatedAt: "2026-10-04T00:00:00.000Z" })];
    expect(mergeIssueListPage(held, page).map((row) => row.key)).toEqual(["2", "1", "9"]);
  });

  it("replaces a repeated row with the page's newer words", () => {
    const held = [entry({ key: "1", title: "Old title" })];
    const page = [
      entry({ key: "1", title: "New title", state: { category: "closed", name: "closed" } }),
    ];
    const merged = mergeIssueListPage(held, page);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("New title");
    expect(merged[0]?.state.category).toBe("closed");
  });
});

const comment = (id: string): IssueComment => ({
  id,
  author: null,
  body: id,
  createdAt: "2026-10-01T00:00:00.000Z",
  url: null,
});

describe("createIssueCommentPager", () => {
  it("drops older pages once a refresh lands, including one still loading, and pauses paging until it ends", async () => {
    // The refreshed detail hands back the same cursor, so only the refresh itself can tell pages apart.
    const detail = Atom.make(
      AsyncResult.success({ comments: [comment("newest")], commentsCursor: "first-page" }),
    );
    const pager = createIssueCommentPager(detail);
    const registry = AtomRegistry.make();
    const unmount = registry.mount(pager.view);
    const ids = () => registry.get(pager.view).comments.map(({ id }) => id);
    const cursors: string[] = [];
    const page = AsyncResult.success<IssueCommentsPage>({
      comments: [comment("older"), comment("newest")],
      nextCursor: "second-page",
    });
    const read = async (cursor: string) => {
      cursors.push(cursor);
      return page;
    };
    try {
      await pager.loadOlder(registry, read);
      expect(ids()).toEqual(["older", "newest"]);

      const pending = Promise.withResolvers<typeof page>();
      const inFlight = pager.loadOlder(registry, () => pending.promise);
      const refreshed = Promise.withResolvers<void>();
      const refresh = pager.refresh(registry, async () => {
        await refreshed.promise;
        registry.set(
          detail,
          AsyncResult.success({ comments: [comment("newest")], commentsCursor: "first-page" }),
        );
      });
      pending.resolve(page);
      await inFlight;

      await pager.loadOlder(registry, read);
      expect(registry.get(pager.view).canLoadOlder).toBe(false);
      refreshed.resolve();
      await refresh;
      expect(ids()).toEqual(["newest"]);
      await pager.loadOlder(registry, read);
      expect(cursors).toEqual(["first-page", "first-page"]);
      expect(ids()).toEqual(["older", "newest"]);
    } finally {
      unmount();
      registry.dispose();
    }
  });
});

describe("createMergedIssueListAtoms", () => {
  const answer: IssueListResult = {
    viewers: {},
    trackers: [],
    entries: [],
    errors: [],
    nextCursors: {},
  };

  it("refreshes the open listings of the environment written to", () => {
    const reads = new Map<string, number>();
    const lists = new Map<string, Atom.Atom<AsyncResult.AsyncResult<IssueListResult>>>();
    const list = (target: IssueListTarget) => {
      const key = `${target.environmentId}:${target.input.query}`;
      const existing = lists.get(key);
      if (existing !== undefined) return existing;
      const atom = Atom.make(() => {
        reads.set(key, (reads.get(key) ?? 0) + 1);
        return AsyncResult.success(answer);
      });
      lists.set(key, atom);
      return atom;
    };
    const listings = createMergedIssueListAtoms({
      list,
      refreshList: (registry, target) => registry.refresh(list(target)),
    });
    const registry = AtomRegistry.make();
    const written = EnvironmentId.make("written");
    const other = EnvironmentId.make("other");
    try {
      const listing = listings.atom([
        { environmentId: written, input: { state: "open", query: "bug" } },
        { environmentId: other, input: { state: "open", query: "bug" } },
      ]);
      registry.mount(listing);

      listings.refreshEnvironment(registry, written);
      registry.get(listing);
      expect(Object.fromEntries(reads)).toEqual({ "written:bug": 2, "other:bug": 1 });
    } finally {
      registry.dispose();
    }
  });

  it("does not count a retry after a failure as a first load, unless another list is on its first", () => {
    const initial = (): AsyncResult.AsyncResult<IssueListResult, string> =>
      AsyncResult.initial(true);
    const results = { retried: Atom.make(initial()), other: Atom.make(initial()) };
    const listings = createMergedIssueListAtoms({
      list: (target) => (target.environmentId === "retried" ? results.retried : results.other),
      refreshList: () => {},
    });
    const registry = AtomRegistry.make();
    try {
      const listing = listings.atom(
        ["retried", "other"].map((id) => ({
          environmentId: EnvironmentId.make(id),
          input: { state: "open" },
        })),
      );
      registry.mount(listing);
      const retrying = AsyncResult.failure<IssueListResult, string>(Cause.fail("offline"), {
        waiting: true,
      });
      registry.set(results.retried, retrying);
      expect(registry.get(listing)).toMatchObject({ isPending: true, awaitingFirstAnswer: true });

      registry.set(results.other, retrying);
      expect(registry.get(listing)).toMatchObject({ isPending: true, awaitingFirstAnswer: false });
    } finally {
      registry.dispose();
    }
  });
});

describe("issueListPersistence", () => {
  it.effect("keeps the rows, marked as saved, but no cursor to continue from", () => {
    const records = new Map<string, string>();
    const environmentId = EnvironmentId.make("one");
    const list: IssueListResult = {
      viewers: {},
      trackers: [],
      entries: [entry({ key: "1" })],
      errors: [{ projectId: ProjectId.make("p"), projectTitle: "App", message: "Rate limited" }],
      nextCursors: { "github.com acme/app": "cursor" },
    };
    return Effect.gen(function* () {
      yield* issueListPersistence.save(environmentId, "list", list);
      expect(yield* issueListPersistence.load(environmentId, "list")).toEqual(
        Option.some({ ...list, errors: [], nextCursors: {}, saved: true }),
      );
    }).pipe(
      Effect.provideService(EnvironmentQueryStore, {
        load: (_, key) => Effect.sync(() => Option.fromUndefinedOr(records.get(key))),
        save: (_, key, payload) => Effect.sync(() => void records.set(key, payload)),
      }),
    );
  });
});

describe("createIssueEnvironmentAtoms", () => {
  it.effect(
    "[control:b02-issue-draft-singleflight] isolates single-flight memoryDrafts across hosts, trackers, and includeInternalNotes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentId = EnvironmentId.make("issues-draft-sf");
          const target = PrimaryConnectionTarget.make({
            environmentId,
            label: "Test environment",
            httpBaseUrl: "https://issues.example.test",
            wsBaseUrl: "wss://issues.example.test",
          });
          const gateA = yield* Deferred.make<IssueMemoryDraftResult>();
          const gateB = yield* Deferred.make<IssueMemoryDraftResult>();
          const startedA = yield* Deferred.make<void>();
          const startedB = yield* Deferred.make<void>();
          const started: Array<IssueMemoryDraftInput> = [];
          const client = {
            [WS_METHODS.issuesMemoryDrafts]: (input: IssueMemoryDraftInput) =>
              Effect.gen(function* () {
                started.push(input);
                if (input.host === "host-a.example") {
                  yield* Deferred.succeed(startedA, undefined);
                  return yield* Deferred.await(gateA);
                }
                yield* Deferred.succeed(startedB, undefined);
                return yield* Deferred.await(gateB);
              }),
          };
          const supervisor = EnvironmentSupervisor.of({
            target,
            state: yield* SubscriptionRef.make<SupervisorConnectionState>({
              ...AVAILABLE_CONNECTION_STATE,
              phase: "connected",
              network: "online",
              desired: true,
              generation: 1,
            }),
            session: yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession)),
            prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
              Option.some({
                environmentId,
                label: target.label,
                httpBaseUrl: target.httpBaseUrl,
                socketUrl: target.wsBaseUrl,
                httpAuthorization: null,
                target,
              }),
            ),
            connect: Effect.void,
            disconnect: Effect.void,
            retryNow: Effect.void,
          });
          const sessionResponse: AuthSessionState = {
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "test",
            },
            scopes: [AuthOrchestrationOperateScope],
            permissions: [AuthOrchestrationOperateScope],
          };
          const authHttpClient = HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(sessionResponse))),
          );
          const environment = EnvironmentRegistry.of({
            run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
            followStream: (_id, stream) =>
              Stream.provideService(stream, EnvironmentSupervisor, supervisor),
          } as Pick<
            EnvironmentRegistry["Service"],
            "run" | "followStream"
          > as EnvironmentRegistry["Service"]);
          const environmentLayer = Layer.succeed(EnvironmentRegistry, environment);
          const runtime = Atom.runtime(
            Layer.mergeAll(
              environmentLayer,
              PullRequestRefreshes.layer.pipe(Layer.provide(environmentLayer)),
              Layer.succeed(HttpClient.HttpClient, authHttpClient),
            ),
          );
          const { memoryDrafts } = createIssueEnvironmentAtoms(runtime);
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

          const inputA: IssueMemoryDraftInput = {
            projectId: ProjectId.make("p-1"),
            tracker: IssueTrackerKind.make("github"),
            host: "host-a.example",
            scope: "acme/app",
            key: "7",
          };
          const inputB: IssueMemoryDraftInput = {
            ...inputA,
            host: "host-b.example",
          };
          expect(issueMemoryDraftKey(environmentId, inputA)).not.toBe(
            issueMemoryDraftKey(environmentId, { ...inputA, includeInternalNotes: true }),
          );

          const f1 = yield* Effect.forkChild(
            memoryDrafts.run(registry, { environmentId, input: inputA }),
          );
          yield* Deferred.await(startedA);
          const f2 = yield* Effect.forkChild(
            memoryDrafts.run(registry, { environmentId, input: inputA }),
          );
          const f3 = yield* Effect.forkChild(
            memoryDrafts.run(registry, { environmentId, input: inputB }),
          );
          yield* Deferred.await(startedB);

          const emptyResult: IssueMemoryDraftResult = {
            _tag: "drafts",
            drafts: [],
            coverage: {
              comments: { read: 0, older: false },
              events: false,
              linkedPullRequests: false,
              internalNotes: false,
              linkedThreads: 0,
              truncated: null,
            },
          };
          yield* Deferred.succeed(gateA, emptyResult);
          yield* Deferred.succeed(gateB, emptyResult);
          yield* Fiber.join(f1);
          yield* Fiber.join(f2);
          yield* Fiber.join(f3);

          expect(started.map((item) => item.host)).toEqual(["host-a.example", "host-b.example"]);
        }),
      ),
  );
});
