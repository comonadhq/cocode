import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  remoteConnected: true,
  snapshots: vi.fn<(ids: readonly string[]) => void>(),
  selection: vi.fn<(id: string | null) => void>(),
}));

vi.mock("@react-navigation/native", () => ({ useFocusEffect: () => {} }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ({ entries: new Map() }) }));
vi.mock("../../connection/catalog", () => ({ environmentCatalog: {} }));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useSavedRemoteConnections: () => ({
    savedConnectionsById: Object.fromEntries(
      ["local", "remote", "disabled"].map((environmentId) => [
        environmentId,
        { environmentId, environmentLabel: environmentId },
      ]),
    ),
  }),
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: ["local", "remote", "disabled"].map((environmentId) => ({
      entry: { enabled: environmentId !== "disabled" },
      environmentId,
      label: environmentId,
      pinned: environmentId === "remote",
      connection: {
        phase: environmentId === "remote" && !state.remoteConnected ? "disconnected" : "connected",
      },
    })),
  }),
}));
vi.mock("../home/useThreadListActions", () => ({ useArchivedThreadListActions: () => ({}) }));
vi.mock("./useArchivedThreadSnapshots", () => ({
  useArchivedThreadSnapshots: (ids: readonly string[]) => {
    state.snapshots(ids);
    return { snapshots: [] };
  },
}));
vi.mock("./archivedThreadList", () => ({
  buildArchivedThreadGroups: ({ environmentId }: { environmentId: string | null }) => {
    state.selection(environmentId);
    return [];
  },
}));
vi.mock("./ArchivedThreadsScreen", () => ({
  ArchivedThreadsScreen: (props: {
    environments: readonly { environmentId: string }[];
    selectedEnvironmentId: string | null;
    onEnvironmentChange: (id: string) => void;
  }) => (
    <button onClick={() => props.onEnvironmentChange("remote")}>
      {props.environments.map(({ environmentId }) => environmentId).join(",")}/
      {props.selectedEnvironmentId ?? "all"}
    </button>
  ),
}));

import { ArchivedThreadsRouteScreen } from "./ArchivedThreadsRouteScreen";

it("[control:sync-fix-52144] excludes disabled and disconnected archives and clears a disconnected filter", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    state.remoteConnected = true;
    act(() => root.render(<ArchivedThreadsRouteScreen />));
    expect(state.snapshots).toHaveBeenLastCalledWith(["remote", "local"]);
    expect(container.textContent).toBe("remote,local/all");
    act(() => container.querySelector("button")?.click());
    expect(container.textContent).toBe("remote,local/remote");
    expect(state.selection).toHaveBeenLastCalledWith("remote");
    state.remoteConnected = false;
    act(() => root.render(<ArchivedThreadsRouteScreen />));
    expect(state.snapshots).toHaveBeenLastCalledWith(["local"]);
    expect(container.textContent).toBe("local/all");
    expect(state.selection).toHaveBeenLastCalledWith(null);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
