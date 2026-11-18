import { describe, expect, it } from "@effect/vitest";

import {
  projectThreadContentPresentation,
  threadSyncStatusLabel,
} from "./threadContentPresentation";

describe("thread content presentation", () => {
  it("renders cached detail while its environment reconnects", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: true,
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
      }),
    ).toEqual({ kind: "ready" });
  });

  it("explains uncached detail while disconnected instead of loading forever", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: false,
        detailError: null,
        detailDeleted: false,
        connectionState: "error",
      }),
    ).toEqual({
      kind: "unavailable",
      title: "Messages not cached",
      detail: "Reconnect this environment to load the conversation.",
    });
  });
});

describe("thread sync subtitle", () => {
  it("[control:compat-sync-header] identifies cached history refresh", () => {
    expect(
      threadSyncStatusLabel({
        status: "empty",
        presentation: "loading",
        connectionState: "connecting",
        detailError: null,
      }),
    ).toBe("Loading messages…");
    expect(
      threadSyncStatusLabel({
        status: "cached",
        presentation: "ready",
        connectionState: "reconnecting",
        detailError: null,
      }),
    ).toBe("Syncing messages…");
  });

  it("leaves the normal subtitle for live, offline, or failed history", () => {
    expect(
      threadSyncStatusLabel({
        status: "live",
        presentation: "ready",
        connectionState: "connected",
        detailError: null,
      }),
    ).toBeNull();
    expect(
      threadSyncStatusLabel({
        status: "cached",
        presentation: "ready",
        connectionState: "offline",
        detailError: null,
      }),
    ).toBeNull();
    expect(
      threadSyncStatusLabel({
        status: "cached",
        presentation: "ready",
        connectionState: "connected",
        detailError: "Could not synchronize the thread.",
      }),
    ).toBeNull();
  });
});
