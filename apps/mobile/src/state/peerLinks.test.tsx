import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@cocode/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useLinkedEnvironments } from "./peerLinks";

vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./relay", () => ({ relayEnvironmentDiscovery: {} }));
vi.mock("./use-atom-command", () => ({ useAtomCommand: vi.fn() }));
vi.mock("@cocode/client-runtime/state/peerLinks", () => ({
  createPeerLinkEnvironmentAtoms: () => ({ names: () => ({}) }),
}));
vi.mock("./query", () => ({
  useEnvironmentQuery: (input: unknown) =>
    input === null ? {} : { data: { links: [{ environmentId: "remote", label: "Remote" }] } },
}));
vi.mock("./environments", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  return { useEnvironments: () => ({ environments: useAtomValue(machines) }) };
});
vi.mock("./presentation", () => ({
  environmentPresentations: { presentationAtom: () => localPresentation },
  get connectedEnvironmentIdsAtom() {
    return connected;
  },
  get environmentIdentitiesAtom() {
    return identities;
  },
}));

const local = EnvironmentId.make("local");
const current = Atom.make(false);
const localPresentation = Atom.make((get) => ({
  serverConfig: get(current)
    ? {
        environment: { capabilities: { peerLinks: true } },
        settings: { linkedEnvironmentsEnabled: true },
      }
    : null,
}));
const connected = Atom.make([local]);
const identities = Atom.make([{ environmentId: local, label: "Local" }]);
const unrelated = Atom.make("connected");
const machines = Atom.make((get) => [
  {
    environmentId: local,
    connection: { phase: "connected" },
    serverConfig: get(current)
      ? {
          environment: { capabilities: { peerLinks: true } },
          settings: { linkedEnvironmentsEnabled: true },
        }
      : null,
  },
  { environmentId: "elsewhere", connection: { phase: get(unrelated) } },
]);

it("[control:sync-fix-53004] ignores an unrelated host reconnect but responds when the open host enables links", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const div = document.createElement("div");
  const root = createRoot(div);
  const commits: string[] = [];
  function Content() {
    const links = useLinkedEnvironments(local);
    return <span>{links.get(EnvironmentId.make("remote")) ?? "None"}</span>;
  }
  try {
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <Profiler id="content" onRender={() => commits.push(div.textContent ?? "")}>
            <Content />
          </Profiler>
        </RegistryContext.Provider>,
      ),
    );
    expect(div.textContent).toBe("None");
    const initial = commits.length;
    await act(async () => registry.set(unrelated, "reconnecting"));
    expect(commits.length).toBe(initial);
    await act(async () => registry.set(current, true));
    expect(div.textContent).toBe("Remote");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    registry.dispose();
  }
});
