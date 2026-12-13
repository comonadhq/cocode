import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  NodeId,
  OrchestrationV2DomainEvent,
  ProjectId,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2Run,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as Schema from "effect/Schema";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  backgroundCompactionApplyReason,
  backgroundCompactionMatches,
  invalidatesBackgroundCompaction,
  providerThreadUsageByRun,
  shouldPrepareBackgroundCompaction,
  type BackgroundCompactionSource,
  type PreparedBackgroundCompaction,
} from "./BackgroundCompaction.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";

const now = DateTime.makeUnsafe(Date.parse("2026-12-10T12:00:00.000Z"));
const threadId = ThreadId.make("thread-bg");
const instanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("provider-thread-bg");
const modelSelection = { instanceId, model: "claude-haiku-4-5" };
const nodeId = NodeId.make("node-bg");

const source: BackgroundCompactionSource = {
  appThreadId: threadId,
  providerThreadId,
  providerSessionId: ProviderSessionId.make("provider-session-bg"),
  providerInstanceId: instanceId,
  sourceNativeThreadId: "native-source",
  modelSelection,
  requiresUnpinnedHead: true,
  usedTokensAtCut: 45_000,
};
const compaction: PreparedBackgroundCompaction = {
  ...source,
  prepared: {
    nativeThreadId: "native-copy",
    sourceNativeThreadId: "native-source",
    cutPoint: "cut-uuid",
    afterTokenCount: 8_000,
  },
};

const providerThread: OrchestrationV2ProviderThread = {
  id: providerThreadId,
  driver: ProviderDriverKind.make("claudeAgent"),
  providerInstanceId: instanceId,
  providerSessionId: source.providerSessionId,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: {
    driver: ProviderDriverKind.make("claudeAgent"),
    nativeId: "native-source",
    strength: "strong",
  },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 2,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  createdAt: now,
  updatedAt: now,
};

const run = (ordinal: number, overrides: Partial<OrchestrationV2Run> = {}): OrchestrationV2Run => ({
  id: RunId.make(`run-${ordinal}`),
  threadId,
  ordinal,
  providerInstanceId: instanceId,
  modelSelection,
  providerThreadId,
  userMessageId: MessageId.make(`message-${ordinal}`),
  rootNodeId: nodeId,
  activeAttemptId: RunAttemptId.make(`attempt-${ordinal}`),
  status: "completed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
  ...overrides,
});

const usage = (usedTokens: number, minute: number): OrchestrationV2ProviderTurnTokenUsage => ({
  usedTokens,
  maxTokens: 200_000,
  autoCompactThreshold: 67_000,
  updatedAt: `2026-12-10T12:${String(minute).padStart(2, "0")}:00.000Z`,
});

const thread = {
  id: threadId,
  projectId: ProjectId.make("project-bg"),
  modelSelection,
  providerInstanceId: instanceId,
  title: "Thread",
  createdBy: "user",
  creationSource: "web",
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: providerThreadId,
  lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};
const session = {
  id: source.providerSessionId,
  driver: providerThread.driver,
  providerInstanceId: instanceId,
  cwd: "/workspace",
  model: modelSelection.model,
  capabilities: ClaudeProviderCapabilitiesV2,
  createdAt: now,
  updatedAt: now,
  lastError: null,
};
const decodeEvent = Schema.decodeUnknownSync(OrchestrationV2DomainEvent);
const event = (
  type: OrchestrationV2DomainEvent["type"],
  payload: unknown,
  eventThreadId = threadId,
): OrchestrationV2DomainEvent =>
  decodeEvent({
    id: EventId.make(`event-${type}`),
    type,
    threadId: eventThreadId,
    occurredAt: now,
    payload,
  });

const compactionItem: OrchestrationV2TurnItem = {
  id: TurnItemId.make("item-compaction"),
  threadId,
  runId: RunId.make("run-2"),
  nodeId,
  providerThreadId,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "running",
  title: "Compacting context",
  startedAt: now,
  completedAt: null,
  updatedAt: now,
  type: "compaction",
  driver: ProviderDriverKind.make("claudeAgent"),
};
it("only starts with a known compaction point and at least 65 percent usage", () => {
  const { autoCompactThreshold: _point, ...usageWithoutPoint } = usage(43550, 1);
  expect(shouldPrepareBackgroundCompaction(usage(43549, 1))).toBe(false);
  expect(shouldPrepareBackgroundCompaction(usage(43550, 1))).toBe(true);
  expect(shouldPrepareBackgroundCompaction(usageWithoutPoint)).toBe(false);
  expect(shouldPrepareBackgroundCompaction(usageWithoutPoint, 67000)).toBe(true);
});
describe("invalidatesBackgroundCompaction", () => {
  it("drops the compaction once the session moves on", () => {
    const otherNative = {
      ...providerThread,
      nativeThreadRef: {
        ...requirePresent(providerThread.nativeThreadRef),
        nativeId: "native-recovered",
      },
    };
    const rewound = {
      ...providerThread,
      nativeConversationHeadRef: {
        ...requirePresent(providerThread.nativeThreadRef),
        nativeId: "earlier-head",
      },
    };
    const otherModel = { ...modelSelection, model: "claude-sonnet-4-6" };
    const moved = [
      event("provider-thread.updated", otherNative),
      event("provider-thread.updated", rewound),
      event("turn-item.updated", compactionItem),
      event("run.created", run(3, { modelSelection: otherModel })),
      event(
        "run.created",
        run(3, { providerThreadId: ProviderThreadId.make("provider-thread-codex") }),
      ),
      event("thread.model-selection-updated", { ...thread, modelSelection: otherModel }),
      event("thread.provider-switched", thread),
      event("thread.archived", thread),
      event("thread.deleted", thread),
      event("provider-session.detached", {
        providerSessionId: source.providerSessionId,
        detachedAt: now,
      }),
      event("provider-session.updated", { ...session, status: "stopped" }),
      event("provider-session.updated", { ...session, status: "error" }),
      event("run.updated", run(2, { status: "interrupted" })),
    ];
    for (const movedOn of moved) {
      expect(invalidatesBackgroundCompaction(source, movedOn), movedOn.type).toBe(true);
      if (
        movedOn.type === "provider-session.detached" ||
        movedOn.type === "provider-session.updated"
      ) {
        const start = { appThreadId: threadId, providerThreadId };
        expect(invalidatesBackgroundCompaction(start, movedOn)).toBe(true);
        const other = { ...movedOn, threadId: ThreadId.make("other-thread") };
        expect(invalidatesBackgroundCompaction(start, other)).toBe(false);
        expect(invalidatesBackgroundCompaction(source, other)).toBe(false);
      }
    }
    const unchanged = [
      event("provider-thread.updated", { ...providerThread, status: "active" }),
      event("run.created", run(3)),
      event("thread.model-selection-updated", { ...thread, modelSelection }),
      event("turn-item.updated", {
        ...compactionItem,
        providerThreadId: ProviderThreadId.make("other"),
      }),
      event("thread.archived", thread, ThreadId.make("other-thread")),
      event("provider-session.detached", {
        providerSessionId: ProviderSessionId.make("other-session"),
        detachedAt: now,
      }),
      event("provider-session.updated", { ...session, status: "running" }),
      event("run.updated", run(2, { status: "completed" })),
      event(
        "run.updated",
        run(2, { status: "interrupted", providerThreadId: ProviderThreadId.make("other") }),
      ),
    ];
    for (const kept of unchanged) {
      expect(invalidatesBackgroundCompaction(source, kept), kept.type).toBe(false);
    }
  });
});

describe("backgroundCompactionMatches", () => {
  it("needs the same native session, no pinned head, and the same selection", () => {
    const current = { providerThread, run: run(3) };
    expect(backgroundCompactionMatches(source, current)).toBe(true);
    expect(
      backgroundCompactionMatches(source, {
        ...current,
        run: run(3, { modelSelection: { ...modelSelection, model: "claude-sonnet-4-6" } }),
      }),
    ).toBe(false);
    expect(
      backgroundCompactionMatches(source, {
        ...current,
        providerThread: {
          ...providerThread,
          nativeConversationHeadRef: {
            ...requirePresent(providerThread.nativeThreadRef),
            nativeId: "head",
          },
        },
      }),
    ).toBe(false);
    expect(
      backgroundCompactionMatches(source, {
        ...current,
        providerThread: {
          ...providerThread,
          nativeThreadRef: {
            ...requirePresent(providerThread.nativeThreadRef),
            nativeId: "native-copy",
          },
        },
      }),
    ).toBe(false);
  });
});

describe("backgroundCompactionApplyReason", () => {
  it("applies to a compaction run, and to another run only when the next growth reaches the point", () => {
    const growing = [usage(40_000, 1), usage(50_000, 2)];
    const due = [usage(50_000, 1), usage(60_000, 2)];
    const withoutPoint = due.map(({ autoCompactThreshold: _point, ...rest }) => rest);
    const reason = (
      message: "normal" | "compaction" | "other_slash",
      usageByRun: typeof growing,
      sessionThreshold?: number,
    ) => backgroundCompactionApplyReason({ compaction, message, usageByRun, sessionThreshold });

    expect(reason("compaction", growing)).toBe("compaction_command");
    expect(reason("normal", growing)).toBeNull();
    expect(reason("normal", due)).toBe("compaction_due");
    expect(reason("normal", withoutPoint)).toBeNull();
    expect(reason("compaction", withoutPoint)).toBeNull();
    expect(reason("other_slash", due)).toBeNull();
    expect(reason("normal", withoutPoint, 67_000)).toBe("compaction_due");
    expect(reason("normal", [usage(66_000, 2)])).toBeNull();
  });

  it("counts the whole tail from the cut, including tool calls already in flight", () => {
    const reason = (afterTokenCount: number, tokensAtCut = compaction.usedTokensAtCut) =>
      backgroundCompactionApplyReason({
        compaction: {
          ...compaction,
          prepared: { ...compaction.prepared, afterTokenCount, tokensAtCut },
        },
        message: "compaction",
        usageByRun: [usage(60_000, 2)],
      });
    expect(reason(8_000)).toBe("compaction_command");
    expect(reason(55_000)).toBe("does_not_fit");
    expect(reason(8_000, 1_000)).toBe("does_not_fit");
  });
});

describe("providerThreadUsageByRun", () => {
  it("takes each earlier run's last usage on the provider thread", () => {
    const turn = (
      id: string,
      attempt: string,
      tokenUsage: OrchestrationV2ProviderTurnTokenUsage,
      onThread = providerThreadId,
    ) => ({
      id: ProviderTurnId.make(id),
      providerThreadId: onThread,
      nodeId,
      runAttemptId: RunAttemptId.make(attempt),
      nativeTurnRef: null,
      ordinal: 1,
      status: "completed" as const,
      startedAt: now,
      completedAt: now,
      tokenUsage,
    });
    const runs = [run(1), run(2), run(3, { status: "starting" })];
    const attempts = runs.map((source) => ({
      id: requirePresent(source.activeAttemptId),
      runId: source.id,
      attemptOrdinal: 1,
      rootNodeId: nodeId,
      providerInstanceId: instanceId,
      providerThreadId,
      providerTurnId: null,
      reason: "initial" as const,
      status: "completed" as const,
      startedAt: now,
      completedAt: now,
    }));
    expect(
      providerThreadUsageByRun(
        {
          runs,
          attempts,
          providerTurns: [
            turn("t1", "attempt-1", usage(30_000, 1)),
            turn("t2a", "attempt-2", usage(40_000, 2)),
            turn("t2b", "attempt-2", usage(45_000, 3)),
            turn("other", "attempt-2", usage(1_000, 4), ProviderThreadId.make("other")),
            turn("cocode", "attempt-3", usage(46_000, 5)),
          ],
          turnItems: [],
        },
        providerThreadId,
        3,
      ).map((entry) => entry.usedTokens),
    ).toEqual([30_000, 45_000]);

    const history = [run(1), run(2, { status: "rolled_back" }), run(3), run(4)];
    const historyAttempts = history.map((source) => ({
      id: requirePresent(source.activeAttemptId),
      runId: source.id,
      attemptOrdinal: 1,
      rootNodeId: nodeId,
      providerInstanceId: instanceId,
      providerThreadId,
      providerTurnId: null,
      reason: "initial" as const,
      status: "completed" as const,
      startedAt: now,
      completedAt: now,
    }));
    const historyTurns = [
      turn("h1", "attempt-1", usage(40_000, 1)),
      turn("h2", "attempt-2", usage(80_000, 2)),
      turn("h3", "attempt-3", usage(50_000, 3)),
    ];
    const used = (turnItems: ReadonlyArray<OrchestrationV2TurnItem>) =>
      providerThreadUsageByRun(
        { runs: history, attempts: historyAttempts, providerTurns: historyTurns, turnItems },
        providerThreadId,
        4,
      ).map((entry) => entry.usedTokens);
    expect(used([])).toEqual([40_000, 50_000]);
    expect(
      used([
        {
          ...compactionItem,
          type: "compaction",
          status: "completed",
          runId: RunId.make("run-3"),
          providerThreadId,
        },
      ]),
    ).toEqual([50_000]);
    expect(
      used([
        {
          ...compactionItem,
          type: "compaction",
          status: "cancelled",
          runId: RunId.make("run-3"),
          providerThreadId,
        },
        {
          ...compactionItem,
          type: "compaction",
          status: "completed",
          runId: RunId.make("run-2"),
          providerThreadId,
        },
      ]),
    ).toEqual([40_000, 50_000]);
  });
});

describe("BackgroundCompactions", () => {
  it.effect.each(["disabled", "unsupported", "cancelled"] as const)(
    "stops preparation when background compaction is %s",
    (scenario) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const drained = yield* Deferred.make<void>();
        const active = run(1, { status: "running", completedAt: null });
        const { autoCompactThreshold: _threshold, ...tokenUsage } = usage(50000, 1);
        const running = {
          ...event("provider-turn.updated", {
            id: ProviderTurnId.make("turn"),
            providerThreadId,
            nodeId,
            runAttemptId: active.activeAttemptId,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running",
            startedAt: now,
            completedAt: null,
            tokenUsage,
          }),
          runId: active.id,
        };
        const cancellation = event("run.updated", {
          ...active,
          status: "cancelled",
          completedAt: now,
        });
        const actions: string[] = [];
        const unexpected = () => Effect.die("Unexpected provider action");
        const created = event("thread.created", thread);
        if (created.type !== "thread.created") return yield* Effect.die("Missing thread");
        const records = {
          ...ProjectionStore.emptyProjection(created),
          providerThreads: [providerThread],
        };
        const dependencies = Layer.mergeAll(
          BackgroundCompactionService.layer,
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make(running).pipe(
              Stream.concat(
                Stream.fromEffect(
                  (scenario === "cancelled" ? Deferred.await(started) : Effect.void).pipe(
                    Effect.as(cancellation),
                  ),
                ),
              ),
              Stream.ensuring(Deferred.succeed(drained, undefined)),
            ),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRun: () => Effect.succeed(active),
            getThreadRecords: () => Effect.succeed(records),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: () =>
              Effect.sync(() => {
                actions.push("session");
                return {
                  driver: providerThread.driver,
                  instanceId,
                  providerSessionId: source.providerSessionId,
                  providerSession: { ...session, status: "running" as const },
                  events: Stream.empty,
                  ensureThread: unexpected,
                  resumeThread: unexpected,
                  startTurn: unexpected,
                  steerTurn: unexpected,
                  interruptTurn: unexpected,
                  respondToRuntimeRequest: unexpected,
                  readThreadSnapshot: unexpected,
                  rollbackThread: unexpected,
                  forkThread: unexpected,
                  ...(scenario === "unsupported"
                    ? {}
                    : {
                        compactionThreshold: () => Effect.succeed(67000),
                        prepareCompaction: () =>
                          Effect.gen(function* () {
                            actions.push("prepare");
                            yield* Deferred.succeed(started, undefined);
                            return yield* Effect.never;
                          }).pipe(
                            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
                          ),
                      }),
                };
              }).pipe(Effect.asSome),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              backgroundCompactionEnabled: scenario !== "disabled",
            }),
            streamChanges: Stream.empty,
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* BackgroundCompactionService.make;
          const registry = yield* BackgroundCompactionService.BackgroundCompactions;
          yield* service.start();
          yield* Deferred.await(drained);
          if (scenario === "cancelled") yield* Deferred.await(interrupted);
          expect(yield* registry.has(providerThreadId)).toBe(false);
        }).pipe(Effect.provide(dependencies));
        expect(actions).toEqual(
          scenario === "disabled"
            ? []
            : scenario === "unsupported"
              ? ["session"]
              : ["session", "session", "prepare"],
        );
      }),
  );

  it.effect(
    "[control:sync-compact-cancel] drops a preparation when a user sends more work and never restores it after restart",
    () =>
      Effect.gen(function* () {
        const first = yield* BackgroundCompactionService.BackgroundCompactions.pipe(
          Effect.provide(BackgroundCompactionService.layer),
        );
        const next = yield* BackgroundCompactionService.BackgroundCompactions.pipe(
          Effect.provide(BackgroundCompactionService.layer),
        );
        const start = { appThreadId: threadId, providerThreadId };
        expect(yield* first.reserve(start)).toBe(true);
        expect(yield* first.begin(start, source)).toBe(true);
        const message = event("message.updated", {
          id: MessageId.make("new"),
          threadId,
          runId: RunId.make("run-3"),
          nodeId,
          role: "user",
          text: "follow up",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        });
        yield* first.dropWhere((candidate, state) =>
          invalidatesBackgroundCompaction(candidate, message, state),
        );
        expect(yield* first.finish(source, compaction.prepared, {})).toBe(false);
        expect(yield* first.ready(providerThreadId)).toBeUndefined();
        expect(yield* first.reserve(start)).toBe(true);
        expect(yield* first.begin(start, source)).toBe(true);
        expect(yield* first.finish(source, compaction.prepared, {})).toBe(true);
        expect(yield* next.ready(providerThreadId)).toBeUndefined();
        expect(yield* next.finish(source, compaction.prepared, {})).toBe(false);
      }),
  );
  const start = { appThreadId: threadId, providerThreadId };
  it.effect("never revives a compaction dropped while it was being prepared", () =>
    Effect.gen(function* () {
      const compactions = yield* BackgroundCompactionService.BackgroundCompactions;
      expect(yield* compactions.reserve(start)).toBe(true);
      expect(yield* compactions.reserve({ ...start })).toBe(false);
      yield* compactions.dropWhere((candidate) =>
        invalidatesBackgroundCompaction(
          candidate,
          event("provider-thread.updated", providerThread),
        ),
      );
      expect(yield* compactions.begin(start, source)).toBe(false);

      expect(yield* compactions.reserve(start)).toBe(true);
      expect(yield* compactions.begin(start, source)).toBe(true);
      yield* compactions.dropWhere((candidate) => candidate.providerThreadId === providerThreadId);
      expect(yield* compactions.finish(source, compaction.prepared, {})).toBe(false);
      expect(yield* compactions.has(providerThreadId)).toBe(false);

      expect(yield* compactions.reserve(start)).toBe(true);
      expect(yield* compactions.begin(start, source)).toBe(true);
      yield* compactions.finish(source, { ...compaction.prepared, isInstalled: () => false }, {});
      expect(yield* compactions.has(providerThreadId)).toBe(false);
      expect(yield* compactions.reserve(start)).toBe(true);
    }).pipe(Effect.provide(BackgroundCompactionService.layer)),
  );

  it.effect("never commits a compaction dropped while it was being applied", () =>
    Effect.gen(function* () {
      const compactions = yield* BackgroundCompactionService.BackgroundCompactions;
      const ready = () =>
        Effect.gen(function* () {
          expect(yield* compactions.reserve(start)).toBe(true);
          expect(yield* compactions.begin(start, source)).toBe(true);
          expect(yield* compactions.finish(source, compaction.prepared, {})).toBe(true);
          return requirePresent(yield* compactions.ready(providerThreadId));
        });
      const kept = yield* ready();
      expect(yield* compactions.take(kept)).toBe(true);
      expect(yield* compactions.has(providerThreadId)).toBe(true);
      expect(yield* compactions.release(kept)).toBe(true);

      const invalidated = yield* ready();
      expect(yield* compactions.take(invalidated)).toBe(true);
      yield* compactions.dropWhere(() => true);
      expect(yield* compactions.reserve(start)).toBe(true);
      expect(yield* compactions.release(invalidated)).toBe(false);
    }).pipe(Effect.provide(BackgroundCompactionService.layer)),
  );
});
