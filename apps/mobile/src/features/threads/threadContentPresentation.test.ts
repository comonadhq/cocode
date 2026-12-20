import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { connectionFloatingStatus, connectionRetryLabel } from "./floating-working-status";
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
  it("[control:selected-connection-status] shows retry in the header and offline action in the pill", () => {
    const onReconnect = vi.fn();
    const connection = {
      connectionError: "The laptop is asleep.",
      environmentLabel: "Laptop",
      onReconnect,
    };
    expect(connectionFloatingStatus({ ...connection, connectionState: "reconnecting" })).toBeNull();
    expect(
      connectionRetryLabel({
        connectionState: "reconnecting",
        connectionError: null,
      }),
    ).toBe("Reconnecting…");
    expect(
      connectionRetryLabel({
        connectionState: "reconnecting",
        connectionError: connection.connectionError,
      }),
    ).toBe("Retrying connection…");
    const offline = connectionFloatingStatus({ ...connection, connectionState: "offline" });
    expect(offline).toMatchObject({ kind: "connection", label: "You are offline" });
    if (offline?.kind !== "connection") throw new Error("Expected offline recovery");
    offline.onPress();
    expect(onReconnect).toHaveBeenCalledOnce();
  });
  it("[control:auth-connect-waiting-notice] tells a device that waits for approval to get it approved on the host", () => {
    const onReconnect = vi.fn();
    expect(
      connectionFloatingStatus({
        connectionError: "Approve this device on Laptop. It shows code K7QM-2XFD.",
        connectionState: "reconnecting",
        connectionAwaitingApproval: true,
        environmentLabel: "Laptop",
        onReconnect,
      }),
    ).toEqual({
      kind: "connection",
      label: "Waiting for Laptop to approve this device",
      onPress: onReconnect,
    });
  });
  it("[control:compat-sync-header] identifies cached history refresh", () => {
    expect(threadSyncStatusLabel("empty", "loading", false)).toBe("Loading messages…");
    expect(threadSyncStatusLabel("cached", "ready", false)).toBe("Syncing messages…");
  });

  it("leaves the normal subtitle for live or failed history", () => {
    expect(threadSyncStatusLabel("live", "ready", false)).toBeNull();
    expect(threadSyncStatusLabel("cached", "ready", true)).toBe("Could not sync messages");
    expect(threadSyncStatusLabel("empty", "unavailable", false)).toBeNull();
  });
});
