import {
  WORKTREE_SETUP_STAGE_ORDER,
  type ThreadId,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStage,
} from "@cocode/contracts";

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
  return current && (!previous || current.sequence >= previous.sequence) ? current : previous;
}
