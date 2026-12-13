import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  type AuthSessionState,
  type IssueComment,
  type IssueCommentsPage,
  type IssueListEntry,
  type IssueListResult,
  type IssueMemoryDraftInput,
  type IssueMemoryDraftResult,
  IssueTrackerKind,
  ProjectId,
  WS_METHODS,
} from "@cocode/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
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
  createMergedIssueCandidatesAtoms,
  createMergedIssueListAtoms,
  issueMemoryDraftKey,
  mergeIssueListPage,
  type IssueListTarget,
} from "./issues.ts";

function entry(overrides: Partial<IssueListEntry> & { key: string }): IssueListEntry {
  return {
    tracker: IssueTrackerKind.make("github"),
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
    projectId: ProjectId.make("project-1"),
    projectTitle: "App",
    ...overrides,
  };
}

describe("mergeIssueListPage", () => {
  it("keeps rows from scopes the page did not continue and orders by update", () => {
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

it("[control:issue-retry] [control:sync-fix-50581-merge] retries failed repositories and keeps active reads", () => {
  const registry = AtomRegistry.make();
  const target = (scope: string) => ({
    environmentId: EnvironmentId.make("issues"),
    input: {
      projectId: ProjectId.make(scope),
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope,
    },
  });
  const healthy = "acme/healthy";
  const failed = "acme/flaky";
  const targets = [target(healthy), target(failed)];
  const requests: string[] = [];
  const candidates = Atom.family((scope: string) =>
    Atom.make(
      Effect.suspend(() => {
        requests.push(scope);
        if (scope === healthy) {
          return Effect.succeed({
            labels: [],
            assignees: [],
            truncated: false,
            assigneeSearch: true,
          });
        }
        return requests.filter((entry) => entry === failed).length === 1
          ? Effect.fail("Repository unavailable")
          : Effect.never;
      }),
    ),
  );
  const merged = createMergedIssueCandidatesAtoms(
    (scope) =>
      candidates(
        "query" in scope.input && typeof scope.input.query === "string"
          ? scope.input.query
          : scope.input.scope,
      ),
    () => "Repository unavailable",
  );
  const view = merged.atom(targets);
  const unmount = registry.mount(view);
  using _mount = {
    [Symbol.dispose]: () => {
      unmount();
      registry.dispose();
    },
  };
  expect(registry.get(view)).toMatchObject({ error: "Repository unavailable", isPending: false });

  merged.retry(registry, targets);
  expect(registry.get(view).isPending).toBe(true);
  merged.retry(registry, targets);

  expect(requests).toEqual([healthy, failed, failed]);
  const project = target(healthy);
  const query = "ada@example.com";
  registry.get(merged.atom([{ ...project, input: { ...project.input, query } }]));
  expect(requests).toEqual([healthy, failed, failed, query]);
  expect(registry.get(view).assigneeSearch).toEqual([target(healthy)]);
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
    const listings = createMergedIssueListAtoms(
      { list, refreshList: (registry, target) => registry.refresh(list(target)) },
      String,
    );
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
          const runtime = Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(EnvironmentRegistry, environment),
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
