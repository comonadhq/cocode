import {
  isProviderAvailable,
  type ProviderAuthInteraction,
  type ProviderAuthState,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerSettings,
} from "@cocode/contracts";

import { readCodexSetupMode } from "../components/settings/CodexSetupSection.logic";
import { isBrokenVersion, turnedOnInstance, welcomeAgentState } from "./welcomePage.logic";

type ComputerSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;

const INSTALL_RUNNING = new Set<ProviderInstallState["phase"]>([
  "downloading",
  "extracting",
  "verifying",
]);
const REPORTS_SIGNED_OUT = new Set<string>(["claudeAgent", "codex"]);
const AUTH_RUNNING = new Set<ProviderAuthState["phase"]>(["starting", "waiting", "verifying"]);

export const isInstallRunning = (state: ProviderInstallState | null | undefined) =>
  state != null && INSTALL_RUNNING.has(state.phase);
export const isAuthRunning = (state: ProviderAuthState | null | undefined) =>
  state != null && AUTH_RUNNING.has(state.phase);

export type WelcomeSetupStep =
  | "wait"
  | "turnOn"
  | "install"
  | "terminalInstall"
  | "signIn"
  | "terminalSignIn"
  | "done";

export function approvedSetupAction(
  step: WelcomeSetupStep,
  request: "setUp" | "install",
  canManage: boolean,
) {
  if (!canManage) return null;
  if (step === "turnOn" && request === "setUp") return "turnOn";
  if (step === "install" && request === "install") return "install";
  return null;
}

export function welcomeSetupStep(
  provider: ServerProvider,
  settings: ComputerSettings | null | undefined,
  setupModeLocked: boolean,
): WelcomeSetupStep {
  const state = welcomeAgentState(provider, settings);
  if (state === "disabled") return "turnOn";
  if (state === "checking") return "wait";
  const managed =
    provider.driver === "codex" &&
    state !== "ready" &&
    isProviderAvailable(provider) &&
    provider.auth.status !== "authenticated" &&
    readCodexSetupMode(settings?.providerInstances[provider.instanceId]?.config) === "managed";
  if (managed && !setupModeLocked) return "turnOn";
  if (isBrokenVersion(provider)) return "done";
  if (state === "install") {
    if (provider.setup === undefined) return "terminalInstall";
    return provider.setup.canInstall ? "install" : "done";
  }
  const needsSignIn =
    state === "signIn" ||
    (state === "attention" &&
      isProviderAvailable(provider) &&
      provider.auth.status !== "authenticated" &&
      !REPORTS_SIGNED_OUT.has(provider.driver));
  if (needsSignIn && managed) return "done";
  if (needsSignIn) return provider.setup?.canAuthenticate ? "signIn" : "terminalSignIn";
  return "done";
}

export function setUpInstance(
  instance: ProviderInstanceConfig,
  setupModeLocked: boolean,
): ProviderInstanceConfig {
  const on = turnedOnInstance(instance);
  if (instance.driver !== "codex" || setupModeLocked || readCodexSetupMode(on.config) !== "managed")
    return on;
  const config = typeof on.config === "object" && on.config !== null ? on.config : {};
  return { ...on, config: { ...config, setupMode: "existing" } };
}

export const ownInstallState = (
  started: ProviderInstallState,
  current: ProviderInstallState | null,
) => (current?.operationId === started.operationId ? current : started);

export function installOutcome(
  started: ProviderInstallState,
  current: ProviderInstallState | null,
): boolean | undefined {
  const state = ownInstallState(started, current);
  if (isInstallRunning(state)) return undefined;
  return state.phase === "succeeded" || state.phase === "idle";
}

function signInHost(url: string | null | undefined) {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

type CredentialFields = Extract<ProviderAuthInteraction, { type: "credentials" }>["fields"];

export type AgentSetupStep =
  | { readonly kind: "install" }
  | { readonly kind: "terminalInstall" }
  | { readonly kind: "terminalSignIn" }
  | {
      readonly kind: "signIn";
      readonly status: "idle" | "starting" | "verifying" | "failed" | "stopped";
      readonly message: string | null;
    }
  | { readonly kind: "openPage"; readonly url: string; readonly host: string | null }
  | {
      readonly kind: "pasteCode";
      readonly host: string | null;
      readonly via:
        | { readonly type: "complete" }
        | {
            readonly type: "respond";
            readonly interactionId: string;
            readonly fields: CredentialFields;
          };
    }
  | { readonly kind: "copyCode"; readonly code: string }
  | { readonly kind: "enterCode"; readonly url: string; readonly host: string | null }
  | {
      readonly kind: "credentials";
      readonly interactionId: string;
      readonly fields: CredentialFields;
    };

export interface AgentSetupMarks {
  readonly opened: boolean;
  readonly copied: boolean;
}

export const NO_SETUP_MARKS: AgentSetupMarks = { opened: false, copied: false };

export function agentSetupSteps(input: {
  readonly phase: WelcomeSetupStep;
  readonly auth: ProviderAuthState | null;
  readonly marks: AgentSetupMarks;
  readonly canAuthenticate: boolean;
}): { readonly steps: ReadonlyArray<AgentSetupStep>; readonly current: number } {
  const { phase, auth, marks } = input;
  const installing =
    phase === "wait" || phase === "turnOn" || phase === "install" || phase === "terminalInstall";
  const install: AgentSetupStep = {
    kind: phase === "terminalInstall" ? "terminalInstall" : "install",
  };
  const signIn =
    phase === "terminalSignIn" || (installing && !input.canAuthenticate)
      ? [{ kind: "terminalSignIn" } as const]
      : signInSteps(auth);
  const steps = [install, ...signIn];
  if (phase === "done") return { steps, current: steps.length };
  if (installing) return { steps, current: 0 };
  const [first, second] = signIn;
  const advanced =
    second !== undefined &&
    ((first?.kind === "openPage" && marks.opened) || (first?.kind === "copyCode" && marks.copied));
  return { steps, current: advanced ? 2 : 1 };
}

function signInSteps(auth: ProviderAuthState | null): ReadonlyArray<AgentSetupStep> {
  if (auth === null || !isAuthRunning(auth)) {
    return [
      auth?.phase === "failed"
        ? { kind: "signIn", status: "failed", message: auth.message }
        : {
            kind: "signIn",
            status: auth?.phase === "cancelled" ? "stopped" : "idle",
            message: null,
          },
    ];
  }
  const interaction = auth.interaction;
  switch (interaction?.type) {
    case "browser": {
      const host = signInHost(interaction.url);
      const awaitsCode = interaction.acceptsCallback === true;
      const open = { kind: "openPage", url: interaction.url, host } as const;
      return awaitsCode ? [open, { kind: "pasteCode", host, via: { type: "complete" } }] : [open];
    }
    case "deviceCode":
      return [
        { kind: "copyCode", code: interaction.userCode },
        { kind: "enterCode", url: interaction.url, host: signInHost(interaction.url) },
      ];
    case "credentials": {
      if (auth.authorizationUrl === null) {
        return [{ kind: "credentials", interactionId: interaction.id, fields: interaction.fields }];
      }
      const host = signInHost(auth.authorizationUrl);
      return [
        { kind: "openPage", url: auth.authorizationUrl, host },
        {
          kind: "pasteCode",
          host,
          via: { type: "respond", interactionId: interaction.id, fields: interaction.fields },
        },
      ];
    }
    case "terminal":
      return [{ kind: "terminalSignIn" }];
    default:
      return [
        {
          kind: "signIn",
          status: auth.phase === "verifying" ? "verifying" : "starting",
          message: null,
        },
      ];
  }
}

export const enqueueSetup = <Id>(queue: ReadonlyArray<Id>, ids: ReadonlyArray<Id>) => [
  ...queue,
  ...ids.filter((id) => !queue.includes(id)),
];

export const openSetupAgent = <Id>(queue: ReadonlyArray<Id>, needsWork: (id: Id) => boolean) =>
  queue.find(needsWork) ?? null;
