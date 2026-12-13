import "~/index.css";
import { type NewThreadLink } from "@cocode/shared/promptLinks";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { NewThreadLinkView } from "./NewThreadLinkView";

const state = vi.hoisted(() => ({
  clone: vi.fn(),
  targets: Array.of<string>(),
  primary: "",
}));
function setup() {
  state.clone.mockReset().mockImplementation(() => new Promise(() => {}));
  state.targets = ["paired"];
  state.primary = "";
}
vi.mock(import("~/state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return { ...(await original()), allReachableShellsLiveAtom: Atom.make(true) };
});
vi.mock("~/state/entities", () => ({ useProjects: () => [], useThreadShells: () => [] }));
vi.mock("~/state/environments", () => ({
  usePrimaryEnvironmentId: () => state.primary || null,
  useEnvironments: () => ({
    environments: [
      ...state.targets.map((environmentId) => ({
        environmentId,
        connection: { phase: "connected" },
        serverConfig: { newProjectsRoot: "/repos", settings: {} },
      })),
      {
        environmentId: "offline",
        connection: { phase: "disconnected" },
        serverConfig: { newProjectsRoot: "/old", settings: {} },
      },
      { environmentId: "limited", connection: { phase: "connected" }, serverConfig: {} },
    ],
  }),
}));
vi.mock("~/hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => vi.fn() }));
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({ scratchEnvironmentId: () => null }),
}));
vi.mock("~/state/sourceControl", () => ({ sourceControlEnvironment: { startProjectClone: {} } }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.clone }));
vi.mock("../Sidebar.logic", () => ({ sortScopedProjectsForSidebar: () => [] }));
vi.mock("../pullRequest/usePullRequestActions", () => ({ usePullRequestHandoffs: () => ({}) }));

const link = {
  kind: "new",
  repository: {
    host: "github.com",
    path: "owner/project",
    url: "https://github.com/owner/project",
  },
  prompt: { text: "Test", hiddenCharacters: 0 },
  provider: null,
  model: null,
} satisfies NewThreadLink;

it("[control:sync-fix-51814] clones on the sole eligible machine without thread history", async () => {
  setup();
  await using screen = await render(<NewThreadLinkView link={link} />);
  await screen.getByRole("button", { name: /^Clone / }).click();
  expect(state.clone).toHaveBeenCalledExactlyOnceWith({
    environmentId: "paired",
    input: {
      projectId: expect.any(String),
      title: "project",
      createdAt: expect.any(String),
      remoteUrl: link.repository.url,
      destinationPath: "/repos/project",
    },
  });
});
it("declines an ambiguous clone", async () => {
  setup();
  state.targets.push("another");
  await using screen = await render(<NewThreadLinkView link={link} />);
  await screen.getByRole("button", { name: /^Clone / }).click();
  expect(state.clone).not.toHaveBeenCalled();
});
it("honors a connected primary machine", async () => {
  setup();
  state.targets.push("another");
  state.primary = "another";
  await using screen = await render(<NewThreadLinkView link={link} />);
  await screen.getByRole("button", { name: /^Clone / }).click();
  expect(state.clone).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ environmentId: "another" }),
  );
});

it("[control:sync-fix-52851] asks again when revisiting a clone choice without launching it", async () => {
  setup();
  await using screen = await render(<NewThreadLinkView link={link} />);
  await expect.element(screen.getByRole("button", { name: /^Clone / })).toBeVisible();
  await screen.rerender(<p>Other page</p>);
  await screen.rerender(<NewThreadLinkView link={link} />);
  expect(screen.container.textContent).toContain("Clone owner/project");
  expect(state.clone).not.toHaveBeenCalled();
});
