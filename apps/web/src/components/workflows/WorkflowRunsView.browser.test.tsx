import { Atom } from "effect/reactivity";
import {
  EnvironmentId,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunReference,
  type WorkflowRunsSnapshot,
  type WorkflowStep,
} from "@cocode/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { WorkflowPaneTab } from "./workflowPane.logic";
import { WorkflowRunsView } from "./WorkflowRunsView";

const environmentId = EnvironmentId.make("laptop");
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
const run = (fields: Partial<WorkflowRun> & Pick<WorkflowRun, "runId" | "title">): WorkflowRun => ({
  workflow: "release",
  version: 1,
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(5),
  endedAt: null,
  ...fields,
});
const step = (
  fields: Partial<WorkflowStep> & Pick<WorkflowStep, "name" | "kind">,
): WorkflowStep => ({
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: at(0),
  endedAt: at(0),
  ...fields,
});

const state = vi.hoisted(() => ({
  live: { query: "live" },
  snapshot: { workflows: [], runs: [], questions: [] } as {
    workflows: ReadonlyArray<unknown>;
    runs: ReadonlyArray<unknown>;
    questions: ReadonlyArray<unknown>;
  },
  steps: {} as Record<string, ReadonlyArray<unknown>>,
  references: {} as Record<string, ReadonlyArray<unknown>>,
  commands: [] as Array<readonly [label: string | undefined, input: unknown]>,
  permitted: true,
  detailError: null as string | null,
  linked: [] as ReadonlyArray<string>,
  sessionId: null as string | null,
}));
const canOperate = Atom.make(true);
const cannotOperate = Atom.make(false);

function setup(
  given: Omit<WorkflowRunsSnapshot, "workflows"> & Partial<Pick<WorkflowRunsSnapshot, "workflows">>,
  steps: Record<string, ReadonlyArray<WorkflowStep>> = {},
  references: Record<string, ReadonlyArray<WorkflowRunReference>> = {},
) {
  state.snapshot = { workflows: [], ...given };
  state.steps = steps;
  state.references = references;
  state.commands = [];
  state.permitted = true;
  state.detailError = null;
  state.linked = [];
  state.sessionId = null;
}

const environment = { environmentId, label: "Laptop" };

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const permissionAtom = () => (state.permitted ? canOperate : cannotOperate);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowsLive: (() => state.live) as never,
      workflowRun: ((target: { readonly input: { readonly runId: string } }) =>
        target.input) as never,
      answerWorkflowQuestion: {
        ...actual.serverEnvironment.answerWorkflowQuestion,
        permissionAtom,
      },
      resumeWorkflowRun: { ...actual.serverEnvironment.resumeWorkflowRun, permissionAtom },
      cancelWorkflowRun: { ...actual.serverEnvironment.cancelWorkflowRun, permissionAtom },
    },
  };
});
// Stands in for the live list and for one run's detail, which the mocked atoms above name.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: { readonly runId?: string }) => ({
    data:
      request === state.live
        ? state.snapshot
        : state.detailError !== null
          ? null
          : {
              run: null,
              steps: state.steps[request.runId ?? ""] ?? [],
              references: state.references[request.runId ?? ""] ?? [],
            },
    error: request === state.live ? null : state.detailError,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((_command: unknown, options: { readonly label: string }) =>
    (value: { readonly input: unknown }) => {
      state.commands.push([options.label, value.input]);
      return Promise.resolve({ _tag: "Success", value: undefined });
    }) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentSessionId: () => state.sessionId,
}));
vi.mock(import("../../state/peerLinks"), async (original) => ({
  ...(await original()),
  useLinkedEnvironments: ((id: EnvironmentId | null) =>
    new Map(
      id === environmentId
        ? state.linked.map((link) => [EnvironmentId.make(link), "Build box"])
        : [],
    )) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId | null) =>
    id === environmentId ? environment : null) as never,
}));
// The chat's renderer loads its highlighter; a question's body only has to reach the page.
vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

const question: WorkflowQuestion = {
  runId: "ship",
  name: "approve",
  request: {
    title: "Ship release 1.2?",
    choices: ["Ship", "Hold"],
    data: { body: "The diff touches the installer." },
  },
  askedAt: at(4),
  thread: { threadId: "thread-9", environmentId: null },
};

const issue101: WorkflowRunReference = {
  kind: "issue",
  key: "i101",
  address: { projectId: "p1", tracker: "github", scope: "me/app", key: "101" },
  title: "Wrong minutes",
  url: "https://github.com/me/app/issues/101",
  state: "open",
  steps: ["triage"],
  origin: "trigger",
};

/** Wide enough for the list and the run side by side; put back when the test ends. */
async function desktop() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  await browserPage.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => browserPage.viewport(width, height) };
}

const page = (
  selectedRunId: string | null = null,
  on: {
    readonly select?: (runId: string | null) => void;
    readonly thread?: () => void;
    readonly reference?: () => void;
  } = {},
  shownTab: WorkflowPaneTab | null = null,
) => (
  <WorkflowRunsView
    environmentId={environmentId}
    selectedRunId={selectedRunId}
    paneOpen={shownTab !== null}
    shownTab={shownTab}
    onSelect={on.select ?? vi.fn()}
    onOpenThread={on.thread ?? vi.fn()}
    onOpenReference={on.reference ?? vi.fn()}
    onOpenDefinitions={vi.fn()}
  />
);

describe("WorkflowRunsView", () => {
  it("shows what a run is about in its row, and opens it from there", async () => {
    const { steps: _steps, origin: _origin, state: _state, ...subject } = issue101;
    setup({ runs: [run({ runId: "fix", title: "Fix the minutes", subject })], questions: [] });
    const reference = vi.fn();
    await using _desktop = await desktop();
    await using screen = await render(page(null, { reference }));

    const row = screen
      .getByRole("navigation", { name: "Workflow runs" })
      .getByRole("button", { name: "#101 Wrong minutes" });
    await row.click();

    expect(reference).toHaveBeenCalledWith("fix", subject);
  });

  it("draws a finished run as a flow, and shows the step that is picked", async () => {
    setup(
      {
        runs: [
          run({
            runId: "fix",
            title: "#101 Wrong minutes",
            status: "completed",
            result: "merged as ba6ac7",
            endedAt: at(12),
          }),
        ],
        questions: [],
      },
      {
        fix: [
          step({ name: "load", kind: "step" }),
          step({ name: "existing-prs", kind: "step" }),
          step({
            name: "triage",
            kind: "agent",
            endedAt: at(3),
            threadId: "thread-1",
            said: "Reproduced on main.",
            result: { kind: "bug", reproduced: true },
          }),
          step({
            name: "implement",
            kind: "agent",
            startedAt: at(3),
            endedAt: at(10),
            threadId: "thread-2",
            environmentId: "build-box",
          }),
          step({
            name: "approve",
            kind: "ask",
            startedAt: at(10),
            endedAt: at(11),
            result: { choice: "Fix it", reason: "It hits everyone on Windows" },
          }),
        ],
      },
      { fix: [issue101] },
    );
    const thread = vi.fn();
    const reference = vi.fn();
    await using screen = await render(page("fix", { thread, reference }, { thread: "thread-1" }));

    // A finished run opens on how it ended; the flow has a node for each step that mattered.
    const happened = screen.getByRole("region", { name: "What happened" });
    await expect.element(happened).toMatchTextContent(/Finished.*merged as ba6ac7/);
    const flow = screen.getByRole("navigation", { name: "Steps so far" });
    await expect
      .element(flow)
      .toMatchTextContent(/load · existing-prs.*triage.*Reproduced on main\..*implement.*approve/);

    await flow.getByRole("button", { name: /triage/ }).click();
    const triage = screen.getByRole("region", { name: "triage" });
    await expect.element(triage).toMatchTextContent(/3m 0s.*Reproduced on main\..*kind.*bug/);
    // Its thread is the one open beside the run, and the button says so.
    const transcript = triage.getByRole("button", { name: "Transcript" });
    await expect.element(transcript).toHaveAttribute("aria-pressed", "true");
    await transcript.click();
    expect(thread).toHaveBeenCalledWith("fix", { threadId: "thread-1", environmentId: null });
    // What the run touched is under its title, by number alone when the title already says it.
    // It opens beside the run.
    const touched = screen.getByRole("list", { name: "What the run touched" });
    const onRun = touched.getByRole("button", { name: "#101 Wrong minutes" });
    await expect.element(onRun).toMatchTextContent(/^#101$/);
    await onRun.click();
    expect(reference).toHaveBeenCalledWith("fix", issue101);
    // This client is not connected to the linked environment, so there is nothing to open.
    await flow.getByRole("button", { name: /implement/ }).click();
    await expect
      .element(screen.getByRole("region", { name: "implement" }))
      .toMatchTextContent("Thread on build-box");
    await flow.getByRole("button", { name: /approve/ }).click();
    await expect
      .element(screen.getByRole("region", { name: "approve" }))
      .toMatchTextContent("You said Fix it: It hits everyone on Windows");
    await flow.getByRole("button", { name: /load · existing-prs/ }).click();
    await expect
      .element(screen.getByRole("region", { name: "Quick steps" }))
      .toMatchTextContent("loadexisting-prs");
    await expect
      .element(screen.getByRole("button", { name: "Cancel run" }))
      .not.toBeInTheDocument();
  });

  it("switches between what is under way and everything, one workflow at a time", async () => {
    setup({
      workflows: [
        { name: "release", version: 1, triggers: ["webhook tags"] },
        { name: "report", version: 1, triggers: ["daily at 09:00"] },
      ],
      runs: [
        run({ runId: "rel", title: "Release 1.3" }),
        run({ runId: "old", title: "Release 1.2", status: "completed", endedAt: at(3) }),
      ],
      questions: [],
    });
    await using _desktop = await desktop();
    await using screen = await render(page());

    const runs = screen.getByRole("navigation", { name: "Workflow runs" });
    await expect.element(runs.getByRole("button", { name: /Release 1\.3/ })).toBeVisible();
    await expect
      .element(runs.getByRole("button", { name: /Release 1\.2/ }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(runs.getByRole("button", { name: /Release 1\.2/ })).toBeVisible();

    // A workflow that has not run is still there to be picked, with what starts it.
    await screen.getByRole("combobox", { name: "Workflow" }).click();
    await screen.getByRole("option", { name: "report" }).click();
    await expect.element(screen.getByText("Starts on daily at 09:00")).toBeVisible();
    await expect.element(runs).toMatchTextContent("Has not run yet.");
  });

  it("counts the skipped runs of the workflow picked, not of every workflow", async () => {
    setup({
      workflows: [
        { name: "release", version: 1, triggers: [] },
        { name: "report", version: 1, triggers: ["webhook pings"] },
      ],
      runs: [
        run({ runId: "rel", title: "Release 1.3", status: "completed", endedAt: at(3) }),
        run({
          runId: "s1",
          workflow: "report",
          title: "Ping 1",
          status: "skipped",
          endedAt: at(1),
        }),
        run({
          runId: "s2",
          workflow: "report",
          title: "Ping 2",
          status: "skipped",
          endedAt: at(2),
        }),
      ],
      questions: [],
    });
    await using _desktop = await desktop();
    await using screen = await render(page());

    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByRole("button", { name: "Show 2 skipped" })).toBeVisible();
    await screen.getByRole("combobox", { name: "Workflow" }).click();
    await screen.getByRole("option", { name: "release" }).click();
    await expect
      .element(screen.getByRole("navigation", { name: "Workflow runs" }))
      .not.toMatchTextContent(/skipped/);
  });

  it("shows a run of the workflow picked, not one of another workflow", async () => {
    setup({
      workflows: [
        { name: "release", version: 1, triggers: [] },
        { name: "report", version: 1, triggers: ["daily at 09:00"] },
      ],
      runs: [
        run({ runId: "rep", workflow: "report", title: "Nightly report" }),
        run({ runId: "rel", title: "Release 1.3", status: "completed", endedAt: at(3) }),
      ],
      questions: [],
    });
    await using _desktop = await desktop();
    await using screen = await render(page());

    await expect.element(screen.getByRole("article", { name: "Nightly report" })).toBeVisible();
    await screen.getByRole("button", { name: "All", exact: true }).click();
    await screen.getByRole("combobox", { name: "Workflow" }).click();
    await screen.getByRole("option", { name: "release" }).click();
    const runs = screen.getByRole("navigation", { name: "Workflow runs" });
    await expect.element(runs.getByRole("button", { name: /Release 1\.3/ })).toBeVisible();
    await expect
      .element(screen.getByRole("article", { name: "Nightly report" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("article", { name: "Release 1.3" })).toBeVisible();
  });

  const KIND_KEY = "cocode:workflows:question-kind";
  const asked = (runId: string, kind?: string): WorkflowQuestion => ({
    ...question,
    runId,
    ...(kind === undefined ? {} : { kind }),
  });
  const kindWorkflows = [
    {
      name: "release",
      version: 1,
      triggers: [],
      asks: [
        { kind: "feature", label: "Feature wanted?" },
        { kind: "intended", label: "Bug or intended?" },
      ],
    },
  ];
  const otherKinds = [
    run({ runId: "sticky", title: "Sticky header", status: "waiting" }),
    run({ runId: "plain", title: "Release 1.4", status: "waiting" }),
  ];
  const kindsAsked = () =>
    setup({
      workflows: kindWorkflows,
      runs: [...otherKinds, run({ runId: "dark", title: "Dark mode", status: "waiting" })],
      questions: [asked("sticky", "intended"), asked("plain"), asked("dark", "feature")],
    });
  const featureAnswered = () =>
    setup({
      workflows: kindWorkflows,
      runs: [
        ...otherKinds,
        run({ runId: "dark", title: "Dark mode", status: "completed", endedAt: at(6) }),
      ],
      questions: [asked("sticky", "intended"), asked("plain")],
    });

  it("narrows what needs you to one kind of question, and stays there once it is answered", async () => {
    localStorage.removeItem(KIND_KEY);
    kindsAsked();
    await using _desktop = await desktop();
    // Opened by its link, as a run picked from the list is.
    await using screen = await render(page("dark"));

    const runs = screen.getByRole("navigation", { name: "Workflow runs" });
    await expect
      .element(screen.getByText("Feature wanted? 1 · Bug or intended? 1 · Other 1"))
      .toBeVisible();
    await expect.element(runs.getByRole("button", { name: /Sticky header/ })).toBeVisible();

    await screen.getByRole("combobox", { name: "Kind of question" }).click();
    await screen.getByRole("option", { name: "Feature wanted? 1" }).click();
    await expect.element(runs.getByRole("button", { name: /Dark mode/ })).toBeVisible();
    await expect
      .element(runs.getByRole("button", { name: /Sticky header/ }))
      .not.toBeInTheDocument();
    await expect
      .element(runs.getByRole("button", { name: /Release 1\.4/ }))
      .not.toBeInTheDocument();

    // Answering the last question of the kind keeps the filter: the other kinds stay out.
    await screen.getByRole("button", { name: "Ship", exact: true }).click();
    await vi.waitFor(() => expect(state.commands).toHaveLength(1));
    featureAnswered();
    await screen.rerender(page("dark"));
    await expect.element(runs).toMatchTextContent("No questions of this kind wait on you.");
    await expect
      .element(runs.getByRole("button", { name: /Sticky header/ }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("combobox", { name: "Kind of question" }))
      .toMatchTextContent("Feature wanted? 0");
    localStorage.removeItem(KIND_KEY);
  });

  it("lists a question of a kind its workflow does not declare under Other, with those of no kind", async () => {
    localStorage.removeItem(KIND_KEY);
    setup({
      workflows: kindWorkflows,
      runs: [...otherKinds, run({ runId: "typo", title: "Typo fix", status: "waiting" })],
      questions: [asked("sticky", "intended"), asked("plain"), asked("typo", "feture")],
    });
    await using _desktop = await desktop();
    await using screen = await render(page());

    const runs = screen.getByRole("navigation", { name: "Workflow runs" });
    await expect.element(screen.getByText("Bug or intended? 1 · Other 2")).toBeVisible();
    await screen.getByRole("combobox", { name: "Kind of question" }).click();
    await expect.element(screen.getByRole("option", { name: /feture/ })).not.toBeInTheDocument();
    await screen.getByRole("option", { name: "Other 2" }).click();
    await expect.element(runs.getByRole("button", { name: /Typo fix/ })).toBeVisible();
    await expect.element(runs.getByRole("button", { name: /Release 1\.4/ })).toBeVisible();
    await expect
      .element(runs.getByRole("button", { name: /Sticky header/ }))
      .not.toBeInTheDocument();
    localStorage.removeItem(KIND_KEY);
  });

  it("shows by itself only a run that asks the picked kind, and none once it is answered", async () => {
    localStorage.removeItem(KIND_KEY);
    kindsAsked();
    await using _desktop = await desktop();
    await using screen = await render(page());

    // With no kind picked, the first run that waits is shown: one of another kind.
    await expect.element(screen.getByRole("heading", { name: "Sticky header" })).toBeVisible();
    await screen.getByRole("combobox", { name: "Kind of question" }).click();
    await screen.getByRole("option", { name: "Feature wanted? 1" }).click();
    await expect.element(screen.getByRole("heading", { name: "Dark mode" })).toBeVisible();

    await screen.getByRole("button", { name: "Ship", exact: true }).click();
    await vi.waitFor(() =>
      expect(state.commands).toEqual([
        ["workflow answer", { runId: "dark", name: "approve", choice: "Ship" }],
      ]),
    );
    featureAnswered();
    await screen.rerender(page());
    const runs = screen.getByRole("navigation", { name: "Workflow runs" });
    await expect.element(runs).toMatchTextContent("No questions of this kind wait on you.");
    // No other kind's question, with its answers, takes the place beside the empty list.
    await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Ship", exact: true }))
      .not.toBeInTheDocument();
    localStorage.removeItem(KIND_KEY);
  });

  it("moves from an open run that asks another kind to one that asks the picked kind", async () => {
    localStorage.removeItem(KIND_KEY);
    kindsAsked();
    const select = vi.fn();
    await using _desktop = await desktop();
    await using screen = await render(page("sticky", { select }));

    await screen.getByRole("combobox", { name: "Kind of question" }).click();
    await screen.getByRole("option", { name: "Feature wanted? 1" }).click();
    await vi.waitFor(() => expect(select).toHaveBeenCalledWith("dark"));
    // Until the address follows, the open run is still in the list, so nothing shown is unlisted.
    const runs = screen.getByRole("navigation", { name: "Workflow runs" });
    await expect
      .element(runs.getByRole("button", { name: /Sticky header/ }))
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(runs.getByRole("button", { name: /Release 1\.4/ }))
      .not.toBeInTheDocument();

    await screen.rerender(page("dark", { select }));
    await expect.element(screen.getByRole("heading", { name: "Dark mode" })).toBeVisible();
    await expect
      .element(runs.getByRole("button", { name: /Sticky header/ }))
      .not.toBeInTheDocument();
    localStorage.removeItem(KIND_KEY);
  });
});
