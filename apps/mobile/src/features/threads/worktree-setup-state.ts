import {
  WORKTREE_SETUP_STAGE_ORDER,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStage,
} from "@cocode/contracts";
import { worktreeSetupAgentStarted } from "@cocode/client-runtime/worktree-setup";
import * as DateTime from "effect/DateTime";
import type { ThreadFeedRow } from "./pending-thread-feed";

export type WorktreePreparationMode = "new" | "reuse";

const pendingStages = WORKTREE_SETUP_STAGE_ORDER.filter(
  (id) => id !== "agent",
).map<WorktreeSetupStage>((id) => ({
  id,
  status: "pending",
  startedAt: null,
  endedAt: null,
  percent: null,
  detail: null,
  tail: [],
}));
const reusedWorktreeStages = pendingStages.filter(({ id }) => id === "setup-script");

export function preparingWorktreeStages(
  mode: WorktreePreparationMode,
): ReadonlyArray<WorktreeSetupStage> {
  return mode === "reuse" ? reusedWorktreeStages : pendingStages;
}

/** A subscription can close or replay an older value during the setup handoff. */
export function resolveWorktreeSetupSnapshot(
  threadId: ThreadId | null,
  latest: WorktreeSetupSnapshot | null | undefined,
  held: WorktreeSetupSnapshot | null,
): WorktreeSetupSnapshot | null {
  const current = latest?.threadId === threadId ? latest : null;
  const previous = held?.threadId === threadId ? held : null;
  if (current === null || previous === null) return current ?? previous;
  const startedLater = Date.parse(current.startedAt) - Date.parse(previous.startedAt);
  return startedLater > 0 || (startedLater === 0 && current.sequence >= previous.sequence)
    ? current
    : previous;
}

type WorktreeSetupRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "threadId"
  | "userMessageId"
  | "ordinal"
  | "startedAt"
  | "requestedAt"
  | "workspacePreparation"
>;

export function resolveWorktreeSetupLaunchRun(
  snapshot: WorktreeSetupSnapshot | null,
  runs: ReadonlyArray<WorktreeSetupRun>,
): WorktreeSetupRun | null {
  if (snapshot === null) return null;
  const startedAt = Date.parse(snapshot.startedAt);
  let launchRun: WorktreeSetupRun | null = null;
  for (const run of runs) {
    if (
      run.threadId === snapshot.threadId &&
      run.workspacePreparation?.type === "worktree" &&
      DateTime.toEpochMillis(run.requestedAt) <= startedAt &&
      (launchRun === null || run.ordinal > launchRun.ordinal)
    ) {
      launchRun = run;
    }
  }
  return launchRun;
}

export type WorktreeSetupPlacement =
  | { readonly kind: "card" | "background" | "summary" | "none" }
  | { readonly kind: "fold"; readonly rowId: string };

export function resolveWorktreeSetupPlacement(
  snapshot: WorktreeSetupSnapshot,
  turnStarted: boolean,
  launchRunId: RunId | null,
  rows: ReadonlyArray<ThreadFeedRow>,
): WorktreeSetupPlacement {
  if (!turnStarted || !worktreeSetupAgentStarted(snapshot)) return { kind: "card" };
  if (snapshot.phase === "running") {
    const fold = rows.find(
      (row) =>
        row.type === "run-fold" && row.runId === launchRunId && row.workingSince !== undefined,
    );
    return fold ? { kind: "fold", rowId: fold.id } : { kind: "background" };
  }
  return snapshot.phase === "failed" ||
    snapshot.phase === "cancelled" ||
    snapshot.stages.some((stage) => stage.id === "setup-script" && stage.status === "failed")
    ? { kind: "summary" }
    : { kind: "none" };
}
