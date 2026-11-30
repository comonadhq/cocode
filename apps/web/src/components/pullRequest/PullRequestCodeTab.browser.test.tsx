import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestDiffResult,
  type PullRequestFileViewedState,
} from "@cocode/contracts";
import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests, persistClientSettingsPatch } from "../../hooks/useSettings";
import { setAppearanceMode } from "../../hooks/useTheme";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";

const diffFixtures = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const filePatch = (path: string, addition = "after()") =>
    [
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -1,6 +1,6 @@",
      "-before()",
      `+${addition}`,
      " one()",
      " two()",
      " three()",
      " four()",
      " five()",
      "",
    ].join("\n");
  const firstPage: PullRequestDiffResult = {
    patch: filePatch("a.ts"),
    truncated: false,
    nextCursor: null,
  };
  const pagedDiffAtom = Atom.family((shortPages: boolean) => {
    const first: PullRequestDiffResult = {
      patch: Array.from({ length: shortPages ? 2 : 40 }, (_, index) =>
        filePatch(index === 1 ? "early-1.test.ts" : `early-${index}.ts`),
      ).join(""),
      truncated: true,
      nextCursor: "page-2",
    };
    const second: PullRequestDiffResult = {
      patch: (shortPages ? filePatch("late.ts") : "") + filePatch("late.test.ts"),
      truncated: false,
      nextCursor: null,
    };
    return Atom.family((cursor: string) =>
      Atom.make(AsyncResult.success(cursor === "page-2" ? second : first)),
    );
  });
  const withheldPage: PullRequestDiffResult = {
    patch: "diff --git a/large.ts b/large.ts\n--- a/large.ts\n+++ b/large.ts\n",
    truncated: true,
    nextCursor: null,
    withheldFilePaths: ["large.ts"],
    withheldFilesReadable: true,
  };
  const fileAtom = Atom.make(() =>
    AsyncResult.success<PullRequestDiffResult>({
      patch: filePatch("large.ts"),
      truncated: false,
      nextCursor: null,
    }),
  );
  return {
    // An environment query whose refetch returns equal content hands back the previous value
    // itself, so a refresh publishes a new result around the very same page.
    diffAtom: Atom.make(() => AsyncResult.success(firstPage)),
    whitespaceOnlyDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.ts", "  before()") }),
    ),
    onlyTestFilesDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.test.ts") }),
    ),
    testFileDiffAtom: Atom.make(() =>
      AsyncResult.success({
        patch:
          filePatch("early-0.ts") +
          filePatch("early-1.test.ts", "testOnly()") +
          filePatch("early-2.generated.ts") +
          (mocks.refreshed ? filePatch("early-3.ts") : ""),
        truncated: false,
        nextCursor: null,
      }),
    ),
    pagedDiffAtom,
    withheldPageAtom: Atom.make(() => AsyncResult.success(withheldPage)),
    fileAtom,
    fileResultsAtom: Atom.make((get) => [get(fileAtom)]),
    noFileResultsAtom: Atom.make(() => []),
  };
});
const { diffAtom, whitespaceOnlyDiffAtom, onlyTestFilesDiffAtom, testFileDiffAtom, pagedDiffAtom } =
  diffFixtures;

const mocks = vi.hoisted(() => {
  const requestedFiles: Array<{ readonly path: string; readonly expectedHeadSha?: string }> = [];
  return {
    paged: false,
    shortPages: false,
    withTestFile: false,
    onlyTestFiles: false,
    whitespaceOnly: false,
    refreshed: false,
    withheld: false,
    requestedFiles,
    diffCommits: [] as Array<string | undefined>,
    viewedStates: null as ReadonlyMap<string, PullRequestFileViewedState> | null,
    viewedListeners: new Set<() => void>(),
  };
});

function deliverViewedStates(states: ReadonlyMap<string, PullRequestFileViewedState>) {
  mocks.viewedStates = states;
  for (const listener of mocks.viewedListeners) listener();
}

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn()) as never,
}));
vi.mock(import("./usePullRequestFilesViewed"), async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.viewedListeners.add(listener);
    return () => mocks.viewedListeners.delete(listener);
  };
  return {
    usePullRequestFilesViewed: () => {
      const states = useSyncExternalStore(subscribe, () => mocks.viewedStates);
      return {
        enabled: states !== null,
        viewedCount:
          states === null ? 0 : [...states.values()].filter((state) => state === "viewed").length,
        isViewed: (path: string) => states?.get(path) === "viewed",
        isStale: (path: string) => states?.get(path) === "dismissed",
        setViewed: (path: string, viewed: boolean) =>
          deliverViewedStates(
            new Map(mocks.viewedStates).set(path, viewed ? "viewed" : "unviewed"),
          ),
        truncated: false,
        error: null,
        refresh: () => {},
      };
    },
  };
});
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: (({
        input,
      }: {
        input: { cursor?: string; commit?: string; path?: string; expectedHeadSha?: string };
      }) => {
        if (input.path !== undefined) {
          mocks.requestedFiles.push({
            path: input.path,
            ...(input.expectedHeadSha === undefined
              ? {}
              : { expectedHeadSha: input.expectedHeadSha }),
          });
          return diffFixtures.fileAtom;
        }
        mocks.diffCommits.push(input.commit);
        if (mocks.withheld) return diffFixtures.withheldPageAtom;
        if (mocks.paged) return pagedDiffAtom(mocks.shortPages)(input.cursor ?? "first");
        if (mocks.onlyTestFiles) return onlyTestFilesDiffAtom;
        if (mocks.whitespaceOnly) return whitespaceOnlyDiffAtom;
        return mocks.withTestFile ? testFileDiffAtom : diffAtom;
      }) as never,
      diffFiles: (_target, paths) =>
        paths.length === 0 ? diffFixtures.noFileResultsAtom : diffFixtures.fileResultsAtom,
    },
  };
});

import { WorkerPoolManager } from "@pierre/diffs/worker";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";
import { act, render, stubGlobal } from "../../../test/render";
import PullRequestCodeTab from "./PullRequestCodeTab";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: false, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

function setup({ paged, withheld = false }: { paged: boolean; withheld?: boolean }) {
  window.localStorage.removeItem("cocode.diffHideTestFiles");
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  mocks.paged = paged;
  mocks.shortPages = false;
  mocks.withTestFile = false;
  mocks.onlyTestFiles = false;
  mocks.whitespaceOnly = false;
  mocks.refreshed = false;
  mocks.withheld = withheld;
  mocks.requestedFiles.length = 0;
  mocks.diffCommits = [];
  mocks.viewedStates = null;
  mocks.viewedListeners.clear();
}

const tab = (
  refreshToken: number,
  revealRequest: { readonly path: string; readonly nonce: number } | null = null,
  revealUrl?: string,
  onRevealSettled?: (url: string) => void,
  headSha?: string,
) => (
  <PullRequestCodeTab
    scrollerRef={() => {}}
    environmentId={EnvironmentId.make("environment")}
    reference={detail}
    detail={{
      ...detail,
      ...(headSha === undefined ? {} : { headSha }),
      changedFiles: mocks.paged ? (mocks.shortPages ? 4 : 41) : 1,
      capabilities: { ...detail.capabilities, viewedFiles: "host" },
    }}
    selectedCommitOid={null}
    onSelectedCommitChange={() => {}}
    onRefresh={() => {}}
    refreshToken={refreshToken}
    revealRequest={revealRequest}
    revealUrl={revealUrl}
    onRevealSettled={onRevealSettled}
  />
);

it("loads the selected withheld patch for the displayed review head", async () => {
  setup({ paged: false, withheld: true });
  const headSha = "a".repeat(40);
  const container = pagedContainer();
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Expand diff" }).click();
  const load = screen.getByRole("button", { name: "Load diff" });
  await expect
    .element(screen.getByText("Diff too large to display.", { exact: true }))
    .toBeVisible();
  await expect.element(load).not.toBeInTheDocument();
  await screen.rerender(tab(0, null, undefined, undefined, headSha));
  await expect.element(load).toBeVisible();
  expect(mocks.requestedFiles).toEqual([]);
  await load.click();
  await expect.element(screen.getByText("after()", { exact: true })).toBeVisible();
  expect(mocks.requestedFiles).toEqual([{ path: "large.ts", expectedHeadSha: headSha }]);
});

it("keeps the diff after a refresh that brings back the same page", async () => {
  setup({ paged: false });
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();

  await screen.rerender(tab(1));

  await expect
    .element(screen.getByText("This pull request has no file changes."))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
});

it("can show test files again from the narrow Code tab empty state", async () => {
  setup({ paged: false });
  mocks.onlyTestFiles = true;
  const container = document.createElement("div");
  container.className = "h-[700px] w-[429px]";
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Hide test files", exact: true }).click();

  await expect.element(screen.getByText("1 test file hidden", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Show test files", exact: true }).click();
  await expect.element(screen.getByText("a.test.ts", { exact: true }).first()).toBeVisible();
});

it("[control:reader-viewed-fold] follows a dismissed Viewed mark and the reader choice", async () => {
  setup({ paged: false });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  mocks.viewedStates = new Map();
  await using screen = await render(tab(0), { container: pagedContainer() });
  const toggle = screen.getByRole("checkbox", { name: "Viewed" });
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toBeChecked();
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toBeVisible();

  deliverViewedStates(new Map([["a.ts", "dismissed"]]));
  await expect.element(screen.getByRole("checkbox", { name: "Changed" })).not.toBeChecked();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();

  deliverViewedStates(new Map([["a.ts", "viewed"]]));
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Expand all files", exact: true }).click();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
});

it("keeps a revealed file open when its Viewed mark loads afterwards", async () => {
  setup({ paged: false });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  mocks.viewedStates = new Map();
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0, { path: "a.ts", nonce: 1 }), { container });
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();

  deliverViewedStates(new Map([["a.ts", "viewed"]]));
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).toBeChecked();

  await expect
    .element(screen.getByRole("button", { name: "Collapse diff" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
});

function pagedContainer() {
  const container = document.createElement("div");
  container.className = "flex h-[500px] w-[900px]";
  return container;
}

async function expectFileHeaderShown(
  screen: Awaited<ReturnType<typeof render>>,
  container: HTMLElement,
  path: string,
) {
  const header = screen.getByText(path, { exact: true }).first();
  await expect.element(header).toBeInTheDocument();
  await vi.waitFor(() => {
    const bounds = container.querySelector(".diff-render-surface")!.getBoundingClientRect();
    const { top, bottom } = header.element().getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(bounds.top);
    expect(bottom).toBeLessThanOrEqual(bounds.bottom);
  });
}

it("scrolls to a file asked for as the tab opens", async () => {
  setup({ paged: true });
  const container = pagedContainer();
  await using screen = await render(tab(0, { path: "early-39.ts", nonce: 1 }), { container });

  await expectFileHeaderShown(screen, container, "early-39.ts");
});

it("pages forward to a file asked for that is not loaded yet, then scrolls to it", async () => {
  setup({ paged: true });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: true });
  using _preferences = {
    [Symbol.dispose]() {
      window.localStorage.removeItem("cocode.diffHideTestFiles");
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const container = pagedContainer();
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("early-0.ts", { exact: true }).first()).toBeVisible();
  await screen.getByRole("button", { name: "Hide test files" }).click();

  const url = `${detail.url}/files#diff-${bytesToHex(sha256(new TextEncoder().encode("late.test.ts")))}R4-R5`;
  const settled = vi.fn();
  await screen.rerender(tab(0, null, url, settled));

  await expectFileHeaderShown(screen, container, "late.test.ts");
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(url));
  await screen.rerender(tab(0, { path: "early-0.ts", nonce: 1 }));
  await expectFileHeaderShown(screen, container, "early-0.ts");
  await screen.rerender(tab(0, { path: "early-0.ts", nonce: 1 }, url, settled));
  await expectFileHeaderShown(screen, container, "late.test.ts");
});

it("keeps a linked test file expanded when a refresh changes the rest of the diff", async () => {
  setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: true });
  using _preferences = {
    [Symbol.dispose]() {
      window.localStorage.removeItem("cocode.diffHideTestFiles");
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Hide test files" }).click();

  const path = "early-1.test.ts";
  const url = `${detail.url}/files#diff-${bytesToHex(sha256(new TextEncoder().encode(path)))}`;
  const settled = vi.fn();
  await screen.rerender(tab(0, null, url, settled));
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(url));
  await screen.rerender(tab(0));
  const testLine = screen.getByText("testOnly()", { exact: true });
  await expect.element(testLine).toBeVisible();

  mocks.refreshed = true;
  await screen.rerender(tab(1));
  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(testLine).toBeVisible();
});

// regression: #42199 an agent's push re-keyed every file and dropped the comment being typed
it("keeps an unfinished inline comment when a background refresh changes another file", async () => {
  setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable = {
    ...detail,
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, inlineComment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make("environment")}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  const header = screen.getByText("early-0.ts", { exact: true }).first();
  await expect.element(header).toBeVisible();
  const root = header.element().getRootNode() as ShadowRoot;
  await userEvent.click(root.querySelector<HTMLElement>('[data-column-number="1"]')!);
  const input = () => screen.getByRole("textbox", { name: "Comment on lines early-0.ts:1" });
  await input().fill("Unsent review note");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent review note");
});

// regression: a source file's fold was keyed by the whole patch's hash, so any refresh dropped it
it("keeps a source file expanded when a background refresh changes another file", async () => {
  setup({ paged: false });
  mocks.withTestFile = true;
  // Its own registry, so the refreshed patch an earlier test cached is not the starting diff.
  const backgroundTab = (backgroundRefreshToken: number) => (
    <RegistryProvider>
      <PullRequestCodeTab
        scrollerRef={() => {}}
        environmentId={EnvironmentId.make("environment")}
        reference={detail}
        detail={detail}
        selectedCommitOid={null}
        onSelectedCommitChange={() => {}}
        onRefresh={() => {}}
        backgroundRefreshToken={backgroundRefreshToken}
      />
    </RegistryProvider>
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(backgroundTab(0), { container });
  await expect.element(screen.getByText("3 files", { exact: true })).toBeVisible();
  const diffToggle = async (path: string) => {
    const header = screen.getByText(path, { exact: true }).first();
    await expect.element(header).toBeVisible();
    const { host } = header.element().getRootNode() as ShadowRoot;
    return page.elementLocator(host).getByRole("button", { name: /^(Expand|Collapse) diff$/ });
  };
  const toggle = await diffToggle("early-0.ts");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");

  mocks.refreshed = true;
  await screen.rerender(backgroundTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(await diffToggle("early-0.ts")).toHaveAttribute("aria-expanded", "true");
});

// Two short pages of a source and a test file each; the next page loads only through the file tree.
async function renderShortPages(stack: AsyncDisposableStack) {
  setup({ paged: true });
  mocks.shortPages = true;
  mocks.viewedStates = new Map([["late.ts", "viewed"]]);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  stack.defer(() => {
    window.localStorage.removeItem("cocode.diffHideTestFiles");
    window.localStorage.removeItem("cocode.pullRequestFileTreeOpen");
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  });
  stack.use(
    stubGlobal(
      "IntersectionObserver",
      class extends IntersectionObserver {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super(options?.rootMargin === "240px" ? () => {} : callback, options);
        }
      },
    ),
  );
  const container = document.createElement("div");
  container.className = "h-[1000px] w-[900px]";
  const screen = stack.use(await render(tab(0), { container }));
  const loadNextPage = async () => {
    await screen.getByRole("button", { name: "Show file tree", exact: true }).click();
    const loadMore = screen.getByRole("button", { name: "Load more files", exact: true });
    await loadMore.click();
    await expect.element(loadMore).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Hide file tree", exact: true }).click();
  };
  // The later page sits at the bottom of the list, which grows as expanded files render.
  const diffToggle = async (path: string) => {
    const scroller = container.querySelector(".diff-render-surface")!;
    const header = await vi.waitFor(() => {
      scroller.scrollTop = scroller.scrollHeight;
      return screen.getByText(path, { exact: true }).element();
    });
    const { host } = header.getRootNode() as ShadowRoot;
    return page.elementLocator(host).getByRole("button", { name: /^(Expand|Collapse) diff$/ });
  };
  const filter = screen.getByRole("button", { name: "Hide test files" });
  return { screen, loadNextPage, diffToggle, filter };
}

it("keeps a later test file folded by hand through a refresh and bulk toggles while hidden", async () => {
  await using stack = new AsyncDisposableStack();
  const { screen, loadNextPage, diffToggle, filter } = await renderShortPages(stack);
  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("1 / 4", { exact: true })).toBeVisible();
  await loadNextPage();
  await expect.element(screen.getByText("1 / 4", { exact: true })).toBeVisible();
  const lateTest = await diffToggle("late.test.ts");
  await lateTest.click();
  await expect.element(lateTest).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  await expect.element(screen.getByText("1 / 2", { exact: true })).toBeVisible();

  // A refresh drops the loaded later page, so the bulk toggles below run without it.
  await screen.rerender(tab(1));
  await expect.element(screen.getByText("1 test file hidden", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Collapse all files", exact: true }).click();
  await screen.getByRole("button", { name: "Expand all files", exact: true }).click();
  await loadNextPage();
  await filter.click();

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(await diffToggle("late.test.ts")).toHaveAttribute("aria-expanded", "false");
});

it("never requests the diff of a selected commit the pull request no longer has", async () => {
  setup({ paged: false });
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  // The timeline can open a commit that a force-push removed from the pull request.
  await using screen = await render(
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make("environment")}
      reference={detail}
      detail={{
        ...detail,
        commits: [
          {
            oid: "kept",
            messageHeadline: "Kept commit",
            committedDate: "2026-09-01T00:00:00Z",
          },
        ],
      }}
      selectedCommitOid="gone"
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
    />,
    { container },
  );

  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Diff scope: All commits" }))
    .toBeVisible();
  expect(mocks.diffCommits).not.toContain("gone");
});

it("answers a commit's diff link only once that commit's diff is shown", async () => {
  setup({ paged: true });
  mocks.viewedStates = new Map([
    ["early-0.ts", "viewed"],
    ["late.test.ts", "viewed"],
  ]);
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  const oid = "c".repeat(40);
  const withCommit = {
    ...detail,
    changedFiles: 70,
    capabilities: { ...detail.capabilities, viewedFiles: "host" as const },
    commits: [
      {
        oid,
        messageHeadline: "Linked commit",
        committedDate: "2026-09-01T00:00:00Z",
        changedFiles: 41,
      },
    ],
  };
  const url = `${detail.url}/commits/${oid}#diff-${bytesToHex(sha256(new TextEncoder().encode("early-0.ts")))}R2`;
  const settled = vi.fn();
  const scoped = (selectedCommitOid: string | null, revealUrl?: string) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make("environment")}
      reference={detail}
      detail={withCommit}
      selectedCommitOid={selectedCommitOid}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      revealUrl={revealUrl}
      onRevealSettled={settled}
    />
  );
  await using screen = await render(scoped(null), { container });
  await expect.element(screen.getByText("70 files", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("2 / 70", { exact: true })).toBeVisible();

  await screen.rerender(scoped(null, url));
  expect(settled).not.toHaveBeenCalled();
  await screen.rerender(scoped(oid, url));
  await expect.element(screen.getByText("41 files", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("1+ / 41", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(url));
});

it("hides a resolved conversation behind avatars on its line until they are clicked", async () => {
  setup({ paged: false });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  const comment = {
    author: { login: "reviewer", name: null, avatarUrl: null },
    body: "Rename this.",
    createdAt: "2026-09-01T00:00:00Z",
    url: null,
  };
  const withThread = (isResolved: boolean, oldSideToo = false) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make("environment")}
      reference={detail}
      detail={{
        ...detail,
        capabilities: {
          ...detail.capabilities,
          review: { ...detail.capabilities.review, reply: true },
        },
        viewerPermissions: { ...detail.viewerPermissions, comment: true },
        reviewThreads: [
          {
            id: "thread",
            path: "a.ts",
            line: 3,
            side: "right",
            isResolved,
            isOutdated: false,
            comments: [{ id: "comment", ...comment }],
          },
          ...(oldSideToo
            ? [
                {
                  id: "old-side",
                  path: "a.ts",
                  line: 3,
                  side: "left" as const,
                  isResolved: true,
                  isOutdated: false,
                  comments: [{ id: "old-side-comment", ...comment }],
                },
              ]
            : []),
        ],
      }}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
    />
  );
  await using screen = await render(withThread(true), { container });
  const marker = screen.getByRole("button", { name: "Resolved conversation", exact: true });
  const card = (state: string) => screen.getByRole("button", { name: `${state} · 1 comment` });
  const reply = () => screen.getByRole("textbox", { name: "Reply to this conversation" });

  await expect.element(marker).toHaveAttribute("aria-expanded", "false");
  await expect.element(card("Resolved")).not.toBeInTheDocument();

  await marker.click();
  await expect.element(marker).toHaveAttribute("aria-expanded", "true");
  await expect.element(card("Resolved")).toHaveAttribute("aria-expanded", "true");
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("Unsent");

  await marker.click();
  await expect.element(card("Resolved")).not.toBeInTheDocument();
  await marker.click();
  await expect.element(reply()).toHaveValue("Unsent");
  await marker.click();

  await screen.rerender(withThread(false));
  await expect.element(card("Open")).toBeVisible();
  await screen.rerender(withThread(true));
  await expect.element(card("Resolved")).toBeVisible();

  await screen.rerender(withThread(true, true));
  await expect
    .element(screen.getByRole("button", { name: "2 resolved conversations" }))
    .toBeVisible();
});

it("keeps an unsent reply when the appearance switches between light and dark", async () => {
  setup({ paged: false });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  setAppearanceMode("dark");
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      setAppearanceMode("system");
    },
  };
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make("environment")}
      reference={detail}
      detail={{
        ...detail,
        capabilities: {
          ...detail.capabilities,
          review: { ...detail.capabilities.review, reply: true },
        },
        viewerPermissions: { ...detail.viewerPermissions, comment: true },
        reviewThreads: [
          {
            id: "thread",
            path: "a.ts",
            line: 3,
            side: "right",
            isResolved: false,
            isOutdated: false,
            comments: [
              {
                id: "comment",
                author: { login: "reviewer", name: null, avatarUrl: null },
                body: "Rename this.",
                createdAt: "2026-09-01T00:00:00Z",
                url: null,
              },
            ],
          },
        ],
      }}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
    />,
    { container },
  );
  const reply = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("Unsent");

  setAppearanceMode("light");

  await expect.element(reply()).toHaveValue("Unsent");
});

it("hands panel focus from the loading diff to the diff once the diff workers start", async () => {
  setup({ paged: false });
  let start = () => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  using isInitialized = vi
    .spyOn(WorkerPoolManager.prototype, "isInitialized")
    .mockReturnValue(false);
  using initialize = vi.spyOn(WorkerPoolManager.prototype, "initialize").mockReturnValue(started);
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  // A conversation off the diff puts a panel where the loading body was, which could reuse its node.
  const withOrphan: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread",
        path: "gone.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
  };
  await using screen = await render(
    <div {...workspaceAreaProps("panel", 4, "Workspace panel")} className="flex flex-1">
      <PullRequestCodeTab
        scrollerRef={() => {}}
        environmentId={EnvironmentId.make("environment")}
        reference={detail}
        detail={withOrphan}
        selectedCommitOid={null}
        onSelectedCommitChange={() => {}}
        onRefresh={() => {}}
      />
    </div>,
    { container },
  );
  const focus = createWorkspaceFocusController(document);
  using _focus = { [Symbol.dispose]: focus.dispose };
  await expect.element(screen.getByText("Loading pull request diff...")).toBeVisible();
  expect(focus.focus("panel")).toBe(true);

  isInitialized.mockRestore();
  initialize.mockRestore();
  start();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(container.querySelector(".diff-render-surface")),
  );
});

it("follows whitespace setting changes until the tab toggle overrides it", async () => {
  setup({ paged: false });
  mocks.whitespaceOnly = true;
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    diffFilesCollapsed: false,
    diffIgnoreWhitespace: true,
  });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const setIgnoreWhitespace = (diffIgnoreWhitespace: boolean) =>
    act(() => persistClientSettingsPatch({ diffIgnoreWhitespace }, async () => {}));
  const container = document.createElement("div");
  container.className = "h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  const changedLines = () =>
    container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelectorAll('[data-line][data-line-type="change-addition"]').length ?? 0;

  await expect
    .element(screen.getByRole("button", { name: "Show whitespace changes" }))
    .toBeVisible();
  expect(changedLines()).toBe(0);

  await setIgnoreWhitespace(false);
  await expect
    .element(screen.getByRole("button", { name: "Hide whitespace changes" }))
    .toBeVisible();
  await vi.waitFor(() => expect(changedLines()).toBe(1));

  await screen.getByRole("button", { name: "Hide whitespace changes" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Show whitespace changes" }))
    .toBeVisible();
  await vi.waitFor(() => expect(changedLines()).toBe(0));

  await setIgnoreWhitespace(true);
  await setIgnoreWhitespace(false);
  await expect
    .element(screen.getByRole("button", { name: "Show whitespace changes" }))
    .toBeVisible();
  expect(changedLines()).toBe(0);
});
