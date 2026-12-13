import {
  type ProviderAuthState,
  ProviderDriverKind,
  type ProviderInstallState,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentSetupSteps,
  enqueueSetup,
  installOutcome,
  NO_SETUP_MARKS,
  openSetupAgent,
  setUpInstance,
  welcomeSetupStep,
  approvedSetupAction,
  type AgentSetupMarks,
  type WelcomeSetupStep,
} from "./welcomeSetup.logic";

const CAN_SET_UP = { canInstall: true, canAuthenticate: true } as const;

function codex(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const notInstalled = { installed: false, status: "error", auth: { status: "unknown" } } as const;
const signedOut = { auth: { status: "unauthenticated" }, status: "error" } as const;

function install(overrides: Partial<ProviderInstallState>): ProviderInstallState {
  return {
    driver: ProviderDriverKind.make("codex"),
    operationId: "install-1",
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  };
}

function auth(overrides: Partial<ProviderAuthState>): ProviderAuthState {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    phase: "idle",
    flowId: "flow-1",
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    ...overrides,
  };
}

function settingsWith(
  config: unknown,
): Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> {
  return {
    providerInstances: {
      [ProviderInstanceId.make("codex")]: { driver: ProviderDriverKind.make("codex"), config },
    },
    projectSettingsOverrides: {},
  };
}

describe("welcomeSetupStep", () => {
  const step = (overrides: Partial<ServerProvider>, settings?: unknown, locked = false) =>
    welcomeSetupStep(
      codex(overrides),
      settings === undefined ? undefined : settingsWith(settings),
      locked,
    );

  it("installs and signs in in the app when the agent can, and in a terminal when it cannot", () => {
    expect(step({ ...notInstalled, setup: CAN_SET_UP })).toBe("install");
    expect(step({ ...signedOut, setup: CAN_SET_UP })).toBe("signIn");
    expect(step(notInstalled)).toBe("terminalInstall");
    expect(step(signedOut)).toBe("terminalSignIn");
    expect(step({ ...notInstalled, setup: { canInstall: false, canAuthenticate: true } })).toBe(
      "done",
    );
    const unverified = {
      status: "warning",
      auth: { status: "unknown" },
      setup: CAN_SET_UP,
    } as const;
    expect(step(unverified)).toBe("done");
    expect(step({ ...unverified, driver: ProviderDriverKind.make("claudeAgent") })).toBe("done");
    expect(step({ ...unverified, driver: ProviderDriverKind.make("antigravity") })).toBe("signIn");
    expect(step({ installed: false, status: "error", setup: CAN_SET_UP })).toBe("install");
  });

  it("[control:sync-welcome-49783] only installs the selected missing CLI after explicit approval on the current environment", () => {
    const missing = step({ ...notInstalled, setup: CAN_SET_UP });
    expect(approvedSetupAction(missing, "setUp", true)).toBeNull();
    expect(approvedSetupAction(missing, "install", false)).toBeNull();
    expect(approvedSetupAction(missing, "install", true)).toBe("install");
    expect(approvedSetupAction(step({}), "install", true)).toBeNull();
    expect(approvedSetupAction(step(signedOut), "install", true)).toBeNull();
    expect(approvedSetupAction("turnOn", "install", true)).toBeNull();
    expect(approvedSetupAction("turnOn", "setUp", true)).toBe("turnOn");
  });

  it("turns the agent on first, and waits while it is checked", () => {
    expect(step({ enabled: false, status: "disabled" })).toBe("turnOn");
    expect(step({ installed: false, status: "warning", auth: { status: "unknown" } })).toBe("wait");
  });

  it("leaves nothing to do for a ready agent, a broken version, or one signed in but unwell", () => {
    expect(step({})).toBe("done");
    expect(step({ status: "warning" })).toBe("done");
    expect(
      step({
        ...signedOut,
        compatibilityAdvisory: {
          status: "broken",
          message: "Update Codex.",
          recommendedVersion: null,
          recommendedRange: null,
        },
      }),
    ).toBe("done");
  });

  it("moves a signed-out ChatGPT account instance to the CLI unless policy holds its mode", () => {
    const managed = { setupMode: "managed" };
    expect(step({ ...signedOut, setup: CAN_SET_UP }, managed)).toBe("turnOn");
    expect(step({ ...signedOut, setup: CAN_SET_UP }, managed, true)).toBe("done");
    expect(step({}, managed)).toBe("done");
    expect(step({ status: "warning", setup: CAN_SET_UP }, managed)).toBe("done");
    expect(
      step({ status: "error", auth: { status: "unknown" }, availability: "unavailable" }, managed),
    ).toBe("done");
    expect(
      step({ installed: false, status: "warning", auth: { status: "unknown" } }, managed),
    ).toBe("wait");
    expect(step({ enabled: false, status: "disabled" }, { ...managed, enabled: false })).toBe(
      "turnOn",
    );
  });
});

describe("setUpInstance", () => {
  it("turns the agent on and out of ChatGPT account mode unless policy holds the mode", () => {
    const driver = ProviderDriverKind.make("codex");
    const managed = { driver, enabled: false, config: { setupMode: "managed", homePath: "~/x" } };
    expect(setUpInstance(managed, false)).toEqual({
      driver,
      enabled: true,
      config: { setupMode: "existing", homePath: "~/x" },
    });
    expect(setUpInstance(managed, true).config).toEqual(managed.config);
  });
});

describe("installOutcome", () => {
  it("settles only on the started operation's end", () => {
    const started = install({ phase: "downloading" });
    expect(installOutcome(started, install({ operationId: "old", phase: "failed" }))).toBe(
      undefined,
    );
    expect(installOutcome(started, install({ phase: "verifying" }))).toBe(undefined);
    expect(installOutcome(started, install({ phase: "succeeded" }))).toBe(true);
    expect(installOutcome(started, install({ phase: "failed" }))).toBe(false);
    expect(installOutcome(install({ phase: "succeeded" }), null)).toBe(true);
  });
});

describe("agentSetupSteps", () => {
  const field = { name: "code", label: "Code", secret: false };
  const running = (overrides: Partial<ProviderAuthState>) =>
    auth({ phase: "waiting", ...overrides });
  const browser = (acceptsCallback: boolean) =>
    running({
      interaction: {
        type: "browser",
        id: "i",
        url: "https://claude.ai/oauth/authorize",
        requiresConsent: false,
        acceptsCallback,
      },
    });
  const steps = (
    phase: WelcomeSetupStep,
    live: ProviderAuthState | null,
    marks: Partial<AgentSetupMarks> = {},
    canAuthenticate = true,
  ) => {
    const result = agentSetupSteps({
      phase,
      auth: live,
      marks: { ...NO_SETUP_MARKS, ...marks },
      canAuthenticate,
    });
    return { kinds: result.steps.map((step) => step.kind), current: result.current };
  };

  it("pastes a code after opening the page when the page gives one", () => {
    expect(steps("signIn", browser(true))).toEqual({
      kinds: ["install", "openPage", "pasteCode"],
      current: 1,
    });
    expect(steps("signIn", browser(true), { opened: true }).current).toBe(2);
    const form = running({
      authorizationUrl: "https://accounts.google.com/o/oauth2",
      interaction: { type: "credentials", id: "i", fields: [field] },
    });
    expect(steps("signIn", form, { opened: true })).toEqual({
      kinds: ["install", "openPage", "pasteCode"],
      current: 2,
    });
    expect(
      agentSetupSteps({ phase: "signIn", auth: form, marks: NO_SETUP_MARKS, canAuthenticate: true })
        .steps[2],
    ).toEqual({
      kind: "pasteCode",
      host: "accounts.google.com",
      via: { type: "respond", interactionId: "i", fields: [field] },
    });
  });

  it("has two steps when the page finishes the sign-in by itself", () => {
    expect(steps("signIn", browser(false), { opened: true })).toEqual({
      kinds: ["install", "openPage"],
      current: 1,
    });
  });

  it("copies a device code, then enters it at the vendor's page", () => {
    const device = running({
      interaction: {
        type: "deviceCode",
        id: "i",
        url: "https://auth.openai.com/codex/device",
        userCode: "K7QF-2MXD",
      },
    });
    expect(steps("signIn", device)).toEqual({
      kinds: ["install", "copyCode", "enterCode"],
      current: 1,
    });
    expect(steps("signIn", device, { copied: true }).current).toBe(2);
  });

  it("fills in a form with no page, such as an API key", () => {
    const form = running({ interaction: { type: "credentials", id: "i", fields: [field] } });
    expect(steps("signIn", form)).toEqual({ kinds: ["install", "credentials"], current: 1 });
  });

  it("keeps install current until the CLI is installed, with the sign-in to come", () => {
    expect(steps("install", null)).toEqual({ kinds: ["install", "signIn"], current: 0 });
    expect(steps("turnOn", null).current).toBe(0);
    expect(steps("signIn", null)).toEqual({ kinds: ["install", "signIn"], current: 1 });
    expect(steps("signIn", auth({ phase: "failed", message: "Expired." })).current).toBe(1);
    expect(steps("done", null).current).toBe(2);
  });

  it("falls back to a terminal for what an older server cannot do", () => {
    expect(steps("terminalInstall", null, {}, false)).toEqual({
      kinds: ["terminalInstall", "terminalSignIn"],
      current: 0,
    });
    expect(steps("terminalSignIn", null, {}, false)).toEqual({
      kinds: ["install", "terminalSignIn"],
      current: 1,
    });
  });
});

describe("Set up queue", () => {
  it("opens queued agents one at a time in list order, then the next once one is done", () => {
    const needsWork = new Set(["claude", "codex", "antigravity"]);
    const stillNeeds = (id: string) => needsWork.has(id);
    let queue = enqueueSetup<string>(["codex"], ["claude", "codex", "antigravity"]);
    expect(queue).toEqual(["codex", "claude", "antigravity"]);
    expect(openSetupAgent(queue, stillNeeds)).toBe("codex");

    needsWork.delete("codex");
    expect(openSetupAgent(queue, stillNeeds)).toBe("claude");
    queue = queue.filter((id) => id !== "claude");
    expect(openSetupAgent(queue, stillNeeds)).toBe("antigravity");
    needsWork.delete("antigravity");
    expect(openSetupAgent(queue, stillNeeds)).toBe(null);
  });
});
