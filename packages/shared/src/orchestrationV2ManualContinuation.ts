import {
  isDeliveredProviderTurn,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
} from "@cocode/contracts/orchestrationV2";

type StartedPrompt = {
  readonly kind: "accepted" | "unknown";
  readonly attempt?: OrchestrationV2RunAttempt;
};

function attemptPromptDelivery(
  attempt: OrchestrationV2RunAttempt,
  acceptedAttemptIds: ReadonlySet<OrchestrationV2ProviderTurn["runAttemptId"]>,
): "accepted" | "unknown" | "unsent" {
  if (attempt.providerTurnId !== null || acceptedAttemptIds.has(attempt.id)) return "accepted";
  return attempt.startedAt === null || attempt.promptRefused === true ? "unsent" : "unknown";
}

function currentPromptDelivery(
  source: OrchestrationV2Run,
  attempts: ReadonlyArray<OrchestrationV2RunAttempt>,
  acceptedAttemptIds: ReadonlySet<OrchestrationV2ProviderTurn["runAttemptId"]>,
): StartedPrompt | { readonly kind: "unsent"; readonly steeringReplacement: boolean } {
  const newestFirst = [...attempts].sort(
    (left, right) => right.attemptOrdinal - left.attemptOrdinal,
  );
  const replacement = newestFirst.find((attempt) => attempt.reason === "steering_restart");
  const currentAttempts = newestFirst.filter(
    (attempt) => attempt.attemptOrdinal >= (replacement?.attemptOrdinal ?? 0),
  );
  const accepted = currentAttempts.find(
    (attempt) => attemptPromptDelivery(attempt, acceptedAttemptIds) === "accepted",
  );
  if (accepted !== undefined) return { kind: "accepted", attempt: accepted };
  const unknown = currentAttempts.find(
    (attempt) => attemptPromptDelivery(attempt, acceptedAttemptIds) === "unknown",
  );
  if (unknown !== undefined) return { kind: "unknown", attempt: unknown };
  if (
    attempts.length === 0 &&
    source.activeAttemptId !== null &&
    acceptedAttemptIds.has(source.activeAttemptId)
  ) {
    return { kind: "accepted" };
  }
  if (attempts.length === 0 && source.startedAt !== null) return { kind: "unknown" };
  return { kind: "unsent", steeringReplacement: replacement !== undefined };
}

export type ManualContinuationSource =
  | { readonly kind: "unsent"; readonly run: OrchestrationV2Run }
  | (StartedPrompt & { readonly run: OrchestrationV2Run });

export function manualContinuationSource(
  run: Pick<OrchestrationV2Run, "manualContinuationOfRunId"> | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
): ManualContinuationSource | undefined {
  let sourceId = run?.manualContinuationOfRunId;
  if (sourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const acceptedAttempts = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const visited = new Set<OrchestrationV2Run["id"]>();
  while (sourceId !== undefined && !visited.has(sourceId)) {
    visited.add(sourceId);
    const source = runs.get(sourceId);
    if (source === undefined) return undefined;
    const delivery = currentPromptDelivery(
      source,
      projection.attempts.filter((attempt) => attempt.runId === source.id),
      acceptedAttempts,
    );
    if (delivery.kind !== "unsent") return { ...delivery, run: source };
    if (source.manualContinuationOfRunId === undefined || delivery.steeringReplacement) {
      return { kind: "unsent", run: source };
    }
    sourceId = source.manualContinuationOfRunId;
  }
  return undefined;
}

export function unsentManualContinuationSource(
  run: Pick<OrchestrationV2Run, "manualContinuationOfRunId"> | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
) {
  let sourceId = run?.manualContinuationOfRunId;
  if (sourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const acceptedAttempts = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const latestAttempt = (
    runId: OrchestrationV2Run["id"],
    matches: (attempt: (typeof projection.attempts)[number]) => boolean,
  ) =>
    Math.max(
      0,
      ...projection.attempts
        .filter((attempt) => attempt.runId === runId && matches(attempt))
        .map((attempt) => attempt.attemptOrdinal),
    );
  const visited = new Set<OrchestrationV2Run["id"]>();
  while (sourceId !== undefined && !visited.has(sourceId)) {
    visited.add(sourceId);
    const source = runs.get(sourceId);
    if (source === undefined) return undefined;
    const accepted = latestAttempt(sourceId, (attempt) => acceptedAttempts.has(attempt.id));
    const restarted = latestAttempt(sourceId, (attempt) => attempt.reason === "steering_restart");
    if (restarted > accepted) return source;
    if (accepted > 0) return undefined;
    if (source.manualContinuationOfRunId === undefined) return source;
    sourceId = source.manualContinuationOfRunId;
  }
  return undefined;
}
