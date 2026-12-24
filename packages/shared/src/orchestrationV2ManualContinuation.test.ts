import { describe, expect, it } from "vite-plus/test";
import type { RunAttemptId, RunId } from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
} from "@cocode/contracts/orchestrationV2";

import { manualContinuationSource } from "./orchestrationV2ManualContinuation.ts";

// The source only reads id/manualContinuationOfRunId/startedAt/activeAttemptId on runs,
// runId+attemptOrdinal+reason+id+providerTurnId+startedAt on attempts, and runAttemptId+promptDropped on turns.
const run = (id: string, manualContinuationOfRunId?: string) =>
  ({
    id,
    manualContinuationOfRunId,
    startedAt: null,
    activeAttemptId: null,
  }) as unknown as OrchestrationV2Run;

const attempt = (id: string, runId: string, ordinal: number, reason = "initial") =>
  ({
    id,
    runId,
    attemptOrdinal: ordinal,
    reason,
    providerTurnId: null,
    startedAt: null,
  }) as unknown as OrchestrationV2RunAttempt;

const turn = (runAttemptId: string | null) =>
  ({ runAttemptId: runAttemptId as RunAttemptId | null }) as OrchestrationV2ProviderTurn;

const projection = (
  runs: OrchestrationV2Run[],
  attempts: OrchestrationV2RunAttempt[],
  providerTurns: OrchestrationV2ProviderTurn[],
) =>
  ({ runs, attempts, providerTurns }) as Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "attempts" | "providerTurns"
  >;

describe("manualContinuationSource", () => {
  it("returns undefined when the source run no longer exists", () => {
    expect(
      manualContinuationSource(run("r2", "ghost" as RunId), projection([run("r2")], [], [])),
    ).toBeUndefined();
  });

  it("returns unsent when the source run never had an accepted attempt", () => {
    const source = run("src");
    expect(
      manualContinuationSource(run("r2", "src" as RunId), projection([source], [], [])),
    ).toEqual({ kind: "unsent", run: source });
  });

  it("returns accepted once the source attempt was accepted", () => {
    const source = run("src");
    const a1 = attempt("a1", "src", 1);
    expect(
      manualContinuationSource(run("r2", "src" as RunId), projection([source], [a1], [turn("a1")])),
    ).toEqual({ kind: "accepted", attempt: a1, run: source });
  });

  it("returns unsent when a steering restart ran after the accepted attempt", () => {
    const source = run("src");
    const a1 = attempt("a1", "src", 1);
    const a2 = attempt("a2", "src", 2, "steering_restart");
    expect(
      manualContinuationSource(
        run("r2", "src" as RunId),
        projection([source], [a1, a2], [turn("a1")]),
      ),
    ).toEqual({ kind: "unsent", run: source });
  });

  it("ignores a steering restart that predates the accepted attempt", () => {
    const source = run("src");
    const a1 = attempt("a1", "src", 1, "steering_restart");
    const a2 = attempt("a2", "src", 2);
    expect(
      manualContinuationSource(
        run("r2", "src" as RunId),
        projection([source], [a1, a2], [turn("a2")]),
      ),
    ).toEqual({ kind: "accepted", attempt: a2, run: source });
  });

  it("walks a chain of manual continuations until a source that never delivered", () => {
    const root = run("root");
    const mid = run("mid", "root" as RunId);
    expect(
      manualContinuationSource(run("r3", "mid" as RunId), projection([root, mid], [], [])),
    ).toEqual({ kind: "unsent", run: root });
  });

  it("stops the chain at a source whose attempt was accepted", () => {
    const root = run("root");
    const mid = run("mid", "root" as RunId);
    const midAccepted = attempt("a-mid", "mid", 1);
    const rootRestart = attempt("a-root", "root", 1, "steering_restart");
    // mid's accepted attempt already delivered the forwarded message, so
    // root's older steering restart is not still pending.
    expect(
      manualContinuationSource(
        run("r3", "mid" as RunId),
        projection([root, mid], [midAccepted, rootRestart], [turn("a-mid")]),
      ),
    ).toEqual({ kind: "accepted", attempt: midAccepted, run: mid });
  });

  it("stops on a cyclic continuation chain instead of looping", () => {
    const a = run("a", "b" as RunId);
    const b = run("b", "a" as RunId);
    expect(
      manualContinuationSource(run("c", "a" as RunId), projection([a, b], [], [])),
    ).toBeUndefined();
  });

  it("treats a turn with promptDropped as unsent", () => {
    const source = run("src");
    const a1 = attempt("a1", "src", 1);
    const dropped = { ...turn("a1"), promptDropped: true as const };
    expect(
      manualContinuationSource(run("r2", "src" as RunId), projection([source], [a1], [dropped])),
    ).toEqual({ kind: "unsent", run: source });
  });
});
