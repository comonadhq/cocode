import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  ServerConfig,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestRef,
} from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import appCss from "~/index.css?inline";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { act, fakeTimers, render } from "../../../test/render";

const { permissions, diffReads, configs, displayed } = vi.hoisted(() => {
  const diffReads: string[] = [];
  const displayed: { detail: PullRequestDetailView | null } = { detail: null };
  return {
    permissions: { checkout: true, operate: true },
    diffReads,
    configs: new Map<EnvironmentId, ServerConfig>(),
    displayed,
  };
});

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId: unknown, scope: unknown) =>
    scope === AuthOrchestrationOperateScope ? permissions.operate : permissions.checkout,
  readEnvironmentScope: (_environmentId: unknown, scope: unknown) =>
    scope === AuthOrchestrationOperateScope ? permissions.operate : permissions.checkout,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: () => configs,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    isAllowed: permissions.checkout,
    run: vi.fn(),
    error: null,
  })) as never,
}));
vi.mock(import("./usePullRequestDetail"), async (original) => ({
  ...(await original()),
  usePullRequestDetail: (() => ({
    canWriteSourceControl: permissions.checkout,
    detailQuery: { isPending: false, refresh: vi.fn() },
    activityQuery: { isPending: false, refresh: vi.fn(), error: null },
    activity: null,
    sharedSummary: displayed.detail ?? detail,
    coreDetail: displayed.detail ?? detail,
    detail: displayed.detail ?? detail,
  })) as never,
}));
vi.mock(import("~/state/usePullRequestStack"), async (original) => ({
  ...(await original()),
  usePullRequestStack: (() => ({
    data: null,
    isFresh: true,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn()) as never,
}));
vi.mock("~/state/pullRequests", async (original) => {
  const actual = await original<typeof import("~/state/pullRequests")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const diffs = Atom.family((key: string) =>
    Atom.make(() => {
      diffReads.push(key);
      return AsyncResult.success({
        patch:
          "diff --git a/report.txt b/report.txt\n--- a/report.txt\n+++ b/report.txt\n@@ -1 +1 @@\n-old line\n+new line\n",
        truncated: false,
        nextCursor: null,
      });
    }).pipe(Atom.setIdleTTL(60_000)),
  );
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: (target: unknown) => diffs(JSON.stringify(target)),
    },
  };
});

import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";
import { PullRequestDetailPanel } from "./PullRequestDetailPanel";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "Original description",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "conflicting",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "Unit tests", status: "success", description: null, url: null }],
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
    edit: { changeRequest: true, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

const environmentId = EnvironmentId.make("environment");
const decodeConfig = Schema.decodeSync(ServerConfig);
const draftId = DraftId.make("conflicts-draft");
const panel = (
  attach = false,
  scope: { readonly environmentId: EnvironmentId; readonly reference: PullRequestRef } = {
    environmentId,
    reference: detail,
  },
  visible = true,
) => (
  <PullRequestDetailPanel
    environmentId={scope.environmentId}
    reference={scope.reference}
    visible={visible}
    context="page"
    shortcutsEnabled={false}
    getShortcutContext={() => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    })}
    {...(attach ? { composerDraftTarget: draftId } : {})}
  />
);

function setup() {
  permissions.checkout = true;
  permissions.operate = true;
  diffReads.length = 0;
  configs.clear();
  displayed.detail = null;
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
}

it.each([AuthSourceControlWriteScope, AuthOrchestrationOperateScope])(
  "disables conflict checkout when the connection loses %s",
  async (scope) => {
    setup();
    await using screen = await render(panel());
    const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
    await expect.element(resolve).toBeEnabled();
    if (scope === AuthSourceControlWriteScope) permissions.checkout = false;
    else permissions.operate = false;
    await screen.rerender(panel());
    await expect.element(resolve).toBeDisabled();
  },
);

it("can still add conflict resolution to an existing composer without checkout scopes", async () => {
  setup();
  permissions.checkout = false;
  permissions.operate = false;
  await using screen = await render(panel(true));
  const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
  await expect.element(resolve).toBeEnabled();
  await act(() => resolve.click());
  const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
  expect(draft?.prompt).toContain("conflicts");
  expect(draft?.prompt).toContain(detail.url);
});

it("[control:review-revision-intent] reads Code once on sustained intent for the current revision", async () => {
  setup();
  const firstHead = "a".repeat(40);
  displayed.detail = { ...detail, headSha: firstHead };
  await using screen = await render(panel());
  using _timers = fakeTimers({ now: 0 });
  const code = screen.getByRole("button", { name: "Code", exact: true });
  await expect.element(code).toBeVisible();

  await userEvent.hover(code);
  await act(() => vi.advanceTimersByTime(149));
  expect(diffReads).toEqual([]);
  const peer = {
    environmentId: EnvironmentId.make("paired-environment"),
    reference: {
      projectId: detail.projectId,
      repository: detail.repository,
      number: detail.number,
      host: "gitlab.example.test",
    },
  };
  configs.set(
    peer.environmentId,
    decodeConfig({
      environment: {
        environmentId: peer.environmentId,
        label: "Paired environment",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "1.0.0",
        orchestrationProtocolVersion: 2,
        capabilities: {},
      },
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "cocode_session",
      },
      cwd: "/workspace",
      keybindingsConfigPath: "/workspace/keybindings.json",
      keybindings: [],
      issues: [],
      providers: [],
      availableEditors: [],
      observability: {
        logsDirectoryPath: "/workspace/logs",
        localTracingEnabled: false,
        otlpTracesEnabled: false,
        otlpMetricsEnabled: false,
      },
      settings: {},
    }),
  );
  await screen.rerender(panel(false, peer, false));
  await act(() => vi.advanceTimersByTime(1));
  expect(diffReads).toEqual([]);

  await screen.rerender(panel(false, peer));
  await userEvent.unhover(code);
  await userEvent.hover(code);
  await act(() => vi.advanceTimersByTime(150));
  expect(diffReads.map((key) => JSON.parse(key))).toEqual([
    { environmentId: peer.environmentId, input: { ...peer.reference, cacheHeadSha: firstHead } },
  ]);

  await code.click();
  await expect.element(screen.getByText("report.txt", { exact: true })).toBeVisible();
  expect(diffReads).toHaveLength(1);

  const nextHead = "b".repeat(40);
  displayed.detail = { ...detail, headSha: nextHead, updatedAt: "2026-09-02T00:00:00Z" };
  await screen.rerender(panel(false, peer));
  await expect.element(screen.getByText("report.txt", { exact: true })).toBeVisible();
  expect(diffReads.map((key) => JSON.parse(key)).at(-1)).toEqual({
    environmentId: peer.environmentId,
    input: { ...peer.reference, cacheHeadSha: nextHead },
  });
  expect(diffReads).toHaveLength(2);
});

it("keeps a screen reader's place when scrolling the description condenses the header", async () => {
  setup();
  displayed.detail = {
    ...detail,
    body: Array.from({ length: 80 }, (_, line) => `Line ${line}`).join("\n\n"),
  };
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const controller = createWorkspaceFocusController(document);
  using _controller = { [Symbol.dispose]: () => controller.dispose() };
  await using screen = await render(
    <div {...workspaceAreaProps("pull-requests", 1)} className="flex h-[600px] flex-col">
      {panel()}
    </div>,
  );
  const openOnHost = screen.getByRole("button", { name: "Open pull request #1 on host" });
  await expect.element(openOnHost).toBeVisible();
  const expanded = openOnHost.element() as HTMLButtonElement;
  expanded.focus();
  await expect.element(screen.getByText("Line 79")).toBeInTheDocument();
  let scroller = screen.getByText("Line 79").element().parentElement;
  while (scroller && getComputedStyle(scroller).overflowY !== "auto") {
    scroller = scroller.parentElement;
  }
  using _timers = fakeTimers();
  using moves = vi.spyOn(HTMLElement.prototype, "focus");
  // Browse mode scrolls a heading into view without moving DOM focus.
  await act(() => {
    scroller!.scrollTop = scroller!.scrollHeight;
  });
  await vi.waitFor(() => expect(expanded.closest("[inert]")).not.toBeNull());
  await act(() => vi.advanceTimersToNextFrame());
  // A programmatic focus() pulls the screen reader's browse cursor back to the header.
  expect(moves).not.toHaveBeenCalled();
});
