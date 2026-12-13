import { expectPreviewPaging } from "../../test/previewKeys";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  type ClientSettings,
  type OrchestrationGetTurnDiffResult,
  type ReviewBranchCommitsResult,
  type ReviewDiffPreviewResult,
  type ReviewDiffPreviewSource,
  type ScopedThreadRef,
  type VcsListRefsResult,
  type VcsStatusResult,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";
import { makeThreadFixture, makeThreadProjectionFixture } from "~/test-fixtures";

type ResultAtom<A> = Atom.Atom<AsyncResult.AsyncResult<A, Error>>;

type FileReveal = ReturnType<typeof import("./diffs/useCodeViewFileReveal").useCodeViewFileReveal>;
const state = vi.hoisted(() => {
  const reveal: { current: FileReveal | null } = { current: null };
  const project: { workspaceRoot: string; repositoryIdentity: { rootPath: string } | null } = {
    workspaceRoot: "/project",
    repositoryIdentity: null,
  };
  return {
    structures: new Map<ThreadId, unknown>(),
    reveal,
    thread: null as ReturnType<typeof makeThreadFixture> | null,
    threadRef: null as ScopedThreadRef | null,
    previews: new Map<string | null, ResultAtom<ReviewDiffPreviewResult>>(),
    patch: null as unknown as ResultAtom<ReviewDiffPreviewSource>,
    diffFilesCollapsed: false,
    project,
    toolCallItem: null as unknown,
    config: null as unknown as Atom.Atom<null>,
    status: null as unknown as ResultAtom<VcsStatusResult>,
    localRefs: null as unknown as ResultAtom<VcsListRefsResult>,
    remoteRefs: null as unknown as ResultAtom<VcsListRefsResult>,
    commits: null as unknown as ResultAtom<ReviewBranchCommitsResult>,
    checkpoints: [] as unknown[],
    checkpointDiff: null as Partial<OrchestrationGetTurnDiffResult> | null,
  };
});

vi.mock(import("./diffs/useCodeViewFileReveal"), async (load) => {
  const original = await load();
  return {
    ...original,
    useCodeViewFileReveal: () => {
      const reveal = original.useCodeViewFileReveal();
      state.reveal.current = reveal;
      return reveal;
    },
  };
});

vi.mock("~/state/server", () => ({
  serverEnvironment: { configValueAtom: () => state.config },
}));
vi.mock("~/state/review", () => ({
  reviewEnvironment: {
    diffPreview: ({ input }: { input: { baseRef?: string } }) =>
      state.previews.get(input.baseRef ?? null)!,
    branchCommits: () => state.commits,
    diffFilePatch: () => state.patch,
    diffFileContents: {},
  },
}));
vi.mock("~/state/vcs", () => ({
  vcsEnvironment: {
    status: () => state.status,
    listRefs: ({ input }: { input: { refKind: "local" | "remote" } }) =>
      input.refKind === "local" ? state.localRefs : state.remoteRefs,
  },
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => state.thread,
  useProject: () => state.project,
  useThreadCheckpointSummaries: () => state.checkpoints,
  useQuietThreadVisibleTurnItems: () => [],
  useQuietThreadProjection: (ref: ScopedThreadRef | null) =>
    ref ? (state.structures.get(ref.threadId) ?? null) : null,
}));
vi.mock("~/state/filesystem", () => ({
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
  filesystemEnvironment: {},
}));
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (settings: ClientSettings) => unknown) =>
    select({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: state.diffFilesCollapsed }),
  updateClientSettings: async () => {},
}));
vi.mock("~/hooks/useTheme", () => ({
  useRenderedAppearance: () => "dark",
  getRenderedAppearance: () => "dark",
  subscribeRenderedAppearance: () => () => {},
}));
vi.mock("~/state/queries", () => ({
  useCheckpointDiff: () => ({ data: state.checkpointDiff, error: null, isPending: false }),
  useTurnItemDetail: () => ({
    data: state.toolCallItem ? { item: state.toolCallItem } : null,
    error: null,
    isPending: false,
  }),
  useDebouncedValue: <A,>(value: A) => value,
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => async () => {} }));
vi.mock("~/editorPreferences", () => ({ useOpenInPreferredEditor: () => async () => {} }));
vi.mock("~/fileContextMenu", () => ({ useFileContextMenuHandler: () => () => {} }));
vi.mock("~/browser/useOpenLink", () => ({ useOpenLink: () => async () => {} }));
vi.mock("./diffs/DiffCommentAnnotation", () => ({ DiffCommentAnnotation: () => null }));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: () => ({
    _tag: "Success",
    url: "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
    expiresAt: Number.MAX_SAFE_INTEGER,
  }),
}));
vi.mock("./diffs/DiffFileTree", () => ({ DiffFileTree: () => null }));
vi.mock("./DiffFilePathCopyButton", () => ({ DiffFilePathCopyButton: () => null }));

import DiffPanel from "./DiffPanel";
import {
  selectThreadDiffPanelSelection,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "~/diffPanelStore";

const cwd = "/project-worktree";
const errorMessage = "Could not find a common commit between 'origin/orphan' and HEAD.";

function preview(): ReviewDiffPreviewResult {
  return {
    cwd,
    generatedAt: DateTime.makeUnsafe("2026-10-30T00:00:00Z"),
    sources: [
      {
        id: "branch",
        kind: "branch-range",
        title: "Changes",
        baseRef: "main",
        headRef: "dev",
        diff: "",
        diffHash: "empty",
        truncated: false,
        patchesDeferred: true,
        files: [],
      },
    ],
  };
}

function setup(failedBaseRef: string | null) {
  const reset = () => {
    useDiffPanelStore.setState({
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
    });
    useDiffPanelSessionStore.setState({ collapsedFileKeysByScopeKey: {} });
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  };
  reset();
  state.structures.clear();
  state.reveal.current = null;
  state.diffFilesCollapsed = false;
  state.project = { workspaceRoot: "/project", repositoryIdentity: null };
  state.toolCallItem = null;
  state.checkpoints = [];
  state.checkpointDiff = null;
  const patch = Atom.make<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>(
    AsyncResult.initial(),
  );
  state.patch = patch;
  state.threadRef = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
  };
  state.thread = makeThreadFixture({
    ...state.threadRef,
    id: state.threadRef.threadId,
    projectId: ProjectId.make("project"),
    branch: "dev",
    worktreePath: cwd,
  });
  state.previews.clear();
  state.previews.set(null, Atom.make(AsyncResult.success(preview())));
  state.previews.set("main", Atom.make(AsyncResult.success(preview())));
  state.previews.set(failedBaseRef, Atom.make(AsyncResult.fail(new Error(errorMessage))));
  state.config = Atom.make(null);
  state.status = Atom.make(
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "dev",
      hasWorkingTreeChanges: false,
      workingTree: { rootPath: cwd, files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    }),
  );
  const refs = (names: string[], isRemote: boolean): VcsListRefsResult => ({
    isRepo: true,
    hasPrimaryRemote: true,
    nextCursor: null,
    totalCount: names.length,
    refs: names.map((name) => ({
      name,
      isRemote,
      ...(isRemote ? { remoteName: "origin" } : {}),
      current: name === "dev",
      isDefault: name === "main",
      worktreePath: null,
    })),
  });
  state.localRefs = Atom.make(AsyncResult.success(refs(["dev", "main"], false)));
  state.remoteRefs = Atom.make(AsyncResult.success(refs(["origin/orphan"], true)));
  state.commits = Atom.make(AsyncResult.success({ commits: [], truncated: false }));
  useDiffPanelStore.getState().selectBranchBaseRef(state.threadRef, failedBaseRef);
  const registry = AtomRegistry.make();
  return {
    registry,
    patch,
    threadRef: state.threadRef,
    [Symbol.dispose]() {
      registry.dispose();
      reset();
    },
  };
}

it("[control:sync-fix-53262-menu] reads commits only when the user opens the diff scope menu", async () => {
  using context = setup("origin/orphan");
  let commitReads = 0;
  state.commits = Atom.make(() => {
    commitReads += 1;
    return AsyncResult.success({ commits: [], truncated: false });
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );
  const scope = screen.getByRole("button", { name: /^Diff scope:/ });
  await expect.element(scope).toBeVisible();
  const beforeOpen = commitReads;
  await userEvent.click(scope);
  await vi.waitFor(() => expect(commitReads).toBeGreaterThan(0));
  expect([beforeOpen, commitReads]).toEqual([0, 1]);
});

it("[control:selected-diff-path] opens the literal nested POSIX filename", async () => {
  using context = setup("origin/orphan");
  state.thread = { ...requirePresent(state.thread), worktreePath: null };
  const path = "project/back\\slash.txt";
  const metadata = preview();
  const source = {
    ...requirePresent(metadata.sources[0]),
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  const status = requirePresent(
    AsyncResult.getOrElse(context.registry.get(state.status), () => null),
  );
  state.status = Atom.make(
    AsyncResult.success({
      ...status,
      hasPrimaryRemote: false,
      workingTree: { ...status.workingTree, rootPath: "/" },
    }),
  );
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText(path, { exact: true })).toBeVisible();
  expectPreviewPaging(screen.container.querySelector<HTMLElement>(".diff-render-surface"));
  await userEvent.click(screen.getByText(path, { exact: true }));
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, context.threadRef),
  ).toMatchObject({ activeSurfaceId: "file:back\\slash.txt" });
});

it("[control:sync-fix-51331] cancels the pending jump on manual input", async () => {
  using context = setup("origin/orphan");
  const path = "current.ts";
  const metadata = preview();
  const source = {
    ...requirePresent(metadata.sources[0]),
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText(path, { exact: true })).toBeVisible();
  const surface = requirePresent(screen.container.querySelector(".diff-render-surface"));
  const reveal = requirePresent(state.reveal.current);
  const scrollTo = vi.fn();
  const instance = {};
  let collapsed = true;
  reveal.attach({ getInstance: () => instance, getItem: () => ({ collapsed }), scrollTo });
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    collapsed = true;
    reveal.request("offscreen");
    await act(() => surface.dispatchEvent(new Event(event, { bubbles: true })));
    collapsed = false;
    reveal.flush();
  }
  reveal.request("visible");
  expect(scrollTo.mock.calls).toEqual([[{ type: "item", id: "visible", align: "start" }]]);
});

it.each([false, true])(
  "[control:sync-fix-53262-observer] expands an unloaded file on the first click with default collapse %s",
  async (collapsed) => {
    using context = setup("origin/orphan");
    using observe = vi.spyOn(IntersectionObserver.prototype, "observe");
    state.diffFilesCollapsed = collapsed;
    const path = `pending-${collapsed}.txt`;
    const metadata = preview();
    const source = {
      ...metadata.sources[0]!,
      files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
    };
    state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
    useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel
            threadRef={context.threadRef}
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </div>
      </RegistryContext.Provider>,
    );
    const toggle = screen.getByRole("button", { name: `Expand ${path}`, exact: true });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    const observed = () =>
      observe.mock.calls.filter(([node]) => node.hasAttribute("data-diff-file-key")).length;
    expect(observed()).toBeGreaterThan(0);
    const beforeRender = observed();
    await screen.rerender(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel
            threadRef={context.threadRef}
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </div>
      </RegistryContext.Provider>,
    );
    expect(observed() - beforeRender).toBe(0);
    await act(() =>
      context.registry.set(
        context.patch,
        AsyncResult.success({
          ...source,
          diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
        }),
      ),
    );
    const loadedToggle = screen.getByRole("button", { name: `Collapse ${path}`, exact: true });
    await expect.element(loadedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("after", { exact: true })).toBeVisible();
    await userEvent.click(loadedToggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  },
);

it("previews a changed image when its file row is expanded", async () => {
  using context = setup("origin/orphan");
  const path = "changed.png";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 0, deletions: 0 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("button", { name: `Expand ${path}`, exact: true }));
  await act(() =>
    context.registry.set(
      context.patch,
      AsyncResult.success({
        ...source,
        diff: `diff --git a/${path} b/${path}\nindex 19fc4a5..fd0af9e 100644\nBinary files a/${path} and b/${path} differ\n`,
      }),
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: `Collapse ${path}`, exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("img", { name: path })).toBeVisible();
});

it("says a turn diff cut off at the server's size limit is incomplete", async () => {
  using context = setup("origin/orphan");
  state.checkpoints = [
    {
      runId: "run",
      checkpointTurnCount: 1,
      checkpointRef: "ref",
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  state.checkpointDiff = {
    diff: "diff --git a/first.txt b/first.txt\n--- a/first.txt\n+++ b/first.txt\n@@ -0,0 +1 @@\n+visible\n\n[truncated]",
  };
  useDiffPanelStore.getState().selectTurn(context.threadRef, RunId.make("run"));
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("first.txt", { exact: true }).first()).toBeVisible();
  await expect
    .element(screen.getByText("This preview exceeds the size limit. Changes shown are incomplete."))
    .toBeVisible();
});

it("[control:quality-diff-block] folds only the chosen repeated block", async () => {
  using context = setup("origin/orphan");
  const runId = RunId.make("repeated-blocks");
  state.checkpoints = [
    {
      runId,
      checkpointTurnCount: 1,
      checkpointRef: "ref",
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  state.checkpointDiff = {
    diff: ["first", "second", "second"]
      .map(
        (line) =>
          `diff --git a/same.txt b/same.txt\n--- a/same.txt\n+++ b/same.txt\n@@ -1 +1 @@\n-before\n+${line}\n`,
      )
      .join(""),
  };
  useDiffPanelStore.getState().selectTurn(context.threadRef, runId);
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  const blocks = () => [...screen.container.querySelectorAll("diffs-container")];
  const expanded = async (expected: boolean[]) => {
    await vi.waitFor(() =>
      expect(
        blocks().map((block) => Boolean(block.shadowRoot?.querySelector("[data-diff]"))),
      ).toEqual(expected),
    );
  };
  await expanded([true, true, true]);
  await vi.waitFor(() => {
    expect(blocks()[0]?.shadowRoot?.querySelector("[data-diff]")?.textContent).toContain("first");
    expect(blocks()[1]?.shadowRoot?.querySelector("[data-diff]")?.textContent).toContain("second");
    expect(blocks()[2]?.shadowRoot?.querySelector("[data-diff]")?.textContent).toContain("second");
  });

  const middle = requirePresent(blocks()[1]);
  const root = requirePresent(middle.shadowRoot);
  await userEvent.click(requirePresent(root.querySelector("[data-diffs-header]")));
  await expanded([true, false, true]);
  await userEvent.click(requirePresent(root.querySelector("[data-title] bdi")));
  await vi.waitFor(() =>
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, context.threadRef),
    ).toMatchObject({ activeSurfaceId: "file:same.txt" }),
  );
  await expanded([true, false, true]);

  requirePresent(middle.querySelector<HTMLButtonElement>("button[aria-expanded]")).focus();
  await userEvent.keyboard("{Enter}");
  await expanded([true, true, true]);
});

it("opens a file from a tool call's diff by the path its agent recorded", async () => {
  using context = setup("origin/orphan");
  // A local thread in a project that is the repository's apps/web folder.
  state.thread = { ...requirePresent(state.thread), worktreePath: null };
  state.project = { workspaceRoot: "/repo/apps/web", repositoryIdentity: { rootPath: "/repo" } };
  const status = AsyncResult.getOrThrow(context.registry.get(state.status));
  state.status = Atom.make(
    AsyncResult.success({ ...status, workingTree: { ...status.workingTree, rootPath: "/repo" } }),
  );
  // Claude's Edit can record a path relative to the workspace, unlike the repository's diffs.
  state.toolCallItem = {
    type: "file_change",
    fileName: "src/a.ts",
    diffStr: "--- src/a.ts\n+++ src/a.ts\n@@ -1 +1 @@\n-before\n+after\n",
  };
  useDiffPanelStore.getState().selectToolCall(context.threadRef, {
    threadId: context.threadRef.threadId,
    itemId: TurnItemId.make("edit"),
    revision: "1",
  });
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByText("src/a.ts", { exact: true }));
  await vi.waitFor(() =>
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, context.threadRef),
    ).toMatchObject({ activeSurfaceId: "file:src/a.ts" }),
  );
});

it.each(["local", "child", "parent"])(
  "[control:sync-fix-51487] restores the saved branch base when the %s run behind a tool call rolls back",
  async (source) => {
    using context = setup("origin/orphan");
    const { threadRef } = context;
    const threadId = source === "local" ? threadRef.threadId : ThreadId.make("child");
    const runId = RunId.make("edit");
    const parentRun = RunId.make("start-child");
    const target = { threadId, itemId: TurnItemId.make("edit"), revision: "1" };
    state.toolCallItem = {
      type: "file_change",
      runId,
      fileName: "src/a.ts",
      diffStr: "--- src/a.ts\n+++ src/a.ts\n@@ -1 +1 @@\n-before\n+after\n",
    };
    function project(rolledBack: boolean) {
      const projection = makeThreadProjectionFixture();
      const status = rolledBack ? "rolled_back" : "completed";
      state.structures.set(threadRef.threadId, {
        projection: {
          ...projection,
          runs: [
            {
              id: source === "local" ? runId : parentRun,
              status: source === "child" ? "completed" : status,
            },
            { id: RunId.make("unrelated"), status: "rolled_back" },
          ],
          subagents: source === "local" ? [] : [{ childThreadId: threadId, runId: parentRun }],
        },
      });
      if (threadId !== threadRef.threadId)
        state.structures.set(threadId, {
          projection: {
            ...projection,
            runs: [{ id: runId, status: source === "child" ? status : "completed" }],
          },
        });
    }
    project(false);
    useDiffPanelStore.getState().selectBranchBaseRef(threadRef, "main");
    useDiffPanelStore.getState().selectToolCall(threadRef, target);
    const panel = () => (
      <RegistryContext.Provider value={context.registry}>
        <DiffPanel
          threadRef={threadRef}
          composerDraftTarget={threadRef}
          workspaceMutationId={null}
          visible
        />
      </RegistryContext.Provider>
    );
    const selected = () => selectThreadDiffPanelSelection(useDiffPanelStore.getState(), threadRef);
    await using screen = await render(panel());
    expect(selected()).toEqual({ kind: "tool-call", ...target });
    project(true);
    await act(() => screen.rerender(panel()));
    expect(selected()).toEqual({ kind: "branch", baseRef: "main" });
  },
);

it("[control:sync-fix-48480-refs] reads local and remote refs only when the comparison menu opens", async () => {
  using context = setup("origin/orphan");
  let localRefReads = 0;
  let remoteRefReads = 0;
  const localRefsValue = context.registry.get(state.localRefs);
  const remoteRefsValue = context.registry.get(state.remoteRefs);
  state.localRefs = Atom.readable(() => {
    localRefReads += 1;
    return localRefsValue;
  });
  state.remoteRefs = Atom.readable(() => {
    remoteRefReads += 1;
    return remoteRefsValue;
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );

  const combobox = screen.getByRole("combobox", { name: /Change comparison target/ });
  await expect.element(combobox).toBeVisible();
  const beforeOpen = [localRefReads, remoteRefReads];

  await userEvent.click(combobox);
  await expect.element(page.getByRole("option", { name: "main", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /origin\/orphan/ })).toBeVisible();
  expect([beforeOpen, [localRefReads, remoteRefReads]]).toEqual([
    [0, 0],
    [1, 1],
  ]);
});

it("[control:sync-fix-48480-hidden] waits for a visible panel to read patches and keeps loaded lines while hidden", async () => {
  using context = setup("origin/orphan");
  const path = "deferred.txt";
  const metadata = preview();
  const first = metadata.sources[0];
  if (!first) throw new Error("Missing branch preview");
  const source = {
    ...first,
    files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
  };
  let reads = 0;
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  state.patch = Atom.readable(() => {
    reads += 1;
    return AsyncResult.success({
      ...source,
      diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
    });
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  const panel = (visible: boolean) => (
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible={visible}
        />
      </div>
    </RegistryContext.Provider>
  );
  await using screen = await render(panel(false));
  const beforeOpen = reads;
  await screen.rerender(panel(true));
  const addedLine = screen.getByText("after", { exact: true });
  await expect.element(addedLine).toBeVisible();
  const afterOpen = reads;
  await screen.rerender(panel(false));
  await expect.element(addedLine).toBeInTheDocument();
  const afterClose = reads;
  await screen.rerender(panel(true));
  await expect.element(addedLine).toBeVisible();
  expect([beforeOpen, afterOpen, afterClose]).toEqual([0, 1, 1]);
});
