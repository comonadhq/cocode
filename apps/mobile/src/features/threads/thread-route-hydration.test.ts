import { describe, expect, it } from "vite-plus/test";

import {
  reopenedThreadOutcome,
  threadRouteIsHydrating,
  threadRouteOpensDraft,
} from "./thread-route-hydration";

const settled = {
  isLoadingConnections: false,
  environmentRegistered: true,
  localCacheRead: true,
  connectionState: "connected" as const,
  shellStatus: "live" as const,
  shellHasError: false,
  detailStatus: "live" as const,
  detailHasError: false,
};

describe("threadRouteIsHydrating", () => {
  it("waits for shell and thread detail hydration", () => {
    expect(threadRouteIsHydrating({ ...settled, shellStatus: "synchronizing" })).toBe(true);
    expect(threadRouteIsHydrating({ ...settled, shellStatus: "empty" })).toBe(true);
    expect(threadRouteIsHydrating({ ...settled, detailStatus: "synchronizing" })).toBe(true);
    expect(threadRouteIsHydrating({ ...settled, detailStatus: "empty" })).toBe(true);
  });

  it("waits for the local cache before trusting an offline connection", () => {
    const offline = {
      ...settled,
      connectionState: "offline" as const,
      detailStatus: "empty" as const,
    };
    expect(threadRouteIsHydrating({ ...offline, localCacheRead: false })).toBe(true);
    expect(threadRouteIsHydrating(offline)).toBe(false);
    expect(threadRouteIsHydrating({ ...offline, connectionState: "reconnecting" })).toBe(false);
    expect(threadRouteIsHydrating({ ...offline, connectionState: "connecting" })).toBe(true);
    expect(
      threadRouteIsHydrating({ ...offline, localCacheRead: false, environmentRegistered: false }),
    ).toBe(false);
  });

  it("stops waiting once an empty detail has an actionable outcome", () => {
    expect(
      threadRouteIsHydrating({
        ...settled,
        shellStatus: "empty",
        shellHasError: true,
        detailStatus: "deleted",
      }),
    ).toBe(false);
    expect(
      threadRouteIsHydrating({
        ...settled,
        detailStatus: "empty",
        detailHasError: true,
      }),
    ).toBe(false);
    expect(
      threadRouteIsHydrating({
        ...settled,
        connectionState: "available",
        detailStatus: "empty",
      }),
    ).toBe(false);
    expect(threadRouteIsHydrating({ ...settled, detailStatus: "deleted" })).toBe(false);
  });
});

describe("threadRouteOpensDraft", () => {
  it("keeps the route while a reconnecting environment may still deliver the thread", () => {
    expect(threadRouteOpensDraft({ connectionState: "reconnecting", detailStatus: "empty" })).toBe(
      false,
    );
  });

  it("keeps the route while Reconnect retries a thread that failed to sync", () => {
    const failedDetail = {
      ...settled,
      connectionState: "connecting" as const,
      detailStatus: "empty" as const,
      detailHasError: true,
    };
    expect(threadRouteIsHydrating(failedDetail)).toBe(false);
    expect(threadRouteOpensDraft(failedDetail)).toBe(false);
  });

  it("opens a draft once the thread can't arrive", () => {
    expect(
      threadRouteOpensDraft({ connectionState: "reconnecting", detailStatus: "deleted" }),
    ).toBe(true);
    expect(threadRouteOpensDraft({ connectionState: "offline", detailStatus: "empty" })).toBe(true);
  });
});

describe("reopenedThreadOutcome", () => {
  const open = { archivedAt: null, deletedAt: null };
  const archived = { ...open, archivedAt: "2026-01-01" };
  const synced = {
    alone: true,
    removed: false,
    isLoadingConnections: false,
    environmentRegistered: true,
    connectionState: "connected" as const,
    detailStatus: "live" as const,
    detailHasError: false,
    thread: open,
  };

  it("closes a reopened chat only when its detail says it was archived or deleted", () => {
    expect(reopenedThreadOutcome({ ...synced, thread: archived })).toBe("close");
    expect(reopenedThreadOutcome({ ...synced, thread: { ...open, deletedAt: "2026-01-01" } })).toBe(
      "close",
    );
    expect(reopenedThreadOutcome({ ...synced, detailStatus: "deleted", thread: null })).toBe(
      "close",
    );
    expect(reopenedThreadOutcome(synced)).toBe("keep");
    for (const detailStatus of ["empty", "cached", "synchronizing", "live"] as const) {
      expect(reopenedThreadOutcome({ ...synced, detailStatus, thread: null })).toBe("keep");
    }
    expect(reopenedThreadOutcome({ ...synced, detailStatus: "deleted" })).toBe("keep");
    expect(reopenedThreadOutcome({ ...synced, alone: false, thread: archived })).toBe("keep");
  });

  it("closes a reopened chat whose removal the shell applied, whatever its cached detail says", () => {
    expect(reopenedThreadOutcome({ ...synced, removed: true })).toBe("close");
    expect(
      reopenedThreadOutcome({
        ...synced,
        removed: true,
        detailStatus: "cached",
        detailHasError: true,
      }),
    ).toBe("close");
    expect(reopenedThreadOutcome({ ...synced, removed: true, alone: false })).toBe("keep");
  });

  it("trusts cached archived detail only when no synced read is coming", () => {
    const cached = { ...synced, detailStatus: "cached" as const, thread: archived };
    expect(reopenedThreadOutcome(cached)).toBe("wait");
    expect(reopenedThreadOutcome({ ...cached, detailStatus: "synchronizing" })).toBe("wait");
    expect(reopenedThreadOutcome({ ...cached, connectionState: "connecting" })).toBe("wait");
    expect(
      reopenedThreadOutcome({
        ...cached,
        isLoadingConnections: true,
        environmentRegistered: false,
        connectionState: "available",
      }),
    ).toBe("wait");
    for (const connectionState of ["offline", "reconnecting", "error", "available"] as const) {
      expect(reopenedThreadOutcome({ ...cached, connectionState })).toBe("close");
    }
    expect(reopenedThreadOutcome({ ...cached, detailHasError: true })).toBe("close");
    expect(reopenedThreadOutcome({ ...cached, environmentRegistered: false })).toBe("close");
  });
});
