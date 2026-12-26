import { createContext, use } from "react";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@cocode/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@cocode/contracts/providerInstance";
import type { ScheduledTask } from "@cocode/contracts/scheduledTask";
import type { ServerProvider } from "@cocode/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@cocode/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { createModelCapabilities } from "@cocode/shared/model";
import { act, render } from "../../../test/render";
import { ScheduledTasksSettings } from "./ScheduledTasksSettings";
import { Route } from "../../routes/_chat.settings";
import { ConfirmDialogHost } from "../ConfirmDialogHost";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const task: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: ThreadId.make("older-thread"),
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

// Stands in for the thread family read the editor makes when the shell lacks the bound thread.
const threadFamilyRead = {
  snapshotSequence: 1,
  threads: [
    {
      id: task.threadId,
      title: "Fix login bug",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    },
  ],
};

const state = vi.hoisted(() => ({
  connected: true,
  pendingPhase: null as "connecting" | "connected" | null,
  tasksLoaded: true,
  remove: vi.fn(),
  tasks: [] as ScheduledTask[],
  secondary: false,
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  settings: null as unknown as UnifiedSettings,
  upsert: vi.fn(),
}));
const secondaryId = EnvironmentId.make("secondary");
const permissions = new Map<string, Atom.Writable<boolean>>();
type TaskList = { readonly tasks: ReadonlyArray<ScheduledTask>; readonly timeZone: string };
// The list each machine streams when several are in scope; unset machines are still loading.
const taskLists = new Map<string, Atom.Writable<AsyncResult.AsyncResult<TaskList>>>();
function taskList(id: string) {
  const existing = taskLists.get(id);
  if (existing) return existing;
  const created = Atom.make<AsyncResult.AsyncResult<TaskList>>(AsyncResult.initial());
  taskLists.set(id, created);
  return created;
}

function setup() {
  state.connected = true;
  state.pendingPhase = null;
  state.tasksLoaded = true;
  state.remove.mockReset().mockReturnValue(Effect.succeed({ id: task.id }));
  state.tasks = [task];
  state.secondary = false;
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([]);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.upsert.mockReset().mockReturnValue(Effect.succeed({ id: task.id }));
  permissions.clear();
  taskLists.clear();
  permissions.set(environmentId, Atom.make(true));
  permissions.set(secondaryId, Atom.make(true));
  permissions.set("", Atom.make(false));
}

function secondaryEnvironment() {
  return { ...environment(), environmentId: secondaryId, label: "Secondary" };
}

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Outlet: () => <ScheduledTasksSettings environmentId={environmentId} taskId={task.id} />,
}));
vi.mock("./useRenderedSettingsPathname", () => ({
  useRenderedSettingsPathname: () => "/settings/scheduled-tasks",
}));
vi.mock("../AppRouteModal", () => ({
  AppRouteModal: ({ children }: { children: React.ReactNode }) => children,
  AppRouteModalClose: () => null,
}));
vi.mock("./SettingsBreadcrumb", () => ({ SettingsBreadcrumb: () => null }));
vi.mock("./SettingsSidebarNav", () => ({ SettingsSidebarNav: () => null }));
vi.mock("./SettingsPanels", () => ({ useSettingsRestore: () => ({}) }));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

const MachineConnection = createContext<boolean | null>(null);

function environment() {
  const connected = use(MachineConnection) ?? state.connected;
  return {
    environmentId,
    label: "Laptop",
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
    connection: { phase: state.pendingPhase ?? (connected ? "connected" : "disconnected") },
    serverConfig: connected
      ? { environment: { platform: "linux", capabilities: { oneTimeSchedules: true } } }
      : null,
  };
}

vi.mock(import("./SettingsScopeContext"), async (original) => {
  const scope = () => {
    const entry = environment();
    const scoped = use(MachineConnection) !== null;
    return {
      scope: scoped
        ? {
            kind: "environment",
            label: entry.label,
            environmentId,
            members: [],
            environmentIds: [environmentId],
          }
        : { kind: "all", label: "All", members: [], environmentIds: [environmentId] },
      search: scoped ? { machine: environmentId } : {},
      environments: state.secondary ? [entry, secondaryEnvironment()] : [entry],
      connectedEnvironments: entry.serverConfig
        ? state.secondary
          ? [entry, secondaryEnvironment()]
          : [entry]
        : [],
      environment: entry,
      target: null,
      targets: [],
    };
  };
  return {
    ...(await original()),
    SettingsScopeProvider: ({ children }) => <>{children}</>,
    useSettingsScope: scope as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();

  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      deleteScheduledTask: {
        ...actual.serverEnvironment.deleteScheduledTask,
        run: state.remove,
      },
      scheduledTasksLive: (({ environmentId }: { environmentId: string }) =>
        taskList(environmentId)) as never,
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        run: state.upsert,
        permissionAtom: (id: string | null) => permissions.get(id ?? "")!,
      },
    },
  };
});
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: (() => threadFamilyRead) as never },
  };
});
// Mirrors the real query: a null request (disconnected environment) has no data.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data:
      request === null || request === threadFamilyRead
        ? request
        : { tasks: state.tasksLoaded ? state.tasks : [] },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId) =>
    id === secondaryId ? secondaryEnvironment() : environment()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: projectId, environmentId, title: "Project" }]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
}));

function setupEffortTask() {
  setup();
  const selection = {
    ...task.modelSelection,
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  state.tasks = [{ ...task, threadId: null, modelSelection: selection }];
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, defaultModelSelection: selection };
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([
    {
      instanceId: selection.instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-11-03T00:00:00.000Z",
      models: [
        {
          slug: selection.model,
          name: "GPT-5.4",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                options: [
                  { id: "low", label: "Low", isDefault: true },
                  { id: "high", label: "High" },
                ],
                currentValue: "low",
              },
            ],
          }),
        },
        { slug: "plain", name: "Plain model", isCustom: false, capabilities: null },
        { slug: "gpt-5.5", name: "Bound model", isCustom: false, capabilities: null },
      ],
      skills: [],
      slashCommands: [],
    },
  ]);
  return selection;
}

async function fillTitleAndPrompt() {
  await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Effort task");
  await userEvent.fill(page.getByRole("textbox", { name: "Prompt", exact: true }), "Review issues");
}

describe("ScheduledTasksSettings", () => {
  it("[control:sync-fix-51330] keeps an open machine task draft through disconnect and blocks offline saves", async () => {
    setupEffortTask();
    const Layout = Route.options.component;
    if (!Layout) throw new Error("Missing settings layout");
    using _search = vi.spyOn(Route, "useSearch").mockReturnValue({ machine: environmentId });
    const layout = (connected: boolean) => (
      <MachineConnection value={connected}>
        <Layout />
      </MachineConnection>
    );
    await using screen = await render(layout(true));
    const name = page.getByRole("textbox", { name: "Name" });
    const save = page.getByRole("button", { name: "Save task" });
    await expect.element(name).toHaveValue(task.title);
    await userEvent.fill(name, "Edited draft");
    await screen.rerender(layout(false));
    expect(name.query()).not.toBeNull();
    await expect.element(name).toHaveValue("Edited draft");
    expect(save.element()).toBeDisabled();
    expect(state.upsert).not.toHaveBeenCalled();
    await screen.rerender(layout(true));
    await expect.element(name).toHaveValue("Edited draft");
    await expect.element(save).toBeEnabled();
    await userEvent.click(save);
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({ id: task.id, title: "Edited draft" }),
      }),
    );
  });

  it("only deletes a scheduled task after confirmation, including after cancelling", async () => {
    setup();
    await using screen = await render(
      <>
        <ScheduledTasksSettings />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    expect(state.remove).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    expect(state.remove).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("button", { name: "Actions for Review issues" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
    await vi.waitFor(() =>
      expect(state.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { id: task.id },
      }),
    );
  });

  it.each([false])(
    "keeps model options when the same model is reselected (existing task: %s)",
    async (editing) => {
      const selection = setupEffortTask();
      await using screen = await render(
        <ScheduledTasksSettings {...(editing ? { taskId: task.id } : {})} />,
      );
      if (!editing) {
        await screen.getByRole("button", { name: "New task" }).click();
        await page.getByRole("combobox", { name: "Workspace" }).click();
        await page.getByRole("option", { name: "Use the project checkout" }).click();
      }
      await fillTitleAndPrompt();
      await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
      await page.getByRole("option", { name: /GPT-5.4/ }).click();
      await expect.element(page.getByRole("button", { name: "High", exact: true })).toBeVisible();
      await page.getByRole("button", { name: editing ? "Save task" : "Create task" }).click();
      await vi.waitFor(() =>
        expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
          environmentId,
          input: expect.objectContaining({ modelSelection: selection }),
        }),
      );
    },
  );

  it("saves a changed effort and drops options when switching models", async () => {
    const selection = setupEffortTask();
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await fillTitleAndPrompt();
    await page.getByRole("button", { name: "High", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /^Low/ }).click();
    await expect.element(page.getByRole("button", { name: "Low", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({
          modelSelection: {
            ...selection,
            options: expect.arrayContaining([{ id: "reasoningEffort", value: "low" }]),
          },
        }),
      }),
    );

    await screen.rerender(<ScheduledTasksSettings />);
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
    await page.getByRole("option", { name: /Plain model/ }).click();
    expect(page.getByRole("button", { name: "High", exact: true }).query()).toBeNull();
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({
          modelSelection: { instanceId: selection.instanceId, model: "plain" },
        }),
      }),
    );
  });

  it.each([
    { runs: "in new threads", threadId: null, hidden: "gpt-5.4", name: "GPT-5.4" },
    { runs: "in one thread", threadId: task.threadId, hidden: "gpt-5.5", name: "Bound model" },
  ])("names the hidden model of a task that runs $runs", async ({ threadId, hidden, name }) => {
    const selection = setupEffortTask();
    state.tasks = [{ ...task, threadId, modelSelection: selection }];
    state.settings = {
      ...state.settings,
      providerModelPreferences: {
        [selection.instanceId]: { hiddenModels: [hidden], modelOrder: [] },
      },
    };
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByRole("button", { name: "Save task" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name, exact: true }), { timeout: 3_000 })
      .toBeVisible();
  });

  it.each([
    {
      title: "Nightly dependency check",
      schedule: { type: "fixed_time", timeOfDay: "02:00" },
    },
    {
      title: "Triage new issues",
      schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2, 3, 4, 5] },
    },
    {
      title: "Watch flaky tests",
      schedule: { type: "interval", everyMs: 21_600_000 },
    },
  ])(
    "[control:sync-task-53221] opens $title as an editable draft and saves only on confirmation",
    async ({ title, schedule }) => {
      setupEffortTask();
      state.tasks = [];
      await using screen = await render(<ScheduledTasksSettings />);
      const example = screen.getByRole("button", { name: `Use template: ${title}` });
      await expect.element(example).toBeVisible();
      await example.click();
      await expect.element(page.getByRole("textbox", { name: "Name" })).toHaveValue(title);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      expect(state.upsert).not.toHaveBeenCalled();
      await example.click();
      await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "My task");
      await page.getByRole("combobox", { name: "Workspace" }).click();
      await page.getByRole("option", { name: "Use the project checkout" }).click();
      await page.getByRole("button", { name: "Create task" }).click();
      await vi.waitFor(() =>
        expect(state.upsert).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
          environmentId,
          input: expect.objectContaining({
            title: "My task",
            projectId,
            schedule,
            prompt: expect.stringMatching(/\S/),
          }),
        }),
      );
    },
  );

  it("shows loading instead of disconnected while a machine's config is pending", async () => {
    setup();
    state.connected = false;
    await using screen = await render(<ScheduledTasksSettings />);
    for (const phase of ["connecting", "connected"] as const) {
      state.pendingPhase = phase;
      await screen.rerender(<ScheduledTasksSettings key={phase} />);
      await expect
        .element(screen.getByRole("status", { name: "Loading scheduled tasks…" }))
        .toBeVisible();
      await expect.element(screen.getByText("Environment disconnected")).not.toBeInTheDocument();
    }
    state.secondary = true;
    await screen.rerender(<ScheduledTasksSettings key="multi" />);
    await expect.element(screen.getByText(/Not connected/)).not.toBeInTheDocument();
    state.pendingPhase = null;
    await screen.rerender(<ScheduledTasksSettings key="disconnected" />);
    await expect.element(screen.getByText(/Not connected: Laptop/)).toBeVisible();
  });

  it("creates on a permitted secondary and reacts to permission changes", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings />
      </RegistryContext.Provider>,
    );
    const create = screen.getByRole("button", { name: "New task" });
    const template = screen.getByRole("button", { name: "Use template: Triage new issues" });
    const empty = AsyncResult.success({ tasks: [], timeZone: "UTC" });
    await act(() => registry.set(taskList(environmentId), empty));
    await expect.element(template).not.toBeInTheDocument();
    await act(() => registry.set(taskList(secondaryId), empty));
    await expect.element(template).toBeVisible();
    await expect.element(create).toBeEnabled();
    await act(() => registry.set(permissions.get(secondaryId)!, false));
    await expect.element(create).toBeDisabled();
    await expect.element(template).not.toBeInTheDocument();
    await act(() => registry.set(permissions.get(secondaryId)!, true));
    await expect.element(create).toBeEnabled();
    await template.click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Secondary");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await create.click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Secondary");
  });

  it.each([
    {
      draft: "an edited",
      rename: "Review stale issues",
      asked: [["Discard unsaved task changes?"]],
      path: "/",
    },
    { draft: "an unchanged", rename: null, asked: [], path: "/settings/shared-context" },
  ])(
    "asks before Manage shared context leaves $draft task draft",
    async ({ rename, asked, path }) => {
      setup();
      using confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
      const dialog = page.getByRole("dialog");
      const name = dialog.getByRole("textbox", { name: "Name" });
      await expect.element(name).toHaveValue("Review issues");
      if (rename !== null) await userEvent.fill(name, rename);

      await userEvent.click(dialog.getByRole("link", { name: "Manage shared context" }));

      await vi.waitFor(() =>
        expect({
          asked: confirm.mock.calls,
          path: screen.router?.state.location.pathname,
        }).toEqual({ asked, path }),
      );
    },
  );

  it("labels intervals of 1, 15 and 1.5 as minute or minutes", async () => {
    setup();
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    const interval = page.elementLocator(document.getElementById("scheduled-task-interval")!);
    const unit = () =>
      document.getElementById("scheduled-task-interval")?.parentElement?.nextElementSibling;

    await expect.element(interval).toHaveValue(1);
    expect(unit()?.textContent).toBe("minute");
    await userEvent.fill(interval, "15");
    await expect.poll(() => unit()?.textContent).toBe("minutes");
    await userEvent.fill(interval, "1.5");
    await expect.poll(() => unit()?.textContent).toBe("minutes");
  });
});
