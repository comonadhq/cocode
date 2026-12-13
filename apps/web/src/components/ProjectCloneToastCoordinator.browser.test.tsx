import "~/index.css";
import { EnvironmentId, ProjectId, type ProjectCloneSnapshot } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { ToastProvider, toastManager } from "./ui/toast";
import { ProjectCloneToastCoordinator } from "./ProjectCloneToastCoordinator";

const state = vi.hoisted(() => ({
  clones: Array.of<ProjectCloneSnapshot>(),
  open: vi.fn(),
  silence: vi.fn(),
}));
const environmentId = EnvironmentId.make("paired");
const projectId = ProjectId.make("project");
function setup() {
  state.open.mockReset();
  state.silence.mockReset();
  state.clones = [
    {
      projectId,
      phase: "done",
      stage: "checkout",
      remoteUrl: "https://github.com/owner/project",
      destinationPath: "/repos/project",
      repository: null,
      detail: null,
      percent: 100,
      error: null,
      sequence: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
    },
  ];
}
vi.mock("../state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId }] }),
}));
vi.mock("../state/projectClones", () => ({
  useEnvironmentProjectClones: () => state.clones,
  useProjectCloneToastHolds: () => new Set(),
  isProjectCloneToastSilenced: () => false,
  silenceProjectCloneToasts: state.silence,
}));
vi.mock("../hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => state.open }));
vi.mock("../hooks/useRemoveClonedProject", () => ({ useRemoveClonedProject: () => vi.fn() }));
vi.mock("../state/sourceControl", () => ({ sourceControlEnvironment: {} }));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

it("[control:sync-fix-52906] closes a finished clone toast when opening the project after the snapshot expires", async () => {
  setup();
  const view = () => (
    <ToastProvider timeout={0}>
      <ProjectCloneToastCoordinator />
    </ToastProvider>
  );
  await using screen = await render(view());
  const open = page.getByRole("button", { name: "Open project" });
  await expect.element(open).toBeVisible();
  state.clones = [];
  await screen.rerender(view());
  using close = vi.spyOn(toastManager, "close");
  await open.click();
  expect(close).toHaveBeenCalledExactlyOnceWith(expect.any(String));
  expect(state.open).toHaveBeenCalledExactlyOnceWith({ environmentId, projectId });
  await expect.element(open).not.toBeInTheDocument();
  expect(state.silence).toHaveBeenCalledExactlyOnceWith({ environmentId, projectId });
});
