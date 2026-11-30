import { EnvironmentId, IssueTrackerKind, ProjectId, type IssueDetail } from "@cocode/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const url = "https://github.com/owner/repo/issues/7";
const defaultDetail = vi.hoisted(() => ({
  tracker: "github",
  host: "github.com",
  scope: "owner/repo",
  key: "7",
  displayKey: "#7",
  title: "Something is broken",
  url: "https://github.com/owner/repo/issues/7",
  author: null,
  state: { category: "open", name: "Open" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  projectId: "project-1",
  projectTitle: "Project",
  writable: true,
  capabilities: {
    create: false,
    edit: true,
    comment: false,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: false,
    events: false,
    search: false,
  },
  viewerPermissions: {
    setState: false,
    comment: false,
    edit: true,
    labels: true,
    assignees: true,
  },
  states: [],
  viewer: null,
  body: "",
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
})) as unknown as IssueDetail;

const state = vi.hoisted(() => ({
  openLink: vi.fn(async () => {}),
  detail: null as IssueDetail | null,
}));

vi.mock(import("~/browser/useOpenLink"), () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("./IssueThreadLinks"), () => ({ IssueThreadLinks: (() => null) as never }));
vi.mock(import("~/state/issues"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const candidatesAtom = Atom.make(
    AsyncResult.success({
      labels: [
        { name: "bug", color: "d73a4a", description: null },
        { name: "docs", color: "0075ca", description: null },
      ],
      assignees: [
        { id: "1", login: "alice", name: null, avatarUrl: null },
        { id: "2", login: "bob", name: null, avatarUrl: null },
      ],
      truncated: false,
    }),
  );
  const allowed = Atom.make(true);
  return {
    ...actual,
    issueEnvironment: {
      ...actual.issueEnvironment,
      detail: (() => Atom.make(() => AsyncResult.success(state.detail ?? defaultDetail))) as never,
      candidates: (() => candidatesAtom) as never,
      comment: { ...actual.issueEnvironment.comment, permissionAtom: () => allowed },
    },
  };
});

import { RightPanelSheet } from "../RightPanelSheet";
import { IssueDetailPanel } from "./IssueDetailPanel";

const reference = {
  projectId: "project-1" as never,
  tracker: "github" as never,
  scope: "owner/repo",
  key: "7",
};

function setDetail(next: IssueDetail) {
  state.openLink.mockClear();
  state.detail = next;
}

function setComments(comments: IssueDetail["comments"]) {
  setDetail({ ...defaultDetail, comments });
}

describe("IssueDetailPanel", () => {
  it("opens a standalone tracker's linked pull request at its own URL", async () => {
    const projectId = ProjectId.make("project");
    const linkUrl = "https://github.com/acme/web/pull/7";
    const standaloneDetail: IssueDetail = {
      projectId,
      projectTitle: "Web",
      tracker: IssueTrackerKind.make("linear"),
      host: "linear.app",
      scope: "ENG",
      key: "ENG-42",
      displayKey: "ENG-42",
      title: "Parser error",
      url: "https://linear.app/acme/issue/ENG-42",
      author: null,
      state: { category: "open", name: "Todo" },
      createdAt: "2026-07-02T00:00:00Z",
      updatedAt: "2026-07-02T00:00:00Z",
      closedAt: null,
      assignees: [],
      labels: [],
      commentCount: 0,
      writable: false,
      capabilities: {
        create: false,
        edit: false,
        comment: false,
        labels: false,
        assignees: false,
        reactions: false,
        templates: false,
        linkedPullRequests: true,
        events: false,
        search: false,
      },
      viewerPermissions: {
        setState: false,
        comment: false,
        edit: false,
        labels: false,
        assignees: false,
      },
      viewer: null,
      states: [],
      body: "",
      comments: [],
      commentsCursor: null,
      events: [],
      linkedPullRequests: [
        {
          repository: "acme/web",
          number: 7,
          title: "Fix the parser",
          url: linkUrl,
          state: "open",
          isDraft: false,
          closesIssue: false,
        },
      ],
    };
    setDetail(standaloneDetail);
    await using screen = await render(
      <IssueDetailPanel
        environmentId={EnvironmentId.make("environment")}
        reference={{
          projectId,
          tracker: standaloneDetail.tracker,
          host: standaloneDetail.host,
          scope: standaloneDetail.scope,
          key: standaloneDetail.key,
        }}
        onSelectPullRequest={vi.fn()}
      />,
    );

    await expect
      .element(screen.getByRole("link", { name: /Fix the parser/ }))
      .toHaveAttribute("href", linkUrl);
  });

  it("opens the issue number through the link-target setting, not a popup", async () => {
    setComments([]);
    const threadRef = { environmentId: "env-1", threadId: "thread-1" } as never;
    await using screen = await render(
      <IssueDetailPanel
        environmentId={"env-1" as never}
        reference={reference}
        threadRef={threadRef}
      />,
    );
    const number = screen.getByRole("link", { name: "Open #7 on GitHub" });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    (await number.element()).dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(state.openLink).toHaveBeenCalledOnce();
    expect(state.openLink).toHaveBeenCalledWith(url, { event: expect.anything() });
  });

  it("opens a comment's timestamp through the link-target setting, not a popup", async () => {
    const commentUrl = `${url}#issuecomment-1`;
    setComments([
      {
        id: "1",
        author: null,
        body: "Same here",
        createdAt: "2026-01-02T00:00:00.000Z",
        url: commentUrl,
      },
    ]);
    await using screen = await render(
      <IssueDetailPanel
        environmentId={"env-1" as never}
        reference={reference}
        threadRef={{ environmentId: "env-1", threadId: "thread-1" } as never}
      />,
    );
    const link = await vi.waitFor(() => {
      const found = screen.container.querySelector(`a[href="${commentUrl}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(state.openLink).toHaveBeenCalledOnce();
    expect(state.openLink).toHaveBeenCalledWith(commentUrl, { event: expect.anything() });
  });

  it("Escape cancels the title edit without closing the right panel sheet", async () => {
    setComments([]);
    const onCloseSheet = vi.fn();
    await using _screen = await render(
      <RightPanelSheet animationDurationMs={0} open onClose={onCloseSheet}>
        <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />
      </RightPanelSheet>,
    );
    await act(() =>
      (page.getByRole("button", { name: "Edit title" }).element() as HTMLElement).click(),
    );
    const input = page.getByRole("textbox", { name: "Issue title" });
    await expect.element(input).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(input).not.toBeInTheDocument();
    expect(onCloseSheet).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    expect(onCloseSheet).toHaveBeenCalledTimes(1);
  });

  it("finds a label when the search has surrounding spaces", async () => {
    setComments([]);
    await using screen = await render(
      <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />,
    );
    await screen.getByRole("combobox", { name: "Change labels" }).click();
    await userEvent.fill(page.getByRole("combobox", { name: "Search labels" }), " bug ");

    await expect.element(page.getByRole("option", { name: "bug" })).toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: "docs" })).not.toBeInTheDocument();
  });

  it("finds an assignee when the search has surrounding spaces", async () => {
    setComments([]);
    await using screen = await render(
      <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />,
    );
    await screen.getByRole("combobox", { name: "Change assignees" }).click();
    await userEvent.fill(page.getByRole("combobox", { name: "Search people" }), " alice ");

    await expect.element(page.getByRole("option", { name: "alice" })).toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: "bob" })).not.toBeInTheDocument();
  });
});
