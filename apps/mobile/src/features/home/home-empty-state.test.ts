import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { EnvironmentId } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import { deriveHomeEmptyState, homeEmptyContentContainerStyle } from "./home-empty-state";

function connectingEnvironment(
  connectionState: "connecting" | "reconnecting",
  connectionError: string | null,
): WorkspaceEnvironment {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    environmentLabel: "corex",
    displayUrl: "",
    isRelayManaged: false,
    isEnabled: true,
    connectionState,
    connectionError,
    connectionErrorTraceId: null,
  };
}

function workspaceState(overrides: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    isLoadingConnections: false,
    hasConnections: true,
    hasLoadedShellSnapshot: true,
    hasPendingShellSnapshot: false,
    hasSyncingConnectedEnvironment: false,
    hasReadyEnvironment: true,
    hasConnectingEnvironment: false,
    connectingEnvironments: [],
    connectionState: "connected",
    connectionError: null,
    shellSnapshotError: null,
    networkStatus: "online",
    ...overrides,
  };
}

const RETAINED_FAILURE = "Environment did not respond before the connection timeout.";
const reconnecting = connectingEnvironment("reconnecting", RETAINED_FAILURE);

describe("home empty state", () => {
  it.each([
    [
      "waits while a saved environment retries after a retained failure",
      workspaceState({
        hasLoadedShellSnapshot: false,
        hasPendingShellSnapshot: true,
        hasReadyEnvironment: false,
        hasConnectingEnvironment: true,
        connectingEnvironments: [reconnecting],
        connectionState: "reconnecting",
        connectionError: RETAINED_FAILURE,
      }),
      1,
      { title: "Connecting to environment", loading: true, showsAddEnvironment: false },
    ],
    [
      "waits for a connected environment's first shell snapshot",
      workspaceState({
        hasLoadedShellSnapshot: false,
        hasPendingShellSnapshot: true,
        hasSyncingConnectedEnvironment: true,
      }),
      0,
      { title: "Loading threads", loading: true, showsAddEnvironment: false },
    ],
    [
      "waits while another environment is still connecting after one loaded empty",
      workspaceState({
        hasPendingShellSnapshot: true,
        hasConnectingEnvironment: true,
        connectingEnvironments: [reconnecting],
        connectionError: RETAINED_FAILURE,
      }),
      0,
      { title: "Loading threads", loading: true, showsAddEnvironment: false },
    ],
    [
      "reports no threads once every environment has resolved",
      workspaceState(),
      1,
      { title: "No threads yet", loading: false, showsAddEnvironment: false },
    ],
    [
      "does not wait on retries while the device is offline",
      workspaceState({
        hasPendingShellSnapshot: true,
        hasReadyEnvironment: false,
        hasConnectingEnvironment: true,
        connectingEnvironments: [reconnecting],
        connectionState: "offline",
        networkStatus: "offline",
      }),
      1,
      { title: "No threads yet", loading: false, showsAddEnvironment: true },
    ],
  ] as const)("%s", (_name, state, projectCount, expected) => {
    const { title, loading, showsAddEnvironment } = deriveHomeEmptyState(state, projectCount);
    expect({ title, loading, showsAddEnvironment }).toEqual(expected);
  });

  it("[control:s5-ios-home-empty-state] scrolls Home empty state through HomeScrollView (keeping ScrollViewMarker) and WorkspaceEmptyDetail through a centered ScrollView with flexGrow", () => {
    expect(
      homeEmptyContentContainerStyle({
        paddingTop: 131,
        paddingBottom: 92,
        paddingLeft: 32,
        paddingRight: 32,
      }),
    ).toEqual({
      flexGrow: 1,
      alignItems: "center",
      justifyContent: "center",
      paddingTop: 131,
      paddingBottom: 92,
      paddingLeft: 32,
      paddingRight: 32,
    });

    const homeSource = NodeFS.readFileSync(NodePath.join(__dirname, "HomeScreen.tsx"), "utf8");
    const emptyBranchStart = homeSource.indexOf("if (!hasAnyThreads)");
    const emptyBranchEnd = homeSource.indexOf("const listHeader =", emptyBranchStart);
    expect(emptyBranchStart).toBeGreaterThan(-1);
    expect(emptyBranchEnd).toBeGreaterThan(emptyBranchStart);
    const emptyBranch = homeSource.slice(emptyBranchStart, emptyBranchEnd);
    expect(emptyBranch).toContain("<HomeScrollView");
    expect(emptyBranch).toContain("homeEmptyContentContainerStyle(");

    const detailSource = NodeFS.readFileSync(
      NodePath.join(__dirname, "../layout/WorkspaceEmptyDetail.tsx"),
      "utf8",
    );
    expect(detailSource).toContain("<ScrollView");
    expect(detailSource).toContain('contentInsetAdjustmentBehavior="automatic"');
    expect(detailSource).toContain("homeEmptyContentContainerStyle(");
  });
});
