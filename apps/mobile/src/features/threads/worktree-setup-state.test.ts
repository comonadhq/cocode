import { MessageId, RunId, ThreadId, type WorktreeSetupSnapshot } from "@cocode/contracts";
import { resolveVisibleWorktreeSetup } from "@cocode/client-runtime/worktree-setup";
import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import type { ThreadFeedRow } from "./pending-thread-feed";
import {
  preparingWorktreeStages,
  resolveWorktreeSetupLaunchRun,
  resolveWorktreeSetupPlacement,
  resolveWorktreeSetupSnapshot,
} from "./worktree-setup-state";

const threadId = ThreadId.make("setup-thread");
const running: WorktreeSetupSnapshot = {
  threadId,
  sequence: 1,
  phase: "running",
  startedAt: "2026-09-17T00:00:00.000Z",
  endedAt: null,
  branch: "feature",
  baseRef: "main",
  worktreePath: null,
  setupScript: null,
  stages: [],
  error: null,
};

describe("mobile worktree setup handoff", () => {
  it("holds the visible rows of the first new or reused worktree snapshot", () => {
    expect(preparingWorktreeStages("new").map((stage) => stage.id)).toEqual([
      "fetch",
      "checkout",
      "submodules",
      "setup-script",
    ]);
    expect(preparingWorktreeStages("reuse").map((stage) => stage.id)).toEqual(["setup-script"]);
  });

  it("keeps the setup identity after its card retires so the working header can take over", () => {
    const done = { ...running, phase: "done" as const, sequence: 2 };
    const held = resolveWorktreeSetupSnapshot(threadId, done, running);
    expect(held).toBe(done);
    expect(
      resolveVisibleWorktreeSetup({
        live: held,
        recorded: null,
        runs: [],
        followUpSent: false,
      }),
    ).toBe(done);
    expect(
      resolveVisibleWorktreeSetup({
        live: held,
        recorded: null,
        runs: [{ startedAt: DateTime.makeUnsafe(running.startedAt) }],
        followUpSent: false,
      }),
    ).toBeNull();
    const afterFirstMessageEdit = {
      live: held,
      recorded: null,
      followUpSent: false,
      runs: [{ startedAt: DateTime.makeUnsafe(running.startedAt) }, { startedAt: null }],
    };
    expect(resolveVisibleWorktreeSetup(afterFirstMessageEdit)).toBeNull();
    expect(resolveWorktreeSetupSnapshot(threadId, undefined, held)).toBe(done);
  });

  it.each(["failed", "cancelled"] as const)(
    "retains %s details after the stream closes",
    (phase) => {
      const settled = { ...running, phase, sequence: 3 };
      const held = resolveWorktreeSetupSnapshot(threadId, settled, running);
      expect(resolveWorktreeSetupSnapshot(threadId, null, held)).toBe(settled);
      expect(resolveWorktreeSetupSnapshot(threadId, running, held)).toBe(settled);
      expect(
        resolveVisibleWorktreeSetup({
          live: held,
          recorded: null,
          runs: [],
          followUpSent: false,
        }),
      ).toBe(settled);
      expect(
        resolveVisibleWorktreeSetup({
          live: held,
          recorded: null,
          runs: [],
          followUpSent: true,
        }),
      ).toBeNull();
    },
  );

  it("does not carry a previous thread's progress across navigation", () => {
    const otherId = ThreadId.make("other-thread");
    expect(resolveWorktreeSetupSnapshot(otherId, running, running)).toBeNull();
    const other = { ...running, threadId: otherId };
    expect(resolveWorktreeSetupSnapshot(otherId, other, running)).toBe(other);
  });

  it("[control:native-setup-placement] moves to its own fold and later shows one failure action", () => {
    const runId = RunId.make("launch");
    const followUpRunId = RunId.make("follow-up");
    const run = {
      id: runId,
      threadId,
      userMessageId: MessageId.make("launch-message"),
      ordinal: 1,
      startedAt: DateTime.makeUnsafe("2026-09-17T00:00:01.000Z"),
      requestedAt: DateTime.makeUnsafe(running.startedAt),
      workspacePreparation: { type: "worktree" as const, baseRef: "main" },
    };
    const later = {
      ...run,
      id: followUpRunId,
      ordinal: 2,
      requestedAt: DateTime.makeUnsafe("2026-09-17T00:01:00.000Z"),
    };
    const other = { ...run, ordinal: 3, threadId: ThreadId.make("elsewhere") };
    expect(resolveWorktreeSetupLaunchRun(running, [later, other, run])).toBe(run);
    const stage = {
      startedAt: running.startedAt,
      endedAt: null,
      percent: null,
      detail: null,
      tail: [],
    };
    const handedOff: WorktreeSetupSnapshot = {
      ...running,
      stages: [
        { ...stage, id: "setup-script", status: "running" },
        { ...stage, id: "agent", status: "done" },
      ],
    };
    const fold = (runId: RunId): ThreadFeedRow => ({
      id: `run-fold:${runId}`,
      type: "run-fold",
      runId,
      createdAt: running.startedAt,
      workingSince: running.startedAt,
      expanded: false,
      label: "Working",
    });
    const launch = fold(runId);
    const followUp = fold(followUpRunId);
    expect(resolveWorktreeSetupPlacement(handedOff, false, runId, [launch])).toEqual({
      kind: "card",
    });
    expect(resolveWorktreeSetupPlacement(handedOff, true, runId, [followUp, launch])).toEqual({
      kind: "fold",
      rowId: launch.id,
    });
    expect(resolveWorktreeSetupPlacement(handedOff, true, runId, [followUp])).toEqual({
      kind: "background",
    });
    const ended = { ...handedOff, phase: "done" as const };
    expect(resolveWorktreeSetupPlacement(ended, true, runId, [launch])).toEqual({ kind: "none" });
    const failed: WorktreeSetupSnapshot = {
      ...ended,
      stages: ended.stages.map((entry) =>
        entry.id === "setup-script" ? { ...entry, status: "failed" } : entry,
      ),
    };
    expect(resolveWorktreeSetupPlacement(failed, true, runId, [launch])).toEqual({
      kind: "summary",
    });
  });

  it("replaces the finished attempt if its retry starts after the sequence resets", () => {
    const first = { ...running, phase: "failed" as const, sequence: 22 };
    const retry = { ...running, startedAt: "2026-09-17T00:04:00.000Z", sequence: 0 };
    expect(resolveWorktreeSetupSnapshot(threadId, retry, first)).toBe(retry);
    expect(resolveWorktreeSetupSnapshot(threadId, first, retry)).toBe(retry);
  });
});
