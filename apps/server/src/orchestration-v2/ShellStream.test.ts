import { describe, expect, it } from "@effect/vitest";
import type { ApplicationStoredEvent } from "@cocode/contracts/applicationEvent";
import {
  EnvironmentId,
  EventId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
} from "@cocode/contracts/orchestrationV2";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  applyShellStreamWireOptions,
  bufferShellLiveStream,
  coalesceShellApplicationEvents,
  composeShellStreamWithEnrichment,
  dedupeShellEnrichment,
  guardShellChains,
  loadSubscriberShellSnapshot,
  omitIdleSubagentShells,
  omitOlderSettledShells,
  shellStreamItemFromEnrichmentRefresh,
  shellStreamItemFromThreadShell,
  shellStreamItemsFromInitialSnapshot,
  shellStreamItemsFromResumeSnapshot,
  shouldPublishShellApplicationEvent,
  skipUnchangedThreadShells,
  toShellApplicationEvent,
} from "./ShellStream.ts";

const emptyShellSnapshot = {
  schemaVersion: 1,
  snapshotSequence: 0,
  projects: [],
  threads: [],
  archivedThreads: [],
} as OrchestrationV2ShellSnapshot;

describe("subagent shell events", () => {
  const stored = (threadId: string, type: string, itemType = "command_execution") =>
    ({ event: { threadId, type, payload: { type: itemType } } }) as ApplicationStoredEvent;

  it("[control:sync-fix-53965-shell] publishes subagent activity and omits transcript updates", () => {
    const subagents = new Set(["child"]);
    expect(
      shouldPublishShellApplicationEvent(stored("parent", "turn-item.updated"), subagents),
    ).toBe(true);
    expect(
      shouldPublishShellApplicationEvent(stored("child", "turn-item.updated"), subagents),
    ).toBe(false);
    for (const itemType of ["secret_request", "link_request", "user_message"]) {
      expect(
        shouldPublishShellApplicationEvent(
          stored("child", "turn-item.updated", itemType),
          subagents,
        ),
      ).toBe(true);
    }
    expect(shouldPublishShellApplicationEvent(stored("child", "node.updated"), subagents)).toBe(
      false,
    );
    const rootTurn = (runId: RunId | null): ApplicationStoredEvent => {
      const threadId = ThreadId.make("child");
      const nodeId = NodeId.make("node:child");
      const now = DateTime.makeUnsafe(0);
      return {
        sequence: 1,
        commandId: null,
        event: {
          id: EventId.make("event:child"),
          threadId,
          type: "node.updated",
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId,
            kind: "root_turn",
            parentNodeId: null,
            rootNodeId: nodeId,
            status: "running",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
      };
    };
    expect(shouldPublishShellApplicationEvent(rootTurn(null), subagents)).toBe(true);
    expect(shouldPublishShellApplicationEvent(rootTurn(RunId.make("run:child")), subagents)).toBe(
      false,
    );
    expect(
      shouldPublishShellApplicationEvent(stored("child", "runtime-request.updated"), subagents),
    ).toBe(true);
    expect(shouldPublishShellApplicationEvent(stored("child", "run.updated"), subagents)).toBe(
      true,
    );
    // Non-shell events skip full shell rebuilds for regular threads too, while shell-affecting variants pass.
    const parentEvent = (type: string, payload: object) =>
      ({ event: { threadId: "parent", type, payload } }) as ApplicationStoredEvent;
    expect(
      shouldPublishShellApplicationEvent(
        parentEvent("message.updated", { role: "assistant" }),
        subagents,
      ),
    ).toBe(false);
    expect(
      shouldPublishShellApplicationEvent(
        parentEvent("message.updated", { role: "user" }),
        subagents,
      ),
    ).toBe(true);
    expect(
      shouldPublishShellApplicationEvent(parentEvent("provider-turn.updated", {}), subagents),
    ).toBe(false);
    expect(
      shouldPublishShellApplicationEvent(
        parentEvent("node.updated", { kind: "root_turn", runId: "run:parent" }),
        subagents,
      ),
    ).toBe(false);
    expect(
      shouldPublishShellApplicationEvent(
        parentEvent("node.updated", { kind: "root_turn", runId: null }),
        subagents,
      ),
    ).toBe(true);
    expect(
      shouldPublishShellApplicationEvent(
        parentEvent("plan.updated", { kind: "todo_list" }),
        subagents,
      ),
    ).toBe(false);
    expect(
      shouldPublishShellApplicationEvent(
        parentEvent("plan.updated", { kind: "proposed_plan" }),
        subagents,
      ),
    ).toBe(true);
  });

  it("tracks subagents created after the subscription starts", () => {
    const subagents = new Set<string>();
    const created = {
      event: {
        threadId: "new-child",
        type: "thread.created",
        payload: { lineage: { relationshipToParent: "subagent" } },
      },
    } as ApplicationStoredEvent;
    expect(shouldPublishShellApplicationEvent(created, subagents)).toBe(true);
    expect(
      shouldPublishShellApplicationEvent(stored("new-child", "message.updated"), subagents),
    ).toBe(false);
    expect(
      shouldPublishShellApplicationEvent(stored("new-child", "thread.deleted"), subagents),
    ).toBe(true);
    expect(subagents.has("new-child")).toBe(true);
  });

  it("follows a thread to and from the captain that runs it", () => {
    const subagents = new Set<string>();
    const moved = (relationshipToParent: string | null) =>
      ({
        event: {
          threadId: "thread",
          type: "thread.metadata-updated",
          payload: { lineage: { relationshipToParent } },
        },
      }) as ApplicationStoredEvent;
    const transcript = stored("thread", "turn-item.updated");
    expect(shouldPublishShellApplicationEvent(moved("subagent"), subagents)).toBe(true);
    expect(shouldPublishShellApplicationEvent(transcript, subagents)).toBe(false);
    expect(shouldPublishShellApplicationEvent(moved(null), subagents)).toBe(true);
    expect(shouldPublishShellApplicationEvent(transcript, subagents)).toBe(true);
  });
});

it.effect("coalesces a slow shell subscriber by identity and location in sequence order", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<
      Extract<OrchestrationV2ShellStreamItem, { readonly sequence: number }>,
      Cause.Done
    >();
    const drained = yield* Deferred.make<void>();
    const shell = shellFixture({ id: ThreadId.make("same"), title: "Before" });
    const project = {
      id: ProjectId.make("same"),
      title: "Before",
      workspaceRoot: "/workspace/same",
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-09-01T00:00:00Z",
      updatedAt: "2026-09-01T00:00:00Z",
    };
    const initial = {
      kind: "thread.updated" as const,
      sequence: 1,
      location: "active" as const,
      thread: shell,
    };
    const updates = [
      { kind: "project.updated", sequence: 2, project },
      { ...initial, sequence: 3 },
      { ...initial, sequence: 4, location: "archive" },
      { ...initial, sequence: 5, thread: { ...shell, id: ThreadId.make("other") } },
      {
        kind: "project.updated",
        sequence: 6,
        project: { ...project, id: ProjectId.make("other") },
      },
      { kind: "project.removed", sequence: 7, projectId: project.id },
      { kind: "thread.removed", sequence: 8, location: "active", threadId: shell.id },
      { kind: "project.updated", sequence: 9, project: { ...project, title: "Recreated" } },
      { ...initial, sequence: 10, thread: { ...shell, title: "Recreated" } },
      { kind: "thread.removed", sequence: 11, location: "archive", threadId: shell.id },
    ] satisfies Array<Extract<OrchestrationV2ShellStreamItem, { readonly sequence: number }>>;
    const pull = yield* Stream.toPull(
      bufferShellLiveStream(
        Stream.fromQueue(input).pipe(Stream.ensuring(Deferred.succeed(drained, undefined))),
        { maxItems: 6, maxSerializedBytes: 1_500 },
      ),
    );
    yield* Queue.offer(input, initial);
    expect(yield* pull).toEqual([initial]);
    yield* Queue.offerAll(input, updates);
    yield* Queue.end(input);
    // Finish producing the burst while the first batch is still awaiting its ACK.
    yield* Deferred.await(drained);
    expect(yield* pull).toEqual([updates[3], updates[4], updates[7], updates[8], updates[9]]);
  }),
);

function shellFixture(overrides: Partial<OrchestrationV2ThreadShell>): OrchestrationV2ThreadShell {
  return { id: "thread-a", archivedAt: null, ...overrides } as OrchestrationV2ThreadShell;
}

describe("omitIdleSubagentShells", () => {
  const row = (
    id: string,
    parent: string | null,
    overrides: Partial<OrchestrationV2ThreadShell> = {},
  ) =>
    shellFixture({
      id: ThreadId.make(id),
      lineage: {
        parentThreadId: parent === null ? null : ThreadId.make(parent),
        relationshipToParent: parent === null ? null : "subagent",
        rootThreadId: ThreadId.make("root"),
      },
      status: "completed",
      activityRunStatus: null,
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
      ...overrides,
    });

  it("drops idle children and dormant chains but keeps live ones and the chains above them", () => {
    const threads = [
      row("root", null),
      row("idle", "root"),
      row("running", "root", { activityRunStatus: "running" }),
      row("queued", "root", { status: "queued" }),
      row("asking", "root", {
        pendingRuntimeRequest: {
          id: "request" as never,
          kind: "user_input",
          createdAt: DateTime.makeUnsafe(0),
        },
      }),
      row("background", "root", {
        pendingBackgroundTasks: [{ kind: "subagent" } as never],
      }),
      row("middle", "root"),
      row("grandchild", "middle", { activityRunStatus: "running" }),
      row("dormant", "root"),
      row("dormant-child", "dormant"),
    ];
    expect(omitIdleSubagentShells(threads).map((thread) => thread.id)).toEqual([
      "root",
      "running",
      "queued",
      "asking",
      "background",
      "middle",
      "grandchild",
    ]);
  });
});

describe("guardShellChains", () => {
  const thread = (id: string, parent: string | null, live = false) =>
    shellFixture({
      id: ThreadId.make(id),
      lineage: {
        parentThreadId: parent === null ? null : ThreadId.make(parent),
        relationshipToParent: parent === null ? null : "subagent",
        rootThreadId: ThreadId.make("root"),
      },
      status: "completed",
      activityRunStatus: live ? "running" : null,
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
    });
  const root = thread("root", null);
  const upper = thread("upper", "root");
  const middle = thread("middle", "upper");
  const child = thread("child", "middle", true);
  const direct = thread("direct", "root", true);
  const snapshotOf = (
    snapshotSequence: number,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) =>
    ({
      kind: "snapshot",
      snapshot: { ...emptyShellSnapshot, snapshotSequence, threads },
    }) as const;
  const updated = (row: OrchestrationV2ThreadShell, sequence: number) =>
    ({ kind: "thread.updated", sequence, location: "active", thread: row }) as const;
  const run = (
    items: ReadonlyArray<OrchestrationV2ShellStreamItem>,
    current: ReadonlyArray<OrchestrationV2ThreadShell> = [root, upper, middle, child, direct],
  ) =>
    Effect.gen(function* () {
      let loads = 0;
      const sent = yield* Stream.fromIterable(items).pipe(
        guardShellChains(
          Effect.sync(() => {
            loads++;
            return snapshotOf(120, current).snapshot;
          }),
        ),
        Stream.runCollect,
      );
      return {
        loads,
        sent: Array.from(sent, (item) =>
          item.kind === "snapshot"
            ? `snapshot@${item.snapshot.snapshotSequence}`
            : item.kind === "thread.updated"
              ? `${item.thread.id}@${item.sequence}`
              : item.kind,
        ),
      };
    });

  it.effect("sends a live child only after its chain, or a snapshot in its place", () =>
    Effect.gen(function* () {
      expect(yield* run([{ kind: "synchronized" }, updated(child, 111)])).toEqual({
        loads: 1,
        sent: ["synchronized", "snapshot@120"],
      });
      expect(yield* run([updated(upper, 3), updated(middle, 4), updated(child, 5)])).toEqual({
        loads: 0,
        sent: ["upper@3", "middle@4", "child@5"],
      });
      expect(yield* run([updated(direct, 5)])).toEqual({ loads: 0, sent: ["direct@5"] });
      expect(yield* run([updated(upper, 3), updated(child, 5), updated(middle, 6)])).toEqual({
        loads: 1,
        sent: ["upper@3", "snapshot@120"],
      });
      expect(yield* run([snapshotOf(4, []), updated(direct, 5), updated(child, 121)])).toEqual({
        loads: 1,
        sent: ["snapshot@4", "snapshot@120", "child@121"],
      });
      const archived = [root, upper, child, direct];
      expect(
        yield* run(
          [
            snapshotOf(4, [root, upper, middle]),
            { kind: "thread.removed", sequence: 5, location: "active", threadId: middle.id },
            updated(child, 6),
            updated(child, 121),
          ],
          archived,
        ),
      ).toEqual({
        loads: 1,
        sent: ["snapshot@4", "thread.removed", "snapshot@120", "child@121"],
      });
    }),
  );

  it.effect("fails before the child's batch goes out when the snapshot does not load", () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const exit = yield* Stream.make(updated(direct, 3), updated(child, 4)).pipe(
        guardShellChains(Effect.fail("snapshot failed")),
        Stream.runForEach((item) =>
          Effect.sync(() => sent.push(item.kind === "thread.updated" ? item.thread.id : item.kind)),
        ),
        Effect.exit,
      );
      expect(exit._tag).toBe("Failure");
      expect(sent).toEqual([]);
    }),
  );
});

describe("omitOlderSettledShells", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = DateTime.makeUnsafe(100 * DAY);
  const row = (
    id: string,
    settledDaysAgo: number | null,
    overrides: Partial<OrchestrationV2ThreadShell> = {},
  ) =>
    shellFixture({
      id: ThreadId.make(id),
      projectId: ProjectId.make(id.startsWith("b-") ? "project-b" : "project-a"),
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make(id),
      },
      status: "completed",
      activityRunStatus: null,
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
      settledOverride: settledDaysAgo === null ? null : "settled",
      settledAt:
        settledDaysAgo === null ? null : DateTime.makeUnsafe(100 * DAY - settledDaysAgo * DAY),
      ...overrides,
    });
  const newest = Array.from({ length: 25 }, (_, index) => row(`new-${index}`, index / 10));
  const omit = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
    omitOlderSettledShells({ threads, snapshotSequence: 7, now });

  it("keeps the 25 newest settled threads and counts the rest per project", () => {
    const sideChat = row("side-chat", 0, {
      lineage: {
        parentThreadId: ThreadId.make("new-0"),
        relationshipToParent: "fork",
        rootThreadId: ThreadId.make("new-0"),
        sideChat: true,
      },
    });
    const result = omit([
      ...newest,
      sideChat,
      row("old", 30),
      row("b-old", 40),
      row("unsettled", null),
    ]);
    expect(result.threads.map((thread) => thread.id)).toEqual([
      ...newest.map((thread) => thread.id),
      "side-chat",
      "unsettled",
    ]);
    expect(result.olderSettled).toEqual({
      before: DateTime.formatIso(DateTime.makeUnsafe(100 * DAY - 2.4 * DAY)),
      asOfSequence: 7,
      counts: [
        { projectId: "project-a", count: 1 },
        { projectId: "project-b", count: 1 },
      ],
    });
  });

  it("keeps older rows that are snoozed, live, or above a kept subagent or side chat, and still counts them", () => {
    const threads = [
      ...newest,
      row("snoozed", 30, { snoozedUntil: DateTime.makeUnsafe(101 * DAY) }),
      row("woke", 30, { snoozedUntil: DateTime.makeUnsafe(99 * DAY) }),
      row("running", 30, { activityRunStatus: "running" }),
      row("parent", 30),
      shellFixture({
        id: ThreadId.make("child"),
        projectId: ProjectId.make("project-a"),
        lineage: {
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("parent"),
        },
        settledOverride: null,
        settledAt: null,
      }),
      row("side-chat-parent", 30),
      row("side-chat", null, {
        lineage: {
          parentThreadId: ThreadId.make("side-chat-parent"),
          relationshipToParent: "fork",
          rootThreadId: ThreadId.make("side-chat-parent"),
          sideChat: true,
        },
      }),
    ];
    const result = omit(threads);
    expect(result.threads.map((thread) => thread.id).slice(25)).toEqual([
      "snoozed",
      "running",
      "parent",
      "child",
      "side-chat-parent",
      "side-chat",
    ]);
    expect(result.olderSettled.counts).toEqual([{ projectId: "project-a", count: 5 }]);
  });

  it.effect(
    "keeps older settled threads that were moved here or host remote tasks, and idle subagents that host them, when trimming",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const remoteParent = row("remote-parent", 40);
        const remoteChildParent = shellFixture({
          id: ThreadId.make("remote-child-parent"),
          projectId: ProjectId.make("project-a"),
          lineage: {
            parentThreadId: ThreadId.make("new-0"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("new-0"),
          },
          settledOverride: null,
          settledAt: null,
        });
        const idleChild = shellFixture({
          id: ThreadId.make("idle-child"),
          projectId: ProjectId.make("project-a"),
          lineage: {
            parentThreadId: ThreadId.make("new-0"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("new-0"),
          },
          settledOverride: null,
          settledAt: null,
        });
        const old = row("old", 30);
        const moved = row("thread:import:moved", 35);
        // Hidden from thread lists: neither counted nor among the 25 newest.
        const step = (id: string, settledDaysAgo: number) =>
          row(id, settledDaysAgo, {
            lineage: {
              parentThreadId: null,
              relationshipToParent: null,
              rootThreadId: ThreadId.make(id),
              workflowStep: true,
            },
          });
        // "late-step" is newer than the 25th listed thread, but not among the 25 newest settled.
        const steps = [step("new-step", 0), step("late-step", 2.35), step("old-step", 30)];
        const all = [...newest, ...steps, old, moved, remoteParent, remoteChildParent, idleChild];
        const load = (
          all: ReadonlyArray<OrchestrationV2ThreadShell>,
          omitOlderDelegatedTasks = false,
        ) =>
          loadSubscriberShellSnapshot({
            sql,
            listShellIndex: Effect.succeed(
              all.map((thread) => ({
                ...thread,
                pinnedAt: null,
                snoozedUntil: null,
                mayBeLive: thread.activityRunStatus != null,
                hasRemoteTasks: thread.id.startsWith("remote-"),
              })),
            ),
            readThreads: (threadIds) =>
              Effect.succeed(
                Effect.succeed({
                  schemaVersion: 1,
                  snapshotSequence: 0,
                  threads: all.filter((thread) => threadIds?.includes(thread.id) ?? true),
                  archivedThreads: [],
                }),
              ),
            listProjects: Effect.succeed([]),
            latestSequence: Effect.succeed(0),
            options: { omitIdleSubagents: true, omitOlderSettled: true, omitOlderDelegatedTasks },
          });
        const { snapshot } = yield* load(all);
        expect(snapshot.threads.map((thread) => thread.id)).toEqual([
          ...newest.map((thread) => thread.id),
          "new-step",
          "thread:import:moved",
          "remote-parent",
          "remote-child-parent",
        ]);
        expect(snapshot.olderSettled?.counts).toEqual([{ projectId: "project-a", count: 3 }]);
        // Trimming full shells, as the HTTP snapshot does, keeps the same rows.
        expect(omit(all).threads.map((thread) => thread.id)).toContain("thread:import:moved");

        // Asked to, the snapshot leaves out older delegated tasks and counts them apart.
        const environmentId = EnvironmentId.make("environment-b");
        const delegatedFrom = { environmentId, threadId: ThreadId.make("parent"), title: "P" };
        const nested = (id: string, parent: string) =>
          shellFixture({
            ...idleChild,
            id: ThreadId.make(id),
            lineage: {
              parentThreadId: ThreadId.make(parent),
              relationshipToParent: "subagent",
              rootThreadId: ThreadId.make("old"),
            },
          });
        const withTasks = [
          ...all,
          nested("middle", "old"),
          nested("leaf", "middle"),
          row("new-task", 0, { delegatedFrom }),
          row("open-task", null, { delegatedFrom }),
          row("live-task", 30, { delegatedFrom, activityRunStatus: "running" }),
          row("old-task", 30, { delegatedFrom }),
        ];
        const kept = (rows: ReadonlyArray<OrchestrationV2ThreadShell>) =>
          rows.slice(24).map((thread) => thread.id);
        const before = (yield* load(withTasks)).snapshot;
        expect(kept(before.threads)).toEqual([
          "new-step",
          "old",
          "thread:import:moved",
          "remote-parent",
          "remote-child-parent",
          "new-task",
          "open-task",
          "live-task",
          "old-task",
        ]);
        expect(before.olderSettled?.delegatedCounts).toBeUndefined();
        const after = (yield* load(withTasks, true)).snapshot;
        expect(kept(after.threads)).toEqual([
          "new-step",
          "old",
          "thread:import:moved",
          "remote-parent",
          "remote-child-parent",
          "new-task",
          "open-task",
          "live-task",
        ]);
        expect(after.olderSettled?.counts).toEqual(before.olderSettled?.counts);
        expect(after.olderSettled?.delegatedCounts).toEqual([
          { environmentId, projectId: "project-a", count: 2 },
        ]);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("shellStreamItemsFromInitialSnapshot", () => {
  it("keeps thread rows out of the metadata-only enrichment frame", () => {
    const snapshot = {
      ...emptyShellSnapshot,
      projects: [
        { id: "project-a", workspaceRoot: "/workspace/a" },
        { id: "project-b", workspaceRoot: "/workspace/b" },
      ],
      threads: [shellFixture({})],
      archivedThreads: [shellFixture({ id: ThreadId.make("thread-archived"), archivedAt: null })],
    } as unknown as OrchestrationV2ShellSnapshot;

    const items = shellStreamItemsFromInitialSnapshot({
      snapshot,
      resolvedRepositoryIdentityRoots: ["/workspace/a"],
    });

    expect(items[0]).toEqual({ kind: "snapshot", snapshot });
    expect(items[1]).toMatchObject({
      kind: "snapshot",
      snapshot: {
        projects: [{ id: "project-a", workspaceRoot: "/workspace/a" }],
        threads: [],
        archivedThreads: [],
      },
      resolvedRepositoryIdentityRoots: ["/workspace/a"],
    });
    expect(JSON.stringify(items[1]).length).toBeLessThan(JSON.stringify(items[0]).length);
  });
});

describe("composeShellStreamWithEnrichment", () => {
  it.effect("keeps a merged shell batch charged while the client withholds its ACK", () =>
    Effect.gen(function* () {
      const update = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const initial = {
        kind: "thread.removed" as const,
        sequence: 1,
        location: "active" as const,
        threadId: ThreadId.make("thread-a"),
      };
      const pull = yield* Stream.toPull(
        composeShellStreamWithEnrichment({
          initial: Stream.empty,
          tail: bufferShellLiveStream(
            Stream.concat(
              Stream.succeed(initial),
              Stream.fromEffect(Deferred.await(update)).pipe(
                Stream.map(() => ({ ...initial, sequence: 2 })),
              ),
            ).pipe(Stream.ensuring(Deferred.succeed(closed, undefined))),
            { maxItems: 1 },
          ),
          enrichment: Stream.empty,
        }),
      );
      expect(yield* pull).toEqual([initial]);
      // Let the merge producer run while the client still withholds its ACK.
      yield* Effect.yieldNow;
      yield* Deferred.succeed(update, undefined);
      yield* Deferred.await(closed);
      yield* Stream.fromPull(Effect.succeed(pull)).pipe(Stream.runDrain, Effect.flip);
    }),
  );

  it.effect(
    "emits every initial item before enrichment even when enrichment is already ready",
    () =>
      Effect.gen(function* () {
        const initialSnapshot = {
          ...emptyShellSnapshot,
          snapshotSequence: 5,
        } as OrchestrationV2ShellSnapshot;
        const enrichmentSnapshot = {
          ...emptyShellSnapshot,
          snapshotSequence: 10,
        } as OrchestrationV2ShellSnapshot;

        const initialItems = shellStreamItemsFromInitialSnapshot({
          snapshot: initialSnapshot,
          resolvedRepositoryIdentityRoots: ["/workspace/a"],
        });
        const enrichment = Stream.make(
          shellStreamItemFromEnrichmentRefresh({
            snapshot: enrichmentSnapshot,
            changes: [{ workspaceRoot: "/workspace/b" }],
          }),
        );
        const tail = Stream.make(
          { kind: "synchronized" as const },
          {
            kind: "project.removed" as const,
            sequence: 6,
            projectId: "project-a",
          },
        );

        const items = Array.from(
          yield* composeShellStreamWithEnrichment({
            initial: Stream.fromIterable(initialItems),
            tail,
            enrichment,
          }).pipe(Stream.runCollect),
        );

        expect(items.slice(0, initialItems.length)).toEqual(initialItems);

        const enrichmentIndex = items.findIndex(
          (item) =>
            item.kind === "snapshot" &&
            "resolvedRepositoryIdentityRoots" in item &&
            item.resolvedRepositoryIdentityRoots?.includes("/workspace/b"),
        );
        expect(enrichmentIndex).toBeGreaterThanOrEqual(initialItems.length);

        for (let index = 0; index < initialItems.length; index++) {
          expect(items[index]).toEqual(initialItems[index]);
        }
      }),
  );
});

describe("dedupeShellEnrichment", () => {
  const project = {
    id: ProjectId.make("project-a"),
    title: "A project",
    workspaceRoot: "/workspace/a",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  };
  const initial = {
    kind: "snapshot" as const,
    snapshot: { ...emptyShellSnapshot, projects: [project] },
  };
  const marked = { ...initial, resolvedRepositoryIdentityRoots: [project.workspaceRoot] };

  it("[control:sync-cost-48467-d15339] sends resolved identities once on open and still confirms cleared identities and resumes", () => {
    const resolved = {
      ...project,
      id: ProjectId.make("project-b"),
      workspaceRoot: "/workspace/b",
      repositoryIdentity: {
        canonicalKey: "github.com/test/repo",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://github.com/test/repo.git",
        },
      },
    };
    const snapshot = { ...emptyShellSnapshot, projects: [project, resolved] };
    const input = { snapshot, resolvedRepositoryIdentityRoots: [resolved.workspaceRoot] };
    const authoritative = { kind: "snapshot", snapshot };
    expect(shellStreamItemsFromInitialSnapshot(input)).toEqual([authoritative]);
    expect(
      shellStreamItemsFromInitialSnapshot({
        snapshot,
        resolvedRepositoryIdentityRoots: [project.workspaceRoot, resolved.workspaceRoot],
      }),
    ).toEqual([authoritative, marked]);
    expect(shellStreamItemsFromResumeSnapshot(input)).toEqual([
      {
        kind: "snapshot",
        snapshot: { ...emptyShellSnapshot, projects: [resolved] },
        resolvedRepositoryIdentityRoots: [resolved.workspaceRoot],
      },
    ]);
  });

  it.effect(
    "keeps initial/resume resolution and real changes but drops repeats, even split across frames",
    () =>
      Effect.gen(function* () {
        const repeated = {
          ...marked,
          snapshot: { ...marked.snapshot, snapshotSequence: 10, projects: [{ ...project }] },
        };
        const progressed = {
          ...repeated,
          resolvedRepositoryIdentityRoots: [project.workspaceRoot, "/workspace/b"],
        };
        const splitRepeat = {
          ...progressed,
          resolvedRepositoryIdentityRoots: ["/workspace/b"],
          snapshot: { ...progressed.snapshot, projects: [] },
        };
        const changed = {
          ...progressed,
          snapshot: { ...progressed.snapshot, projects: [{ ...project, title: "Renamed" }] },
        };
        const items = yield* Stream.make(
          initial,
          marked,
          repeated,
          progressed,
          splitRepeat,
          repeated,
          changed,
          changed,
        ).pipe(dedupeShellEnrichment, Stream.runCollect);
        expect(items).toEqual([initial, marked, progressed, changed]);
        const resumed = Stream.make(marked, repeated).pipe(dedupeShellEnrichment);
        expect(yield* Stream.runCollect(resumed)).toEqual([marked]);
        expect(yield* Stream.runCollect(resumed)).toEqual([marked]);
      }),
  );

  it.effect("keeps authoritative snapshots and invalidates metadata after project deltas", () =>
    Effect.gen(function* () {
      const removed = { kind: "project.removed" as const, projectId: project.id, sequence: 2 };
      const updated = { kind: "project.updated" as const, project, sequence: 3 };
      const withThreads = {
        ...marked,
        snapshot: { ...marked.snapshot, threads: [shellFixture({})] },
      };
      const values = [
        initial,
        initial,
        marked,
        removed,
        marked,
        updated,
        marked,
        withThreads,
        withThreads,
      ];
      expect(
        yield* Stream.fromIterable(values).pipe(dedupeShellEnrichment, Stream.runCollect),
      ).toEqual(values);
    }),
  );
});

describe("applyShellStreamWireOptions", () => {
  it.effect(
    "sends the full row when a patch cannot carry a change or the client lost the row",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("a");
        const updated = (
          sequence: number,
          thread: OrchestrationV2ThreadShell,
          location: "active" | "archive" = "active",
        ) => ({ kind: "thread.updated" as const, sequence, location, thread });
        const idle = shellFixture({ id: threadId });
        const busy = shellFixture({ id: threadId, runningSubagentCount: 2 });
        const settled = shellFixture({ id: threadId, runningSubagentCount: 0 });
        const removed = {
          kind: "thread.removed" as const,
          sequence: 5,
          location: "active" as const,
          threadId,
        };
        const patched = (sequence: number, runningSubagentCount: number) => ({
          kind: "thread.patched",
          sequence,
          location: "active",
          threadId,
          patch: { runningSubagentCount },
        });
        const full = (item: ReturnType<typeof updated>) => ({ ...item, compactShell: true });

        const sent = yield* applyShellStreamWireOptions(
          Stream.fromIterable<OrchestrationV2ShellStreamItem>([
            {
              kind: "snapshot",
              snapshot: { ...emptyShellSnapshot, snapshotSequence: 1, threads: [idle] },
            },
            updated(2, busy),
            updated(3, settled),
            updated(4, idle),
            removed,
            updated(6, idle),
            updated(7, idle, "archive"),
            updated(8, idle),
          ]),
          { compactShell: true, acceptShellDeltas: true },
        ).pipe(Stream.runCollect);

        expect(Array.from(sent).slice(1)).toEqual([
          patched(2, 2),
          patched(3, 0),
          full(updated(4, idle)),
          removed,
          full(updated(6, idle)),
          full(updated(7, idle, "archive")),
          full(updated(8, idle)),
        ]);
      }),
  );
});

describe("skipUnchangedThreadShells", () => {
  const at = (ms: number) => DateTime.makeUnsafe(Date.parse("2026-10-01T00:00:00.000Z") + ms);
  const shell = (
    id: string,
    overrides: Partial<OrchestrationV2ThreadShell> = {},
  ): OrchestrationV2ThreadShell => ({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-a"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    branch: null,
    status: "running",
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestUserMessageAt: null,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    ...overrides,
  });
  type Step =
    | { readonly advanceMs: number }
    | Exclude<
        OrchestrationV2ShellStreamItem,
        { readonly kind: "synchronized" | "snapshot-required" }
      >;
  const updated = (sequence: number, thread: OrchestrationV2ThreadShell): Step => ({
    kind: "thread.updated",
    sequence,
    location: "active",
    thread,
  });
  const run = (steps: ReadonlyArray<Step>) =>
    Stream.fromIterable(steps).pipe(
      Stream.mapEffect((step) =>
        "advanceMs" in step
          ? TestClock.adjust(Duration.millis(step.advanceMs)).pipe(Effect.as(null))
          : Effect.succeed(step),
      ),
      Stream.filter((item) => item !== null),
      skipUnchangedThreadShells,
      Stream.runCollect,
      Effect.map((items) => Array.from(items, (item) => ("sequence" in item ? item.sequence : -1))),
    );

  it.effect("sends the next update after a removal or an authoritative snapshot", () =>
    Effect.gen(function* () {
      const sent = yield* run([
        updated(1, shell("a")),
        { kind: "thread.removed", sequence: 2, location: "active", threadId: ThreadId.make("a") },
        updated(3, shell("a")),
        {
          kind: "snapshot",
          snapshot: {
            schemaVersion: 1,
            snapshotSequence: 3,
            projects: [],
            threads: [],
            archivedThreads: [],
          },
        },
        updated(4, shell("a")),
      ]);
      expect(sent).toEqual([1, 2, 3, -1, 4]);
    }),
  );

  const projected = (events: ReadonlyArray<readonly [number, string]>) =>
    coalesceShellApplicationEvents(
      events.map(([sequence, type]) =>
        toShellApplicationEvent({
          sequence,
          event: { threadId: ThreadId.make("a"), type },
        } as ApplicationStoredEvent),
      ),
    ).map((stored) =>
      "event" in stored
        ? shellStreamItemFromThreadShell({ stored, shell: shell("a", { pinnedAt: null }) })
        : updated(stored.sequence, shell("a")),
    );

  it.effect(
    "sends a repeated no-op unpin acknowledgement coalesced with later transcript chatter",
    () =>
      Effect.gen(function* () {
        const sent = yield* run([
          ...projected([[1, "turn-item.updated"]]),
          ...projected([
            [2, "thread.unpinned"],
            [3, "turn-item.updated"],
          ]),
          ...projected([[4, "turn-item.updated"]]),
        ]);
        expect(sent).toEqual([1, 3]);
      }),
  );

  it.effect(
    "emits shell updates when guestShareExpiresAt is created, extended, or revoked [control:sco-s2-guest-expiry-stream]",
    () =>
      Effect.gen(function* () {
        const subagentIds = new Set<string>();
        expect(
          shouldPublishShellApplicationEvent(
            {
              sequence: 1,
              event: { threadId: ThreadId.make("a"), type: "thread.guest-share-updated" },
            } as ApplicationStoredEvent,
            subagentIds,
          ),
        ).toBe(true);
        const sent = yield* run([
          updated(1, shell("a", { guestShareExpiresAt: null })),
          updated(2, shell("a", { guestShareExpiresAt: "2026-10-02T00:00:00.000Z" })),
          updated(3, shell("a", { guestShareExpiresAt: "2026-10-02T00:00:00.000Z" })),
          updated(4, shell("a", { guestShareExpiresAt: "2026-10-03T00:00:00.000Z" })),
          updated(5, shell("a", { guestShareExpiresAt: null })),
        ]);
        expect(sent).toEqual([1, 2, 4, 5]);
      }),
  );
});
