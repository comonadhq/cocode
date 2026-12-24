import { RegistryContext } from "@effect/atom-react";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import type { AgentSessionProjectCandidate } from "@cocode/contracts/agentSessions";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthTerminalOperateScope,
  AuthProvidersManageScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@cocode/contracts/auth";
import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import type { EnvironmentCloudLinkStateResult } from "@cocode/contracts/environmentHttp";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import type { ProviderInstallState } from "@cocode/contracts/providerSetup";
import type { ServerProvider } from "@cocode/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Project = { id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string };
type CreateProjectInput = {
  environmentId: EnvironmentId;
  input: { projectId: ProjectId; workspaceRoot: string };
};
const state = vi.hoisted(() => {
  const atoms: {
    providers: Atom.Writable<ReadonlyArray<ServerProvider>> | null;
    config: Atom.Writable<unknown> | null;
    runningTerminalIds: Atom.Writable<ReadonlyArray<string>> | null;
  } = { providers: null, config: null, runningTerminalIds: null };
  return {
    sessions: new Map<string, unknown>(),
    projects: null as unknown,
    ...atoms,
    candidates: null as unknown,
    createProject: vi.fn(),
    importThreads: vi.fn(),
    refreshProviders: vi.fn(),
    startInstall: vi.fn(),
    cancelInstall: vi.fn(),
    mutateProviderInstance: vi.fn(),
    completeOnboarding: vi.fn(),
    onDone: vi.fn(),
    scan: vi.fn(),
    refreshScan: vi.fn(),
    waitForProject: vi.fn(),
    cloud: false,
    auth: {
      isLoaded: true,
      isSignedIn: false,
      authConfirmed: true,
      userId: null as string | null,
    },
    linkState: null as unknown,
    linkError: null as string | null,
    refreshLinkState: vi.fn(),
    scanError: null as string | null,
    scanPending: false,
    useAtomCommand: vi.fn(),
    openTerminal: vi.fn(),
    writeTerminal: vi.fn(),
    closeTerminal: vi.fn(),
  };
});

vi.mock(import("@cocode/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => state.cloud,
}));
vi.mock(import("../../auth/AuthProvider"), async (original) => ({
  ...(await original()),
  useAuth: (() => state.auth) as never,
  requestSignInDialog: () => {},
}));
vi.mock(import("../../cloud/cloudLinkState"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useCloudLinkState: (() => ({
      data: useAtomValue(state.linkState as Atom.Atom<EnvironmentCloudLinkStateResult | null>),
      error: state.linkError,
      isPending: false,
      refresh: state.refreshLinkState,
    })) as never,
  };
});
vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [{ environmentId: "primary", label: "primary" }]) as never,
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProvidersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      refreshProviders: "refreshProviders" as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => useAtomValue(state.projects as Atom.Atom<Project[]>)) as never,
    readProjects: (() => appAtomRegistry.get(state.projects as Atom.Atom<Project[]>)) as never,
    waitForProject: ((ref: unknown) => state.waitForProject(ref)) as never,
  };
});
vi.mock(import("../../state/projects"), async (original) => ({
  ...(await original()),
  projectEnvironment: { create: "createProject" } as never,
}));
vi.mock(import("../../state/agentSessions"), async (original) => ({
  ...(await original()),
  agentSessionImport: "importThreads" as never,
}));
vi.mock(import("../../onboarding/useProjectScans"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjectScans: (ids: readonly EnvironmentId[]) => {
      const candidates = useAtomValue(
        state.candidates as Atom.Atom<AgentSessionProjectCandidate[]>,
      );
      return ids.map((environmentId) => {
        state.scan({ environmentId });
        return {
          environmentId,
          data: (state.scanPending ? null : { candidates, truncated: false }) as never,
          isPending: state.scanPending,
          error: state.scanError,
          refresh: state.refreshScan,
        };
      });
    },
  };
});
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: () => useAtomValue(requirePresent(state.runningTerminalIds)),
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: state.useAtomCommand,
}));

import { welcomeImportSelectionKey } from "../../onboarding/welcomeState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { terminalEnvironment } from "../../state/terminal";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const readyClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

function session(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, ...scopes],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "cocode_session",
    },
  };
}

function sessionAtom(environmentId: EnvironmentId) {
  return state.sessions.get(environmentId) as Atom.Writable<SessionResult>;
}

function projectsAtom() {
  return state.projects as Atom.Writable<ReadonlyArray<Project>>;
}

function candidatesAtom() {
  return state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>;
}

function setGrant(environmentId: EnvironmentId, allowed: boolean) {
  appAtomRegistry.set(
    sessionAtom(environmentId),
    AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
  );
}

// Default selection only picks recently active projects, so pin "now".
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    path,
    title: path.split("/").at(-1)!,
    sources: ["codex"],
    threadCount: 10,
    lastActiveAt: new Date(NOW - 60_000).toISOString(),
    alreadyImported: false,
    ...overrides,
  };
}

function recordProject({ environmentId, input }: CreateProjectInput) {
  appAtomRegistry.set(projectsAtom(), [
    ...appAtomRegistry.get(projectsAtom()),
    { id: input.projectId, environmentId, workspaceRoot: input.workspaceRoot },
  ]);
  return AsyncResult.success(undefined);
}

// Resolves once the project reaches the mocked projects atom; the real helper's timeout is
// replaced per test with a rejection.
function waitForRecordedProject(ref: { environmentId: EnvironmentId; projectId: string }) {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom())
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  return new Promise<Project>((resolve) => {
    const current = find();
    if (current) return resolve(current);
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom(), () => {
      const project = find();
      if (!project) return;
      unsubscribe();
      resolve(project);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

// Agent history is read only after "Find my projects", so most cases press it right away.
async function mountWelcome({ findProjects = true } = {}) {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <WelcomePage environmentId={primaryId} onDone={state.onDone} />
      </RegistryContext.Provider>,
    ),
  );
  if (findProjects && pageText().includes("Find my projects")) await click("Find my projects");
  const owned = stack.move();
  return Object.assign(screen, { [Symbol.asyncDispose]: () => owned.disposeAsync() });
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Returns the clock spy so each test can `using` it; the spy would otherwise outlive the test.
function setup() {
  const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.sessions.clear();
  for (const id of [primaryId]) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(AsyncResult.success(session([AuthOrchestrationOperateScope]))).pipe(
        Atom.keepAlive,
      ),
    );
  }
  state.projects = Atom.make<ReadonlyArray<Project>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyClaude]).pipe(Atom.keepAlive);
  state.config = Atom.make<unknown>(null).pipe(Atom.keepAlive);
  state.candidates = Atom.make<ReadonlyArray<AgentSessionProjectCandidate>>([
    candidate("/projects/first"),
    candidate("/projects/second"),
  ]).pipe(Atom.keepAlive);
  state.createProject
    .mockReset()
    .mockImplementation(async (input: CreateProjectInput) => recordProject(input));
  state.importThreads
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  state.startInstall.mockReset();
  state.cancelInstall.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.scan.mockReset();
  state.refreshScan.mockReset();
  state.waitForProject.mockReset().mockImplementation(waitForRecordedProject);
  state.cloud = false;
  state.auth = { isLoaded: true, isSignedIn: false, authConfirmed: true, userId: null };
  state.linkState = Atom.make<EnvironmentCloudLinkStateResult | null>(null).pipe(Atom.keepAlive);
  state.linkError = null;
  state.refreshLinkState.mockReset();
  state.scanError = null;
  state.scanPending = false;
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  state.useAtomCommand.mockImplementation((command: unknown) => {
    switch (command) {
      case "createProject":
        return state.createProject;
      case "importThreads":
        return state.importThreads;
      case "refreshProviders":
        return state.refreshProviders;
      case "mutateProviderInstance":
        return state.mutateProviderInstance;
      case serverEnvironment.startProviderInstall:
        return state.startInstall;
      case serverEnvironment.cancelProviderInstall:
        return state.cancelInstall;
      case terminalEnvironment.open:
        return state.openTerminal;
      case terminalEnvironment.write:
        return state.writeTerminal;
      case terminalEnvironment.close:
        return state.closeTerminal;
      default:
        return () => {
          throw new Error("The welcome test did not provide an answer for this command.");
        };
    }
  });
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  localStorage.removeItem(welcomeImportSelectionKey(primaryId));
  return now;
}

it("reads no agent history until Find my projects is pressed, which can also allow usage stats", async () => {
  using _now = setup();
  appAtomRegistry.set(requirePresent(state.config), {
    environment: { platform: { os: "darwin" } },
    settings: { providerInstances: {} },
  });
  await using _screen = await mountWelcome({ findProjects: false });
  expect(pageText()).toContain("Bring in your projects");
  expect(state.scan).not.toHaveBeenCalled();

  await click("Find my projects");
  expect(state.scan).toHaveBeenCalledWith({ environmentId: primaryId });
  expect(state.mutateProviderInstance).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: readyClaude.instanceId,
        instance: { driver: readyClaude.driver, usageAccess: "allowed" },
      },
    },
  });
  await vi.waitFor(() => button("Import 2 projects and start"));
});

it("[control:sync-welcome-52364] keeps new projects unselected after Select none until the user opts in", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  await click("Review all 2");
  await click("Select none");
  await act(async () => {
    appAtomRegistry.set(candidatesAtom(), [
      candidate("/projects/first"),
      candidate("/projects/second"),
      candidate("/projects/third"),
    ]);
  });
  await vi.waitFor(() => expect(pageText()).toContain("0 of 3 selected"));
  await click("Select all");
  expect(pageText()).toContain("3 of 3 selected");
});

it("completes accepted imports when permission is revoked after the final server write", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  await using _screen = await mountWelcome();
  await click("Import 1 project and start");
  await act(async () => {
    setGrant(primaryId, false);
    imported.resolve({ importedCount: 1, skippedCount: 0 });
    await imported.promise;
  });
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("leaves the Settings import with Back or Escape without importing or finishing setup", async () => {
  using _now = setup();
  const onCancel = vi.fn();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage
        environmentId={primaryId}
        onDone={state.onDone}
        onCancel={onCancel}
        reviewProjects
      />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => button("Import 2 projects and start"));

  await click("Back");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(state.createProject).not.toHaveBeenCalled();
  expect(state.completeOnboarding).not.toHaveBeenCalled();
  expect(state.onDone).not.toHaveBeenCalled();
});

it("waits for a ready agent to start, and Start without an agent still finishes setup", async () => {
  using _now = setup();
  appAtomRegistry.set(requirePresent(state.providers), []);
  await using _screen = await mountWelcome();
  expect(button("Start").disabled).toBe(true);
  // With no agent turned on there is no history to look through.
  expect(pageText()).not.toContain("Find my projects");
  expect(state.scan).not.toHaveBeenCalled();

  await click("Start without an agent");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).not.toHaveBeenCalled();
});

it("offers Update for a signed-in agent whose version is broken, and keeps Start off", async () => {
  using _now = setup();
  appAtomRegistry.set(requirePresent(state.providers), [
    {
      ...readyClaude,
      compatibilityAdvisory: {
        status: "broken",
        message: "Update Claude Code to 2.0 or later.",
        recommendedVersion: "2.0.0",
        recommendedRange: null,
      },
    },
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Update Claude Code to 2.0 or later."));
  const update = [...document.querySelectorAll("a")].find(
    (element) => element.textContent?.trim() === "Update",
  );
  expect(update?.getAttribute("href")).toContain("/settings/providers");
  expect(button("Start").disabled).toBe(true);
});

it("[control:sync-welcome-49783-750613] cancels a late install start only after the user approved that agent", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthProvidersManageScope])),
  );
  appAtomRegistry.set(requirePresent(state.config), {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  appAtomRegistry.set(requirePresent(state.providers), [
    {
      ...readyClaude,
      installed: false,
      status: "error",
      auth: { status: "unknown" },
      setup: { canInstall: true, canAuthenticate: true },
    },
  ]);
  const start = Promise.withResolvers<ProviderInstallState>();
  state.startInstall.mockReturnValueOnce(start.promise.then((value) => AsyncResult.success(value)));
  await using _screen = await mountWelcome();
  await vi.waitFor(() => button("Set up"));
  expect(state.startInstall).not.toHaveBeenCalled();
  await click("Set up");
  const instanceId = readyClaude.instanceId;
  expect(state.startInstall.mock.calls).toEqual([
    [{ environmentId: primaryId, input: { instanceId } }],
  ]);
  await click("Cancel");
  expect(state.cancelInstall).not.toHaveBeenCalled();
  await act(async () =>
    start.resolve({
      driver: readyClaude.driver,
      phase: "downloading",
      operationId: "late",
      downloadedBytes: 0,
      totalBytes: null,
      version: null,
      installedVersion: null,
      canRemove: false,
      message: null,
    }),
  );
  await vi.waitFor(() =>
    expect(state.cancelInstall.mock.calls).toEqual([
      [{ environmentId: primaryId, input: { instanceId, operationId: "late" } }],
    ]),
  );
  expect(state.openTerminal).not.toHaveBeenCalled();
  expect(state.onDone).not.toHaveBeenCalled();
});

it("checks an agent again once its install command finishes in the setup terminal", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(
      session([AuthOrchestrationOperateScope, AuthTerminalOperateScope, AuthProvidersManageScope]),
    ),
  );
  appAtomRegistry.set(requirePresent(state.config), {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  appAtomRegistry.set(requirePresent(state.providers), [
    { ...readyClaude, installed: false, status: "error", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => button("Set up"));
  await click("Set up");
  expect(state.writeTerminal).not.toHaveBeenCalled();
  await click("Open terminal");
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  const { terminalId } = requirePresent(state.openTerminal.mock.calls[0])[0].input;
  const runningTerminalIds = requirePresent(state.runningTerminalIds);
  const recheck = { environmentId: primaryId, input: { instanceId: readyClaude.instanceId } };

  await act(async () => appAtomRegistry.set(runningTerminalIds, [terminalId]));
  expect(state.refreshProviders).not.toHaveBeenCalledWith(recheck);
  // The shell stays open at its prompt after the install, so only the command exits.
  await act(async () => appAtomRegistry.set(runningTerminalIds, []));
  expect(state.refreshProviders).toHaveBeenCalledWith(recheck);
  expect(state.closeTerminal).not.toHaveBeenCalled();
});

it("opens the list of agents to add once the checks find none, even after a wrong first status", async () => {
  using _now = setup();
  const pi = {
    ...readyClaude,
    instanceId: ProviderInstanceId.make("pi"),
    driver: ProviderDriverKind.make("pi"),
  };
  // Pi's first status says installed before its check runs.
  appAtomRegistry.set(requirePresent(state.providers), [
    { ...pi, status: "warning", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome();
  await act(async () =>
    appAtomRegistry.set(requirePresent(state.providers), [
      { ...pi, installed: false, status: "error", auth: { status: "unknown" } },
    ]),
  );
  const fold = () =>
    [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.startsWith("Set up an agent"),
    );
  await vi.waitFor(() => expect(fold()?.getAttribute("aria-expanded")).toBe("true"));

  // Turning an agent on starts a new check; the open list stays where the user is working.
  await act(async () =>
    appAtomRegistry.set(requirePresent(state.providers), [
      { ...pi, installed: false, status: "warning", auth: { status: "unknown" } },
    ]),
  );
  expect(fold()?.getAttribute("aria-expanded")).toBe("true");
});

it("passes vertical scrolling over the import list on to the Welcome page", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  const review = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.trim().startsWith("Review all"),
  );
  if (!review) throw new Error("Missing button: Review all");
  await act(async () => review.click());

  const list = document.querySelector("fieldset [data-slot=scroll-area-viewport]");
  if (!(list instanceof HTMLElement)) throw new Error("Missing import list");
  expect(getComputedStyle(list).overscrollBehaviorY).toBe("auto");
});

it.each([
  {
    knows: "that the session is still being read",
    auth: { isLoaded: false, authConfirmed: false },
    says: "Checking CoCode Connect…",
  },
  {
    knows: "that the sign-in service did not answer",
    auth: { isLoaded: true, authConfirmed: false },
    says: "The sign-in service did not answer.",
  },
  {
    knows: "that the person is signed out",
    auth: { isLoaded: true, authConfirmed: true },
    says: "Sign in to CoCode Connect here, then in the app with the same account.",
  },
])("tells the phone section $knows", async ({ auth, says }) => {
  using _now = setup();
  state.cloud = true;
  state.auth = { ...auth, isSignedIn: false, userId: null };
  state.sessions.set(
    primaryId,
    Atom.make<SessionResult>(
      AsyncResult.success(
        session([AuthOrchestrationOperateScope, AuthRelayReadScope, AuthRelayWriteScope]),
      ),
    ).pipe(Atom.keepAlive),
  );
  await using _screen = await mountWelcome();
  await click("Set up");
  await vi.waitFor(() => expect(pageText()).toContain(says));
});
