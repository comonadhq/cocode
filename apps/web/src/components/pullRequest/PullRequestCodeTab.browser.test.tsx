import { toastManager } from "../ui/toast";
import { resolveDiffReviewAnchor } from "~/reviewCommentContext";
import { expectPreviewPaging } from "../../../test/previewKeys";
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
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";

vi.mock(import("~/reviewCommentContext"), { spy: true });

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
    makeTestFileDiffAtom: (isRefreshed: () => boolean) =>
      Atom.make(() =>
        AsyncResult.success({
          patch:
            filePatch("early-0.ts") +
            filePatch("early-1.test.ts", "testOnly()") +
            filePatch("early-2.generated.ts") +
            (isRefreshed() ? filePatch("early-3.ts") : ""),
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
const { diffAtom, whitespaceOnlyDiffAtom, onlyTestFilesDiffAtom, pagedDiffAtom } = diffFixtures;

const mocks = vi.hoisted(() => {
  const requestedFiles: Array<{ readonly path: string; readonly expectedHeadSha?: string }> = [];
  return {
    paged: false,
    shortPages: false,
    withTestFile: false,
    testFileDiffAtom: diffFixtures.makeTestFileDiffAtom(() => false),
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
        return mocks.withTestFile ? mocks.testFileDiffAtom : diffAtom;
      }) as never,
      diffFiles: (_target, paths) =>
        paths.length === 0 ? diffFixtures.noFileResultsAtom : diffFixtures.fileResultsAtom,
    },
  };
});
import { render } from "../../../test/render";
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
  mocks.testFileDiffAtom = diffFixtures.makeTestFileDiffAtom(() => mocks.refreshed);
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
    environmentId={EnvironmentId.make(expect.getState().currentTestName ?? "environment")}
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

it("[control:sync-fix-49862] lists the latest GitHub commit first when two timestamps match", async () => {
  setup({ paged: false });
  const container = document.createElement("div");
  container.className = "h-[500px] w-[900px]";
  const commits = ["Earlier change", "Later change"].map((messageHeadline, index) => ({
    oid: String(index + 1).repeat(40),
    messageHeadline,
    committedDate: "2026-09-01T00:00:00Z",
    changedFiles: 1,
  }));
  await using screen = await render(
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make(expect.getState().currentTestName ?? "environment")}
      reference={detail}
      detail={{ ...detail, commits }}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
    />,
    { container },
  );
  await screen.getByRole("button", { name: "Diff scope: All commits" }).click();
  const items = page.getByRole("menuitemradio");
  await expect.element(items.nth(1)).toHaveTextContent("Later change2222222");
  await expect.element(items.nth(2)).toHaveTextContent("Earlier change1111111");
});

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

it("[control:sync-fix-51641] keeps paging in the requested file when the Code tab opens", async () => {
  setup({ paged: true });
  const container = pagedContainer();
  await using screen = await render(tab(0, { path: "early-39.ts", nonce: 1 }), { container });

  await expectFileHeaderShown(screen, container, "early-39.ts");
  expectPreviewPaging(container.querySelector<HTMLElement>(".diff-render-surface"));
});

// regression: #42199 an agent's push re-keyed every file and dropped the comment being typed
it("[control:sync-fix-50527] explains an invalid selection once and keeps an unfinished inline comment when a background refresh changes another file", async () => {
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
      environmentId={EnvironmentId.make(expect.getState().currentTestName ?? "environment")}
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
  {
    using _anchor = vi.mocked(resolveDiffReviewAnchor).mockReturnValue(null);
    using toast = vi.spyOn(toastManager, "add");
    const line = root.querySelector<HTMLElement>('[data-column-number="2"]');
    if (!line) throw new Error("Missing line 2");
    await userEvent.click(line);
    expect(toast.mock.calls).toEqual([
      [{ type: "info", title: "Comments must be anchored to a line within the diff." }],
    ]);
  }
  await userEvent.click(root.querySelector<HTMLElement>('[data-column-number="1"]')!);
  const input = () => screen.getByRole("textbox", { name: "Comment on lines early-0.ts:1" });
  await input().fill("Unsent review note");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent review note");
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
      environmentId={EnvironmentId.make(expect.getState().currentTestName ?? "environment")}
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

it.each([
  { control: "[control:sync-fix-49890]", button: "Reply", label: "Reply to this conversation" },
  { control: "[control:sync-fix-50011]", button: "Edit comment", label: "Edit comment" },
])("$control keeps the $button draft across refreshes until Cancel", async ({ button, label }) => {
  setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread-1",
        path: "early-0.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Please rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
            canEdit: true,
          },
        ],
      },
    ],
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, reply: true },
      edit: { changeRequest: false, comment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={EnvironmentId.make(expect.getState().currentTestName ?? "environment")}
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
  await expect.element(screen.getByText("3 files", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: button, exact: true }).click();
  const input = () => screen.getByRole("textbox", { name: label });
  await input().fill("    Unsent review draft");
  await expect.element(input()).toHaveValue("    Unsent review draft");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(input().query()).not.toBeNull());
  await expect.element(input()).toHaveValue("    Unsent review draft");

  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  mocks.refreshed = false;
  await screen.rerender(reviewTab(2));
  await expect.element(screen.getByText("3 files", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: button, exact: true })).toBeVisible();
  await expect.element(input()).not.toBeInTheDocument();
});

it("[control:sync-fix-50688-code] keeps an expanded file expanded when remounted, as after a thread switch", async () => {
  setup({ paged: false });
  {
    const container = document.createElement("div");
    container.className = "flex h-[700px] w-[900px]";
    await using screen = await render(tab(0), { container });
    const expand = screen.getByRole("button", { name: "Expand diff", exact: true });
    await expect.element(expand).toHaveAttribute("aria-expanded", "false");
    await expand.click();
    await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  }

  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Collapse diff", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

it("[control:sync-fix-50688-code-position] comes back at the diff scroll position it left when remounted", async () => {
  setup({ paged: true });
  const surface = () => requirePresent(document.querySelector<HTMLElement>(".diff-render-surface"));
  {
    await using screen = await render(tab(0), { container: pagedContainer() });
    await expect.element(screen.getByText("early-0.ts", { exact: true })).toBeVisible();
    surface().scrollTop = 600;
    surface().dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
  }

  await using screen = await render(tab(0), { container: pagedContainer() });
  await expect.element(screen.getByText(/\.ts$/).first()).toBeInTheDocument();
  await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
});
