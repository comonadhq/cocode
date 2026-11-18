import { EnvironmentId, IssueTrackerKind, ProjectId, type IssueDetail } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useEnvironmentQuery } from "~/state/query";

import { render } from "../../../test/render";
import { IssueDetailPanel } from "./IssueDetailPanel";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: vi.fn(),
}));

it("opens a standalone tracker's linked pull request at its own URL", async () => {
  const projectId = ProjectId.make("project");
  const linkUrl = "https://github.com/acme/web/pull/7";
  const detail: IssueDetail = {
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
  vi.mocked(useEnvironmentQuery).mockReturnValue({
    data: detail,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  });
  await using screen = await render(
    <IssueDetailPanel
      environmentId={EnvironmentId.make("environment")}
      reference={{
        projectId,
        tracker: detail.tracker,
        host: detail.host,
        scope: detail.scope,
        key: detail.key,
      }}
      onSelectPullRequest={vi.fn()}
    />,
  );

  await expect
    .element(screen.getByRole("link", { name: /Fix the parser/ }))
    .toHaveAttribute("href", linkUrl);
});
