import { EnvironmentId, ProjectId, type ProjectCloneSnapshot } from "@cocode/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { addProjectToMachine } from "./addProjectToMachine";

const { writeFile, startClone, started } = vi.hoisted(() => ({
  writeFile: vi.fn(),
  startClone: vi.fn(),
  started: vi.fn(),
}));
const clones = Atom.make<ReadonlyArray<ProjectCloneSnapshot>>([]);
const projectId = ProjectId.make("project-reused");
const target = EnvironmentId.make("target");
const source = {
  source: { environmentId: EnvironmentId.make("source"), cwd: "/src/repo/apps/web" },
  subdirectory: "apps/web",
  target: { environmentId: target, label: "Target" },
  projectId: ProjectId.make("project-requested"),
  title: "web",
  remoteUrl: "https://github.com/acme/repo.git",
  destinationPath: "/work/repo",
  files: ["config.txt"],
};

vi.mock("@cocode/client-runtime/state/runtime", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    executeAtomQuery: async () => AsyncResult.success({ contents: "local", truncated: false }),
    runAtomCommand: async (
      _registry: unknown,
      operation: (input: unknown) => unknown,
      input: unknown,
    ) => AsyncResult.success(operation(input)),
  };
});
vi.mock("../state/projectClones", () => ({ environmentProjectClonesAtom: () => clones }));
vi.mock("../state/sourceControl", () => ({
  sourceControlEnvironment: { startProjectClone: startClone },
}));
vi.mock("../state/projects", () => ({ projectEnvironment: { readFile: vi.fn(), writeFile } }));
vi.mock("../components/sourceControlAppAccessToast", () => ({
  suggestAppAccessForRemote: started,
}));

function snapshot(
  phase: ProjectCloneSnapshot["phase"],
  startedAt: string,
  sequence: number,
): ProjectCloneSnapshot {
  return {
    projectId,
    remoteUrl: source.remoteUrl,
    destinationPath: source.destinationPath,
    repository: null,
    phase,
    stage: "connecting",
    percent: null,
    detail: null,
    error: phase === "failed" ? "Previous clone failed" : null,
    startedAt,
    endedAt: null,
    sequence,
  };
}

it.each([true, false])(
  "[control:sync-fix-52408-copy] copies files relative to the registered project (nested host: %s)",
  async (nested) => {
    writeFile.mockClear();
    const done = snapshot("done", "2026-12-09T10:05:00.000Z", 9);
    const workspaceRoot = "/work/repo/apps/web";
    appAtomRegistry.set(clones, []);
    startClone.mockImplementationOnce(() => {
      appAtomRegistry.set(clones, [nested ? { ...done, workspaceRoot } : done]);
      return { projectId, cwd: source.destinationPath };
    });
    await expect(addProjectToMachine(source, { waitUntilReady: true })).resolves.toBe(projectId);
    expect(writeFile.mock.calls).toEqual([
      [
        {
          environmentId: target,
          input: {
            cwd: nested ? workspaceRoot : source.destinationPath,
            relativePath: nested ? "config.txt" : "apps/web/config.txt",
            contents: "local",
          },
        },
      ],
    ]);
  },
);

it.each(["2026-12-09T10:05:00.000Z", "2026-12-09T10:00:00.000Z"])(
  "[control:sync-fix-51655] waits for the new clone when a project ID is reused at %s",
  async (nextStart) => {
    appAtomRegistry.set(clones, [snapshot("failed", "2026-12-09T10:00:00.000Z", 7)]);
    const handled = Promise.withResolvers<void>();
    started.mockImplementationOnce(() => handled.resolve());
    startClone.mockReturnValueOnce({ projectId, cwd: source.destinationPath });
    const added = addProjectToMachine({ ...source, files: [] }, { waitUntilReady: true });
    await handled.promise;
    appAtomRegistry.set(clones, [snapshot("running", nextStart, 8)]);
    appAtomRegistry.set(clones, [snapshot("done", nextStart, 9)]);
    await expect(added).resolves.toBe(projectId);
  },
);
