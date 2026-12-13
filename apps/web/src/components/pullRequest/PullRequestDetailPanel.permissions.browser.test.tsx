import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { PULL_REQUEST_ACTIVITY_STALE_TIME_MS } from "@cocode/client-runtime/state/pull-requests";
import { ToastProvider } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { pullRequestEnvironment } from "~/state/pullRequests";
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
import { page, userEvent } from "vite-plus/test/browser";
import appCss from "~/index.css?inline";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { isMacPlatform } from "~/lib/utils";
import { act, fakeTimers, render } from "../../../test/render";

const { command, executeQuery, permissions, diffReads, configs, displayed } = vi.hoisted(() => {
  const diffReads: string[] = [];
  const displayed: { detail: PullRequestDetailView | null } = { detail: null };
  return {
    command: vi.fn(),
    executeQuery: vi.fn(),
    permissions: { checkout: true, operate: true },
    diffReads,
    configs: new Map<EnvironmentId, ServerConfig>(),
    displayed,
  };
});

vi.mock("@cocode/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@cocode/client-runtime/state/runtime")>()),
  executeAtomQuery: (...args: unknown[]) => executeQuery(...args),
}));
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
    activityQuery: { isPending: false, refresh: vi.fn(), error: null, dataUpdatedAt: 100 },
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
  useAtomCommand: (() => command) as never,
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
  shortcutsEnabled = false,
  revealUrl?: string,
) => (
  <PullRequestDetailPanel
    environmentId={scope.environmentId}
    reference={scope.reference}
    visible={visible}
    context="page"
    shortcutsEnabled={shortcutsEnabled}
    getShortcutContext={() => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    })}
    {...(revealUrl === undefined ? {} : { revealUrl })}
    {...(attach ? { composerDraftTarget: draftId } : {})}
  />
);

function setup() {
  permissions.checkout = true;
  permissions.operate = true;
  diffReads.length = 0;
  configs.clear();
  displayed.detail = null;
  command.mockReset();
  executeQuery.mockReset();
  appAtomRegistry.set(
    pullRequestEnvironment.activity({ environmentId, input: detail }),
    AsyncResult.initial(false),
  );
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

it("keeps a merge and a review on the head the reader was shown until they load new commits", async () => {
  setup();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const at = (headSha: string): PullRequestDetailView => ({
    ...detail,
    headSha,
    mergeability: "mergeable",
    mergeCapabilities: { merge: false, squash: true, rebase: false },
    capabilities: {
      ...detail.capabilities,
      actions: ["merge"],
      mergeMethods: ["squash"],
      review: { ...detail.capabilities.review, verdicts: ["approve"] },
    },
    viewerPermissions: { ...detail.viewerPermissions, actions: ["merge"], verdicts: ["approve"] },
  });
  const sent = (key: "action" | "verdict") =>
    command.mock.calls.flatMap(([call]) =>
      call?.input?.[key] === undefined ? [] : [call.input.expectedHeadSha],
    );
  const merge = async () => {
    await screen.getByRole("button", { name: "Squash and merge" }).click();
    await screen.getByRole("button", { name: "Confirm merge?" }).click();
  };
  displayed.detail = at("shown-head");
  await using screen = await render(panel());
  await expect.element(screen.getByRole("button", { name: "Squash and merge" })).toBeVisible();
  // A background refresh brings a push the reader has not looked at.
  displayed.detail = at("pushed-head");
  await screen.rerender(panel());
  await expect.element(screen.getByText(/still applies to shown-h/)).toBeVisible();
  await merge();
  await screen.getByRole("button", { name: "Review pull request" }).click();
  // The composer popup is portalled outside the rendered tree.
  await page.getByRole("button", { name: "Submit review" }).click();
  await vi.waitFor(() => expect(sent("verdict")).toEqual(["shown-head"]));
  expect(sent("action")).toEqual(["shown-head"]);

  // The pin moves once the reload has been asked of the host, not at the click.
  const reload = Promise.withResolvers<{ _tag: "Success"; value: undefined }>();
  command.mockImplementation((call) =>
    call?.input?.reference === undefined
      ? Promise.resolve({ _tag: "Success", value: undefined })
      : reload.promise,
  );
  await screen.getByRole("button", { name: "Load new commits" }).click();
  await merge();
  await vi.waitFor(() => expect(sent("action")).toEqual(["shown-head", "shown-head"]));
  reload.resolve({ _tag: "Success", value: undefined });
  await expect.element(screen.getByText(/still applies to/)).not.toBeInTheDocument();
  await merge();
  await vi.waitFor(() =>
    expect(sent("action")).toEqual(["shown-head", "shown-head", "pushed-head"]),
  );
});

it("[control:review-revision-intent] reads Code once on sustained intent for the current revision", async () => {
  setup();
  const firstHead = "a".repeat(40);
  displayed.detail = { ...detail, headSha: firstHead };
  await using screen = await render(panel());
  using _timers = fakeTimers({ now: 0 });
  const code = screen.getByRole("button", { name: "Code", exact: true });
  await expect.element(code).toBeVisible();

  // userEvent advances fake timers while it runs (vitest#11242), blurring the 150 ms boundary.
  await act(() => code.element().dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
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

it("leaves the copy-number shortcut alone in background threads and keybinding capture fields", async () => {
  setup();
  const received: boolean[] = [];
  const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  const shortcut = `{${mod}>}{Shift>}K{/Shift}{/${mod}}`;
  const onKeyDown = (event: { key: string; defaultPrevented: boolean }) => {
    if (event.key.toLowerCase() === "k") received.push(event.defaultPrevented);
  };
  const view = (background: boolean) => (
    <>
      <BackgroundThreadContext value={background}>
        {panel(false, { environmentId, reference: detail }, true, true)}
      </BackgroundThreadContext>
      <input aria-label="Keybinding" data-keybinding-capture="" readOnly onKeyDown={onKeyDown} />
      <button type="button" onKeyDown={onKeyDown}>
        Outside
      </button>
    </>
  );

  await using screen = await render(view(false));
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const outside = screen.getByRole("button", { name: "Outside" });
  const capture = screen.getByRole("textbox", { name: "Keybinding" });

  await userEvent.click(outside);
  await userEvent.keyboard(shortcut);
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith("#1"));
  expect(received).toEqual([]);

  write.mockClear();
  await userEvent.click(capture);
  await userEvent.keyboard(shortcut);
  expect(write).not.toHaveBeenCalled();
  expect(received).toEqual([false]);

  await screen.rerender(view(true));
  await userEvent.click(outside);
  await userEvent.keyboard(shortcut);
  expect(write).not.toHaveBeenCalled();
  expect(received).toEqual([false, false]);
});
it("does not request a host refresh for a missing reveal anchor while the thread is hidden", async () => {
  setup();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const revealUrl = `${detail.url}#issuecomment-999`;
  const view = (background: boolean) => (
    <BackgroundThreadContext value={background}>
      {panel(false, undefined, true, false, revealUrl)}
    </BackgroundThreadContext>
  );

  await using screen = await render(view(true));
  await act(async () => {
    await Promise.resolve();
  });
  expect(command).not.toHaveBeenCalled();

  await screen.rerender(view(false));
  await vi.waitFor(() => {
    expect(command).toHaveBeenCalledTimes(1);
  });
});

it("surfaces activity load failure on Fix findings, refreshes expired cached activity, and keeps retries working", async () => {
  setup();
  const now = 100_000;
  using _now = vi.spyOn(Date, "now").mockReturnValue(now);
  const activityAtom = pullRequestEnvironment.activity({ environmentId, input: detail });
  const freshFindingActivity = {
    comments: [],
    commentCount: 1,
    commentsTruncated: false,
    reviewThreads: [
      {
        id: "thread-1",
        path: "src/app.ts",
        line: 5,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "fix null guard",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
    commits: [],
  };
  const emptyActivity = {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: [],
  };
  executeQuery
    .mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("Host rate limited")),
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: freshFindingActivity,
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: emptyActivity,
    });

  await using screen = await render(<ToastProvider>{panel(true)}</ToastProvider>);
  const openActions = () =>
    screen.getByRole("button", { name: "More pull request actions" }).click();

  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await expect.element(page.getByText("Could not load pull request activity")).toBeVisible();
  await expect.element(page.getByText("Host rate limited")).toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt ?? "").toBe("");

  appAtomRegistry.set(
    activityAtom,
    AsyncResult.success(emptyActivity, { timestamp: now - PULL_REQUEST_ACTIVITY_STALE_TIME_MS }),
  );
  await openActions();
  const retryItem = page.getByRole("menuitem", { name: "Fix findings in this thread" });
  await expect.element(retryItem).toBeVisible();
  await retryItem.click();
  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    expect(draft?.prompt).toContain(detail.url);
    expect(draft?.reviewComments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: "src/app.ts",
          text: "reviewer: fix null guard",
        }),
      ]),
    );
  });
  expect(executeQuery).toHaveBeenNthCalledWith(
    2,
    appAtomRegistry,
    activityAtom,
    expect.objectContaining({ refresh: true }),
  );

  appAtomRegistry.set(
    activityAtom,
    AsyncResult.success(emptyActivity, {
      timestamp: now - PULL_REQUEST_ACTIVITY_STALE_TIME_MS + 1,
    }),
  );
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    expect(draft?.prompt).toContain(detail.url);
  });
  expect(executeQuery).toHaveBeenNthCalledWith(
    3,
    appAtomRegistry,
    activityAtom,
    expect.objectContaining({ refresh: false }),
  );
});
