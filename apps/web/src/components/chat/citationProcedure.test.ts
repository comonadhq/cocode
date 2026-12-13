import { MessageId, RunId } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import {
  type CitedThreadSnapshot,
  loadCitedHistory,
  resolveCitationPhase,
} from "./citationProcedure";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

function scriptedHistory(snapshots: ReadonlyArray<CitedThreadSnapshot | null>) {
  const controller = new AbortController();
  let reads = 0;
  let loads = 0;
  return {
    controller,
    get loads() {
      return loads;
    },
    run: (results: ReadonlyArray<"loaded" | "noop" | "error"> = []) =>
      loadCitedHistory({
        signal: controller.signal,
        readThread: async () => snapshots[Math.min(reads++, snapshots.length - 1)] ?? null,
        loadThrough: async () => {
          const result = results[loads++] ?? "loaded";
          return result === "error" ? { _tag: "error", message: "offline" } : { _tag: result };
        },
      }),
  };
}

const notLoaded = {
  message: null,
  hasMoreHistory: true,
  deferredTurnFolds: 0,
} satisfies CitedThreadSnapshot;

describe("loadCitedHistory", () => {
  it("pages history toward a response outside the loaded window", async () => {
    const history = scriptedHistory([notLoaded, notLoaded, { ...notLoaded, message: "assistant" }]);
    await expect(history.run()).resolves.toEqual({ _tag: "found" });
    expect(history.loads).toBe(2);
  });

  it("[control:sync-fix-48522-citation] opens every newer deferred turn fold on the first click", async () => {
    const history = scriptedHistory([
      ...Array.from({ length: 21 }, (_, position) => ({
        ...notLoaded,
        deferredTurnFolds: 42 - position * 2,
      })),
      { ...notLoaded, message: "assistant", hasMoreHistory: false },
    ]);
    await expect(history.run()).resolves.toEqual({ _tag: "found" });
    expect(history.loads).toBe(21);
  });
  it("stops a jump that opens no fold and finds nothing after the page budget", async () => {
    const history = scriptedHistory([{ ...notLoaded, deferredTurnFolds: 3 }]);
    await expect(history.run()).resolves.toMatchObject({
      _tag: "failed",
      title: "Could not load the cited response",
    });
    expect(history.loads).toBe(20);
  });

  it("reports an unavailable response once the thread has no more history", async () => {
    const history = scriptedHistory([notLoaded, { ...notLoaded, hasMoreHistory: false }]);
    await expect(history.run()).resolves.toMatchObject({
      _tag: "failed",
      title: "The cited response is unavailable",
    });
  });
});

describe("resolveCitationPhase", () => {
  const at = "2026-01-01T00:00:00Z";
  const messageId = MessageId.make("cited");
  const runId = RunId.make("run-1");
  const entry: TimelineEntry = {
    kind: "message",
    id: "cited-entry",
    createdAt: at,
    message: {
      id: messageId,
      role: "assistant",
      text: "Answer",
      runId,
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
  };
  const row = {
    kind: "message",
    id: "cited-row",
    message: entry.message,
  } as MessagesTimelineRow;
  const phase = (input: {
    history?: "loading" | "found" | "failed";
    entries?: ReadonlyArray<TimelineEntry>;
    rows?: ReadonlyArray<MessagesTimelineRow>;
  }) =>
    resolveCitationPhase({
      history: { _tag: input.history ?? "loading" },
      messageId,
      entries: input.entries ?? [],
      rows: input.rows ?? [],
    });

  it("expands the turn that folds the cited response", () => {
    expect(phase({ entries: [entry] })).toEqual({ _tag: "expanding" });
  });

  it("is ready once the cited response has a row, even before paging settles", () => {
    expect(phase({ entries: [entry], rows: [row] })).toEqual({
      _tag: "ready",
      rowId: "cited-row",
    });
  });
});
