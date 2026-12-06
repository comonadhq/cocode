import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
  type ApplicationProjectEvent,
  type ApplicationStoredEvent,
  type OrchestrationV2DomainEvent,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";
import {
  threadCreated,
  turnEvents,
} from "../../integration/TransferBudgetV2Fixture.integration.ts";

import { makeShellChangeLog, shellReplayFromChanges } from "./ShellChangeLog.ts";
import {
  coalesceShellApplicationEvents,
  planShellResume,
  shouldPublishShellApplicationEvent,
  toShellApplicationEvent,
} from "./ShellStream.ts";

const driver = ProviderDriverKind.make("codex");
const projectTime = IsoDateTime.make("2026-06-01T00:00:00.000Z");
const sampleTurn = turnEvents(driver, 0, false);
const message = requirePresent(sampleTurn.find((event) => event.type === "message.updated"));
const tool = requirePresent(sampleTurn.find((event) => event.type === "turn-item.updated"));
const run = requirePresent(sampleTurn.find((event) => event.type === "run.updated"));
const thread = threadCreated(driver);

const store = (sequence: number, event: OrchestrationV2DomainEvent): ApplicationStoredEvent => ({
  sequence,
  event,
  commandId: event.type === "thread.pinned" ? CommandId.make(`pin:${sequence}`) : null,
});

function projectEvent(
  sequence: number,
  id: string,
  type: ApplicationProjectEvent["type"],
): ApplicationProjectEvent {
  const projectId = ProjectId.make(id);
  const record = {
    sequence,
    eventId: EventId.make(`project-change:${sequence}`),
    aggregateKind: "project" as const,
    aggregateId: projectId,
    occurredAt: projectTime,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
  };
  switch (type) {
    case "project.created":
      return {
        ...record,
        type,
        payload: {
          projectId,
          title: id,
          workspaceRoot: "/fixture",
          defaultModelSelection: null,
          scripts: [],
          createdAt: projectTime,
          updatedAt: projectTime,
        },
      };
    case "project.meta-updated":
      return {
        ...record,
        type,
        payload: { projectId, title: "Renamed project", updatedAt: projectTime },
      };
    case "project.deleted":
      return { ...record, type, payload: { projectId, deletedAt: projectTime } };
  }
}

const created = (sequence: number, id: string, subagent: boolean) => {
  const threadId = ThreadId.make(id);
  return store(
    sequence,
    threadCreated(
      driver,
      threadId,
      subagent
        ? {
            lineage: {
              rootThreadId: ThreadId.make("parent"),
              parentThreadId: ThreadId.make("parent"),
              relationshipToParent: "subagent",
            },
          }
        : {},
    ),
  );
};

function runUpdate(sequence: number, id: string) {
  const threadId = ThreadId.make(id);
  return store(sequence, { ...run, threadId, payload: { ...run.payload, threadId } });
}

const threadUpdates: ReadonlyArray<(threadId: ThreadId) => OrchestrationV2DomainEvent> = [
  (threadId) => ({ ...message, threadId, payload: { ...message.payload, threadId } }),
  (threadId) => ({ ...tool, threadId, payload: { ...tool.payload, threadId } }),
  (threadId) => ({
    ...tool,
    threadId,
    payload: {
      id: TurnItemId.make(`fixture-secret:${threadId}`),
      threadId,
      runId: run.payload.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "running",
      title: null,
      startedAt: tool.occurredAt,
      completedAt: null,
      updatedAt: tool.occurredAt,
      type: "secret_request",
      label: "Fixture secret",
      reason: "Fixture request",
      delivery: "file",
      secretStatus: "pending",
    },
  }),
  (threadId) => ({ ...run, threadId, payload: { ...run.payload, threadId } }),
  (threadId) => ({
    ...thread,
    type: "thread.pinned",
    threadId,
    payload: { ...thread.payload, id: threadId },
  }),
  (threadId) => ({
    ...thread,
    type: "thread.deleted",
    threadId,
    payload: { ...thread.payload, id: threadId },
  }),
];

function random(seed: number) {
  let state = seed;
  return (count: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % count;
  };
}

describe("shellReplayFromChanges", () => {
  it("matches replaying and coalescing the events after any cursor", () => {
    const next = random(7);
    const events: Array<ApplicationStoredEvent> = [
      created(1, "parent", false),
      created(2, "child", true),
      created(3, "archived-child", true),
      projectEvent(4, "project:a", "project.created"),
    ];
    const lateChildAt = 1_500;
    for (let sequence = 5; sequence <= 3_000; sequence++) {
      if (sequence === lateChildAt) {
        events.push(created(sequence, "late-child", true));
        continue;
      }
      if (next(20) === 0) {
        events.push(
          projectEvent(
            sequence,
            next(2) === 0 ? "project:a" : "project:b",
            next(4) === 0 ? "project.deleted" : "project.meta-updated",
          ),
        );
        continue;
      }
      const threads = ["parent", "child", "archived-child"];
      if (sequence > lateChildAt) threads.push("late-child");
      const build = requirePresent(threadUpdates[next(threadUpdates.length)]);
      events.push(
        store(sequence, build(ThreadId.make(requirePresent(threads[next(threads.length)])))),
      );
    }
    const log = makeShellChangeLog();
    log.record(events);

    for (const active of [["child"], ["child", "late-child"]]) {
      for (const afterSequence of [0, 3, 4, 100, lateChildAt - 1, lateChildAt, 2_990, 3_000]) {
        const replayedIds = new Set(active);
        const expected = coalesceShellApplicationEvents(
          events
            .filter(
              (stored) =>
                stored.sequence > afterSequence &&
                shouldPublishShellApplicationEvent(stored, replayedIds),
            )
            .map(toShellApplicationEvent),
        );
        const loggedIds = new Set(active);
        const changes = log.changesAfter(afterSequence);
        expect(changes?.throughSequence).toBe(3_000);
        expect(
          shellReplayFromChanges(requirePresent(changes).changes, afterSequence, loggedIds),
        ).toEqual(expected);
        expect(loggedIds).toEqual(replayedIds);
      }
    }
  });
});

describe("planShellResume", () => {
  const plan = (
    log: ReturnType<typeof makeShellChangeLog>,
    after: number,
    head: number,
    rawPayloadBytes = 0,
  ) =>
    planShellResume(
      {
        prunedThroughSequence: Effect.succeed(0),
        getReplayStats: () => Effect.succeed({ eventCount: head - after, rawPayloadBytes }),
        shellChangesAfter: (afterSequence) => Effect.sync(() => log.changesAfter(afterSequence)),
      },
      after,
      head,
    );

  it.effect(
    "[control:post-140-shell-long-gap] replays changed rows across a long gap with few keys",
    () =>
      Effect.gen(function* () {
        const log = makeShellChangeLog();
        const threadIds = Array.from({ length: 45 }, (_, index) =>
          index < 38 ? `child:${index}` : `thread:${index}`,
        );
        log.record(threadIds.map((threadId, index) => created(index + 1, threadId, index < 38)));
        const cursor = threadIds.length;
        const next = random(11);
        const events: Array<ApplicationStoredEvent> = [];
        for (let sequence = cursor + 1; sequence <= cursor + 66_998; sequence++) {
          const build = requirePresent(threadUpdates[next(threadUpdates.length)]);
          events.push(
            store(
              sequence,
              build(ThreadId.make(requirePresent(threadIds[next(threadIds.length)]))),
            ),
          );
        }
        log.record(events);
        const head = cursor + 66_998;

        const resume = yield* plan(log, cursor, head);
        expect(resume.kind).toBe("changes");
        if (resume.kind !== "changes") return;
        expect(resume.throughSequence).toBe(head);
        expect(resume.changes).toHaveLength(45);

        expect((yield* plan(log, head - 1_000, head)).kind).toBe("events");
      }),
  );

  it.effect(
    "[control:post-140-shell-fallback] takes a snapshot when the log cannot vouch for the cursor",
    () =>
      Effect.gen(function* () {
        const log = makeShellChangeLog(1_000);
        const overBudget = (after: number, head: number) =>
          plan(log, after, head, Number.MAX_SAFE_INTEGER).pipe(Effect.map((resume) => resume.kind));
        expect(yield* overBudget(0, 10)).toBe("snapshot");

        log.record(
          Array.from({ length: 1_001 }, (_, index) => runUpdate(index + 1, `thread:${index}`)),
        );
        expect(yield* overBudget(0, 1_001)).toBe("snapshot");
        expect(yield* overBudget(1, 1_001)).toBe("changes");
        expect(yield* overBudget(1, 1_002)).toBe("snapshot");

        log.record([runUpdate(1_003, "thread:0")]);
        expect(yield* overBudget(1_001, 1_003)).toBe("snapshot");
        expect(yield* overBudget(1_002, 1_003)).toBe("changes");
        log.record([runUpdate(1_003, "thread:1")]);
        expect(yield* overBudget(1_002, 1_003)).toBe("snapshot");

        expect(yield* overBudget(1_004, 1_010)).toBe("snapshot");
      }),
  );
});
