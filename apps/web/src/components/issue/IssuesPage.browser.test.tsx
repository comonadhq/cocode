import { EnvironmentId, IssueTrackerKind, ProjectId } from "@cocode/contracts";
import { page } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@cocode/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const selectedIssue = {
  who: "all",
  status: "open",
  selectedEnvironmentId: "env-1",
  selectedProjectId: "project-1",
  tracker: "github",
  scope: "owner/repo",
  key: "7",
} as const;
const state = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useSearch: (() => selectedIssue) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS) as never,
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [
      {
        environmentId: "env-1",
        label: "Local",
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
    ],
  })) as never,
  useIssuesSupported: () => true,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [],
}));
vi.mock(import("~/state/issues"), async (original) => ({
  ...(await original()),
  useIssueFilterCandidates: (targets) => ({
    assignees: targets.some(
      (target) => "query" in target.input && target.input.query === "ada@example.com",
    )
      ? [{ id: "42", login: "a-l", name: "Ada Lovelace", avatarUrl: null }]
      : [],
    labels: [],
    assigneeSearch: targets,
    error: null,
    isPending: false,
    truncated: false,
  }),
  useIssueList: (() => ({
    answers: [],
    isPending: false,
    error: null,
    refresh: () => {},
    reload: () => {},
    retry: () => {},
  })) as never,
}));

import {
  ISSUES_PANEL_REF,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { IssueFiltersMenu } from "./IssueListFilterPickers";
import { IssuesPage } from "./IssuesPage";

function setup() {
  state.navigate.mockReset();
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
}

const panelSurfaces = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF).surfaces;

describe("IssuesPage shortcuts", () => {
  it("closes the active issue tab on the right panel close shortcut", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _screen = await render(<IssuesPage />);
    expect(panelSurfaces()).toHaveLength(1);

    await act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "w", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });

    expect(panelSurfaces()).toEqual([]);
    expect(state.navigate).toHaveBeenCalledOnce();
    expect(state.navigate).toHaveBeenCalledWith({ search: { who: "all", status: "open" } });
  });
});

it("[control:sync-fix-50581] finds an assignee by email when the tracker offers a people search", async () => {
  setup();
  const onAssignee = vi.fn();
  await using screen = await render(
    <IssueFiltersMenu
      state="open"
      stateOptions={[]}
      onState={vi.fn()}
      involvement="all"
      involvementOptions={[]}
      onInvolvement={vi.fn()}
      labels={[]}
      onLabels={vi.fn()}
      assignee={undefined}
      onAssignee={onAssignee}
      projects={[]}
      hiddenProjects={new Set()}
      onHiddenProjects={vi.fn()}
      scopes={[
        {
          environmentId: EnvironmentId.make("env-1"),
          input: {
            projectId: ProjectId.make("project-1"),
            tracker: IssueTrackerKind.make("jira"),
            scope: "test",
          },
        },
      ]}
    />,
  );
  await screen.getByRole("button", { name: "Filters" }).click();
  await page.getByText("Assignee", { exact: true }).click();
  await page.getByLabelText("Search people").fill("ada@example.com");
  const person = page.getByRole("menuitemradio", { name: /Ada Lovelace/ });
  await expect.element(person).toBeVisible();
  await person.click();
  expect(onAssignee.mock.calls).toEqual([["a-l"]]);
});

it("[control:sync-fix-52141-issue] copies the active issue once and ignores repeated key events", async () => {
  setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using _screen = await render(<IssuesPage />);
  const url = "https://github.com/owner/repo/issues/8";
  await act(() => {
    useRightPanelStore.getState().openIssue(ISSUES_PANEL_REF, {
      environmentId: selectedIssue.selectedEnvironmentId,
      projectId: selectedIssue.selectedProjectId,
      tracker: selectedIssue.tracker,
      scope: selectedIssue.scope,
      key: "8",
      url,
    });
  });
  await act(() => {
    for (const repeat of [false, true]) {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "C",
          ctrlKey: true,
          shiftKey: true,
          repeat,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  });
  expect(write.mock.calls).toEqual([[url]]);
});
