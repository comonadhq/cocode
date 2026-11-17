import type {
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
} from "@cocode/contracts";

function promptWasNotSent(attempt: OrchestrationV2RunAttempt): boolean {
  return attempt.startedAt === null || attempt.promptRefused === true;
}

export type ManualContinuationSource =
  | { readonly kind: "unsent"; readonly run: OrchestrationV2Run }
  | {
      readonly kind: "accepted" | "unknown";
      readonly run: OrchestrationV2Run;
      readonly attempt?: OrchestrationV2RunAttempt;
    };

export function manualContinuationSource(
  run: OrchestrationV2Run | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
): ManualContinuationSource | undefined {
  let sourceId = run?.manualContinuationOfRunId;
  if (sourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const acceptedAttempts = new Set(projection.providerTurns.map((turn) => turn.runAttemptId));
  const attemptsByRun = Map.groupBy(projection.attempts, (attempt) => attempt.runId);
  const visited = new Set<OrchestrationV2Run["id"]>();
  while (sourceId !== undefined && !visited.has(sourceId)) {
    visited.add(sourceId);
    const source = runs.get(sourceId);
    if (source === undefined) return undefined;
    const attempts = (attemptsByRun.get(sourceId) ?? []).toSorted(
      (left, right) => right.attemptOrdinal - left.attemptOrdinal,
    );
    const replacement = attempts.find((attempt) => attempt.reason === "steering_restart");
    const currentPromptAttempts = attempts.filter(
      (attempt) => attempt.attemptOrdinal >= (replacement?.attemptOrdinal ?? 0),
    );
    const accepted = currentPromptAttempts.find(
      (attempt) => attempt.providerTurnId !== null || acceptedAttempts.has(attempt.id),
    );
    if (accepted !== undefined) return { kind: "accepted", run: source, attempt: accepted };
    const unknown = currentPromptAttempts.find((attempt) => !promptWasNotSent(attempt));
    if (unknown !== undefined) return { kind: "unknown", run: source, attempt: unknown };
    if (attempts.length === 0 && source.startedAt !== null) return { kind: "unknown", run: source };
    if (source.manualContinuationOfRunId === undefined || replacement !== undefined) {
      return { kind: "unsent", run: source };
    }
    sourceId = source.manualContinuationOfRunId;
  }
  return undefined;
}
