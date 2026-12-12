import type {
  EnvironmentId,
  ProviderAuthState,
  ProviderInstallState,
  ProviderInstanceId,
  ServerProvider,
  ServerSettings,
} from "@cocode/contracts";
import { resolveProviderInstanceDisplayName as agentName } from "@cocode/client-runtime/state/provider-instance-display";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@cocode/client-runtime/state/runtime";
import { vendorCliInstallCommand } from "@cocode/shared/vendorCliInstall";
import { isManagedDriverAllowed } from "@cocode/contracts";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { isWebUrl } from "../../browser/webUrl";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import {
  agentSetupSteps,
  approvedSetupAction,
  enqueueSetup,
  installOutcome,
  isAuthRunning,
  isInstallRunning,
  NO_SETUP_MARKS,
  ownInstallState,
  welcomeSetupStep,
  type AgentSetupMarks,
  type AgentSetupStep,
  type WelcomeSetupStep,
} from "../../onboarding/welcomeSetup.logic";
import { isFirstClassAgentDriver, welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForQuerySettled } from "../../state/waitForQuerySettled";
import { CommandBlock } from "../CommandBlock";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderAuthCredentialsForm } from "../settings/ProviderAuthenticationSection";
import { readProviderAuthCallbackMode } from "../settings/providerSignInRouting";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";

type ComputerSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
type Platform = "darwin" | "linux" | "windows" | "unknown";

const QUIET = { reportFailure: false, reportDefect: false } as const;

async function stopUnlessHeld(
  holder: () => Promise<string | null> | undefined,
  id: string,
  stop: () => unknown,
) {
  for (let held = holder(); held !== undefined;) {
    if ((await held) === id) return;
    const latest = holder();
    if (latest === held) break;
    held = latest;
  }
  stop();
}

export function RowIcon({ children }: { readonly children: ReactNode }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
      {children}
    </span>
  );
}

export function AgentRowLayout({
  provider,
  detail,
  trailing,
  compact = false,
}: {
  readonly provider: ServerProvider;
  readonly detail: ReactNode;
  readonly trailing: ReactNode;
  readonly compact?: boolean;
}) {
  const name = agentName(provider);
  return (
    <div className={cn("flex items-center gap-3", compact ? "min-h-9" : "min-h-10 py-1")}>
      <RowIcon>
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={name}
          iconClassName={compact ? "size-4" : "size-[18px]"}
        />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm text-foreground", !compact && "font-medium")}>
          {name}
        </span>
        {detail ? (
          <div className="line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
            {detail}
          </div>
        ) : null}
      </div>
      <div className="shrink-0">{trailing}</div>
    </div>
  );
}

export function ReadyMark() {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
      <CheckIcon className="size-3.5" />
      Ready
    </span>
  );
}

function commandFailureMessage(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  const cause = squashAtomCommandFailure(result);
  return cause instanceof Error ? (thrownErrorMessage(cause) ?? cause.message) : null;
}

export function useWelcomeSetup({
  environmentId,
  setupModeLocked,
  turnOn,
  finished,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly setupModeLocked: (provider: ServerProvider) => boolean;
  readonly turnOn: (provider: ServerProvider) => Promise<boolean>;
  readonly finished: (instanceId: ProviderInstanceId) => boolean;
  readonly onCancel: (instanceId: ProviderInstanceId) => void;
}) {
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, QUIET);
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, QUIET);
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, QUIET);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, QUIET);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, QUIET);
  const [queue, setQueue] = useState<ReadonlyArray<ProviderInstanceId>>([]);
  if (queue.some(finished)) setQueue(queue.filter((id) => !finished(id)));
  const [preparing, setPreparing] = useState<ReadonlySet<ProviderInstanceId>>(() => new Set());
  const [startingSignIn, setStartingSignIn] = useState<ReadonlySet<ProviderInstanceId>>(
    () => new Set(),
  );
  const [signInErrors, setSignInErrors] = useState<ReadonlyMap<ProviderInstanceId, string>>(
    () => new Map(),
  );
  const [installs, setInstalls] = useState<ReadonlyMap<ProviderInstanceId, ProviderInstallState>>(
    () => new Map(),
  );
  const [installErrors, setInstallErrors] = useState<ReadonlyMap<ProviderInstanceId, string>>(
    () => new Map(),
  );
  const controllersRef = useRef(new Map<ProviderInstanceId, AbortController>());

  const attemptsRef = useRef(new Map<ProviderInstanceId, number>());
  const heldFlowsRef = useRef(new Map<ProviderInstanceId, Promise<string | null>>());
  const heldInstallsRef = useRef(new Map<ProviderInstanceId, Promise<string | null>>());
  const closedRef = useRef(false);
  const [methods, setMethods] = useState<ReadonlyMap<ProviderInstanceId, string>>(() => new Map());
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- asks the environment to refresh its provider list when the environment changes
  useEffect(() => {
    void refreshProviders({ environmentId, input: {} });
    const controllers = controllersRef.current;
    closedRef.current = false;
    return () => {
      closedRef.current = true;
      for (const controller of controllers.values()) controller.abort();
    };
  }, [environmentId, refreshProviders]);

  const attemptOf = (instanceId: ProviderInstanceId) => attemptsRef.current.get(instanceId) ?? 0;

  const withId = <V,>(set: ReadonlySet<V>, id: V, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  const withEntry = <V,>(
    map: ReadonlyMap<ProviderInstanceId, V>,
    id: ProviderInstanceId,
    value: V | undefined,
  ) => {
    const next = new Map(map);
    if (value === undefined) next.delete(id);
    else next.set(id, value);
    return next;
  };

  const authAtom = (instanceId: ProviderInstanceId) =>
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } });
  const installAtom = (instanceId: ProviderInstanceId) =>
    serverEnvironment.providerInstallState({ environmentId, input: { instanceId } });
  const readAuth = (instanceId: ProviderInstanceId) => {
    const result = appAtomRegistry.get(authAtom(instanceId));
    return result._tag === "Success" ? result.value : null;
  };

  const read = (instanceId: ProviderInstanceId) => {
    const provider = appAtomRegistry
      .get(serverEnvironment.providersValueAtom(environmentId))
      ?.find((candidate) => candidate.instanceId === instanceId);
    if (provider === undefined) return null;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (!config || !isManagedDriverAllowed(config.managedPolicy, provider.driver)) return null;
    return {
      provider,
      step: welcomeSetupStep(provider, config.settings, setupModeLocked(provider)),
    };
  };

  const install = async (provider: ServerProvider, signal: AbortSignal) => {
    const instanceId = provider.instanceId;
    const request = startInstall({ environmentId, input: { instanceId } });
    const runningId = (result: Awaited<typeof request>) =>
      result._tag === "Success" && isInstallRunning(result.value) ? result.value.operationId : null;
    heldInstallsRef.current.set(instanceId, request.then(runningId));
    setInstalls((current) => withEntry(current, instanceId, undefined));
    setInstallErrors((current) => withEntry(current, instanceId, undefined));
    const result = await request;
    if (signal.aborted) return false;
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const message = commandFailureMessage(result) ?? `Could not install.`;
        setInstallErrors((current) => withEntry(current, instanceId, message));
      }
      return false;
    }
    setInstalls((current) => withEntry(current, instanceId, result.value));
    let seen = false;
    const outcome = !isInstallRunning(result.value)
      ? installOutcome(result.value, null)
      : await waitForQuerySettled({
          registry: appAtomRegistry,
          atom: installAtom(instanceId),
          settle: (current) => {
            if (current?.operationId === result.value.operationId) {
              seen = true;
              return installOutcome(result.value, current);
            }
            return seen ? true : undefined;
          },
          signal,
        });
    if (outcome === true) setInstalls((current) => withEntry(current, instanceId, undefined));
    return outcome === true;
  };

  const prepare = async (
    instanceId: ProviderInstanceId,
    signal: AbortSignal,
    request: "setUp" | "install",
  ) => {
    const snapshot = read(instanceId);
    if (snapshot === null || signal.aborted) return;
    const { provider, step } = snapshot;
    const canManage = appAtomRegistry.get(
      serverEnvironment.startProviderInstall.permissionAtom(environmentId),
    );
    const action = approvedSetupAction(step, request, canManage);
    if (action === "turnOn") {
      if (!(await turnOn(provider)) && !signal.aborted) {
        setQueue((current) => current.filter((id) => id !== instanceId));
      }
    } else if (action === "install") {
      appAtomRegistry.refresh(installAtom(instanceId));
      if (await install(provider, signal))
        void refreshProviders({ environmentId, input: { instanceId } });
    }
  };

  const runPrepare = (instanceId: ProviderInstanceId, request: "setUp" | "install") => {
    if (controllersRef.current.has(instanceId)) return;
    const controller = new AbortController();
    controllersRef.current.set(instanceId, controller);
    setPreparing((current) => withId(current, instanceId, true));
    void prepare(instanceId, controller.signal, request)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : "Could not set up this agent.";
        setInstallErrors((current) => withEntry(current, instanceId, message));
      })
      .finally(() => {
        if (controllersRef.current.get(instanceId) === controller) {
          controllersRef.current.delete(instanceId);
        }
        if (!controller.signal.aborted) {
          setPreparing((current) => withId(current, instanceId, false));
        }
      });
  };

  const start = (instanceIds: ReadonlyArray<ProviderInstanceId>) => {
    setQueue((current) => enqueueSetup(current, instanceIds));
    for (const id of instanceIds) if (!queue.includes(id)) runPrepare(id, "setUp");
  };

  const requestInstall = (instanceId: ProviderInstanceId) => runPrepare(instanceId, "install");

  const startSignIn = async (provider: ServerProvider, methodId: string | undefined) => {
    const instanceId = provider.instanceId;
    setStartingSignIn((current) => withId(current, instanceId, true));
    setSignInErrors((current) => withEntry(current, instanceId, undefined));
    const attempt = attemptOf(instanceId);
    const request = startAuth({
      environmentId,
      input: {
        instanceId,
        callbackMode: readProviderAuthCallbackMode(environmentId),
        ...(methodId ? { methodId } : {}),
      },
    });
    const runningId = (result: Awaited<typeof request>) =>
      result._tag === "Success" && isAuthRunning(result.value) ? result.value.flowId : null;
    heldFlowsRef.current.set(instanceId, request.then(runningId));
    const result = await request;
    setStartingSignIn((current) => withId(current, instanceId, false));
    if (attemptOf(instanceId) !== attempt) {
      const flowId = runningId(result);
      if (flowId !== null) {
        void stopUnlessHeld(
          () => heldFlowsRef.current.get(instanceId),
          flowId,
          () => cancelAuth({ environmentId, input: { instanceId, flowId } }),
        );
      }
      return;
    }
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const message =
      commandFailureMessage(result) ?? `Could not start sign-in to ${agentName(provider)}.`;
    setSignInErrors((current) => withEntry(current, instanceId, message));
  };

  const cancelRunningSignIn = async (instanceId: ProviderInstanceId) => {
    attemptsRef.current.set(instanceId, attemptOf(instanceId) + 1);
    heldFlowsRef.current.delete(instanceId);
    const state = readAuth(instanceId);
    if (state === null || !isAuthRunning(state) || !state.flowId) return null;
    const result = await cancelAuth({ environmentId, input: { instanceId, flowId: state.flowId } });
    return result._tag === "Success" || isAtomCommandInterrupted(result)
      ? null
      : (commandFailureMessage(result) ?? `Could not sign in. Try again.`);
  };

  const stopRunningSignIn = async (instanceId: ProviderInstanceId) => {
    const stopping = cancelRunningSignIn(instanceId);
    const attempt = attemptOf(instanceId);
    const failure = await stopping;
    if (closedRef.current || attempt !== attemptOf(instanceId)) return false;
    if (failure !== null) {
      setSignInErrors((current) => withEntry(current, instanceId, failure));
      return false;
    }
    return true;
  };

  const switchMethod = async (provider: ServerProvider, methodId: string) => {
    const instanceId = provider.instanceId;
    if (!(await stopRunningSignIn(instanceId))) return;
    setMethods((current) => new Map(current).set(instanceId, methodId));
    await startSignIn(provider, methodId);
  };

  const cancel = (instanceId: ProviderInstanceId) => {
    controllersRef.current.get(instanceId)?.abort();
    controllersRef.current.delete(instanceId);
    setPreparing((current) => withId(current, instanceId, false));
    setQueue((current) => current.filter((id) => id !== instanceId));
    const held = heldInstallsRef.current.get(instanceId);
    heldInstallsRef.current.delete(instanceId);
    void held?.then((operationId) => {
      if (operationId === null) return;
      return stopUnlessHeld(
        () => heldInstallsRef.current.get(instanceId),
        operationId,
        () => cancelInstall({ environmentId, input: { instanceId, operationId } }),
      );
    });
    void cancelRunningSignIn(instanceId);
    onCancel(instanceId);
  };

  return {
    queue,
    preparing,
    startingSignIn,
    signInErrors,
    installs,
    installErrors,
    methods,
    start,
    cancel,
    requestInstall,

    restartSignIn: (provider: ServerProvider) =>
      void startSignIn(provider, methods.get(provider.instanceId)),
    switchMethod: (provider: ServerProvider, methodId: string) =>
      void switchMethod(provider, methodId),
    stopSignIn: stopRunningSignIn,
  };
}

export type WelcomeSetup = ReturnType<typeof useWelcomeSetup>;

function openSignInPage(url: string) {
  if (!isWebUrl(url)) return Promise.reject(new Error("Not a web address."));
  return ensureLocalApi().shell.openExternal(url);
}

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

export function SetupAgentRow({
  environmentId,
  provider,
  settings,
  phase,
  open,
  waiting,
  primary,
  canSetUp,
  terminalAvailable,
  platform,
  setup,
  onOpenTerminal,
  settingsLink,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly settings: ComputerSettings | null | undefined;
  readonly phase: WelcomeSetupStep;
  readonly open: boolean;
  readonly waiting: boolean;
  readonly primary: boolean;
  readonly canSetUp: boolean;
  readonly terminalAvailable: boolean;
  readonly platform: Platform;
  readonly setup: WelcomeSetup;
  readonly onOpenTerminal: () => void;
  readonly settingsLink: (label: string) => ReactNode;
}) {
  const instanceId = provider.instanceId;
  const target = { environmentId, input: { instanceId } };
  const installQuery = useEnvironmentQuery(
    provider.setup?.canInstall ? serverEnvironment.providerInstallState(target) : null,
  );
  const authQuery = useEnvironmentQuery(
    provider.setup?.canAuthenticate ? serverEnvironment.providerAuthState(target) : null,
  );
  const started = setup.installs.get(instanceId);
  const install = started === undefined ? null : ownInstallState(started, installQuery.data);
  const auth = authQuery.data;
  const name = agentName(provider);
  const state = welcomeAgentState(provider, settings);

  if (!open) {
    const installing = isInstallRunning(install);
    const installedLine =
      phase === "signIn" || phase === "terminalSignIn" ? `Installed · up next` : `Up next`;
    const detail =
      state === "ready" ? (
        <span className="inline-flex items-center gap-1.5">
          <ReadyMark />
          {provider.auth.label ? <span>· {provider.auth.label}</span> : null}
        </span>
      ) : installing ? (
        <InstallProgressText install={install} />
      ) : phase === "done" ? (
        (provider.compatibilityAdvisory?.message ??
        provider.unavailableReason ??
        provider.message ??
        null)
      ) : phase === "wait" ? (
        `Checking…`
      ) : waiting ? (
        installedLine
      ) : (
        `Not set up`
      );
    const trailing =
      state === "ready" || waiting ? null : phase === "done" ? (
        settingsLink(
          provider.installed && provider.compatibilityAdvisory?.status === "broken"
            ? `Update`
            : `Details`,
        )
      ) : phase === "wait" ? null : (
        <Button
          size="xs"
          variant={primary ? "default" : "outline"}
          aria-label={`Set up ${name}`}
          disabled={!canSetUp}
          onClick={() => setup.start([instanceId])}
        >
          Set up
        </Button>
      );
    return <AgentRowLayout provider={provider} detail={detail} trailing={trailing} />;
  }

  return (
    <OpenAgentSetup
      key={auth?.flowId ?? "no-flow"}
      environmentId={environmentId}
      provider={provider}
      phase={phase}
      install={install}
      auth={auth}
      authError={auth === null ? authQuery.error : null}
      onRetryAuth={authQuery.refresh}
      canSetUp={canSetUp}
      terminalAvailable={terminalAvailable}
      platform={platform}
      setup={setup}
      onOpenTerminal={onOpenTerminal}
    />
  );
}

function InstallProgressText({ install }: { readonly install: ProviderInstallState | null }) {
  if (install === null || install.totalBytes === null) return `Installing…`;
  return `Installing · ${megabytes(install.downloadedBytes)} of ${megabytes(install.totalBytes)} MB`;
}

function OpenAgentSetup({
  environmentId,
  provider,
  phase,
  install,
  auth,
  authError,
  onRetryAuth,
  canSetUp,
  terminalAvailable,
  platform,
  setup,
  onOpenTerminal,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly phase: WelcomeSetupStep;
  readonly install: ProviderInstallState | null;
  readonly auth: ProviderAuthState | null;
  readonly authError: string | null;
  readonly onRetryAuth: () => void;
  readonly canSetUp: boolean;
  readonly terminalAvailable: boolean;
  readonly platform: Platform;
  readonly setup: WelcomeSetup;
  readonly onOpenTerminal: () => void;
}) {
  const instanceId = provider.instanceId;
  const name = agentName(provider);
  const [marks, setMarks] = useState<AgentSetupMarks>(NO_SETUP_MARKS);
  const { steps, current } = agentSetupSteps({
    phase,
    auth,
    marks,
    canAuthenticate: provider.setup?.canAuthenticate === true,
  });
  const shown = Math.min(current, steps.length - 1);
  return (
    <div>
      <AgentRowLayout
        provider={provider}
        detail={
          <span className="inline-flex items-center gap-2">
            {`Step ${shown + 1} of ${steps.length}`}
            <span className="inline-flex gap-0.5" aria-hidden>
              {steps.map((step, index) => (
                <span
                  key={step.kind}
                  className={cn(
                    "h-0.5 w-4 rounded-full",
                    index < current
                      ? "bg-success"
                      : index === current
                        ? "bg-foreground"
                        : "bg-border",
                  )}
                />
              ))}
            </span>
          </span>
        }
        trailing={
          <Button
            size="xs"
            variant="outline"
            aria-label={`Cancel setup: ${name}`}
            onClick={() => setup.cancel(instanceId)}
          >
            Cancel
          </Button>
        }
      />
      <ol className="mb-3 ml-8 grid gap-3 pt-1">
        {steps.map((step, index) => (
          <StepItem
            key={step.kind}
            number={index + 1}
            status={index < current ? "done" : index === current ? "current" : "todo"}
          >
            <StepBody
              step={step}
              status={index < current ? "done" : index === current ? "current" : "todo"}
              environmentId={environmentId}
              provider={provider}
              install={install}
              auth={auth}
              authError={authError}
              onRetryAuth={onRetryAuth}
              marks={marks}
              onMark={(mark) => setMarks((currentMarks) => ({ ...currentMarks, [mark]: true }))}
              canSetUp={canSetUp}
              terminalAvailable={terminalAvailable}
              platform={platform}
              setup={setup}
              onOpenTerminal={onOpenTerminal}
            />
          </StepItem>
        ))}
      </ol>
    </div>
  );
}

type StepStatus = "done" | "current" | "todo";

function StepItem({
  number,
  status,
  children,
}: {
  readonly number: number;
  readonly status: StepStatus;
  readonly children: ReactNode;
}) {
  return (
    <li
      className={cn("flex gap-3 text-sm", status === "todo" && "opacity-45")}
      aria-current={status === "current" ? "step" : undefined}
    >
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full text-xs tabular-nums",
          status === "done"
            ? "text-success-foreground"
            : status === "current"
              ? "bg-foreground font-semibold text-background"
              : "border border-border text-muted-foreground",
        )}
      >
        {status === "done" ? <CheckIcon className="size-3.5" /> : number}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

function StepTitle({ children, done }: { readonly children: ReactNode; readonly done: boolean }) {
  return (
    <p className={cn("leading-5 text-foreground", done ? "font-normal" : "font-medium")}>
      {children}
    </p>
  );
}

function StepText({ children }: { readonly children: ReactNode }) {
  return <p className="mt-0.5 text-muted-foreground">{children}</p>;
}

function StepActions({ children }: { readonly children: ReactNode }) {
  return <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">{children}</div>;
}

function StepBody({
  step,
  status,
  environmentId,
  provider,
  install,
  auth,
  authError,
  onRetryAuth,
  marks,
  onMark,
  canSetUp,
  terminalAvailable,
  platform,
  setup,
  onOpenTerminal,
}: {
  readonly step: AgentSetupStep;
  readonly status: StepStatus;
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly install: ProviderInstallState | null;
  readonly auth: ProviderAuthState | null;
  readonly authError: string | null;
  readonly onRetryAuth: () => void;
  readonly marks: AgentSetupMarks;
  readonly onMark: (mark: keyof AgentSetupMarks) => void;
  readonly canSetUp: boolean;
  readonly terminalAvailable: boolean;
  readonly platform: Platform;
  readonly setup: WelcomeSetup;
  readonly onOpenTerminal: () => void;
}) {
  const instanceId = provider.instanceId;
  const name = agentName(provider);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, QUIET);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, QUIET);
  const [error, setError] = useState<string | null>(null);
  const [unopenedUrl, setUnopenedUrl] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onCopy: () => onMark("opened") });
  const [pending, setPending] = useState(false);
  const [showCommand, setShowCommand] = useState(true);
  const done = status === "done";
  const current = status === "current";
  const flowId = auth?.flowId ?? null;
  const disabled = !canSetUp || pending;

  const send = async (command: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    setPending(true);
    setError(null);
    const result = await command();
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      setError(commandFailureMessage(result) ?? `Could not sign in. Try again.`);
    }
    return false;
  };

  const unopenedMessage = `Could not open the sign-in page. Copy the link and open it in your browser.`;
  const openPage = (url: string) => {
    setError(null);
    setUnopenedUrl(null);
    openSignInPage(url).then(
      () => onMark("opened"),
      () => {
        setError(unopenedMessage);
        setUnopenedUrl(url);
      },
    );
    const interaction = auth?.interaction;
    if (interaction?.type === "browser" && interaction.requiresConsent && flowId) {
      void send(() =>
        respond({
          environmentId,
          input: {
            instanceId,
            flowId,
            interactionId: interaction.id,
            response: { type: "browser", action: "accept" },
          },
        }),
      );
    }
  };

  const otherWays = current ? (
    <OtherWaysToSignIn
      auth={auth}
      activeMethod={setup.methods.get(instanceId) ?? null}
      disabled={disabled}
      terminalAvailable={terminalAvailable}
      onPickMethod={(methodId) => setup.switchMethod(provider, methodId)}
      onUseTerminal={() => {
        void setup.stopSignIn(instanceId).then((stopped) => {
          if (stopped) onOpenTerminal();
        });
      }}
    />
  ) : null;
  const shownError = error ?? setup.signInErrors.get(instanceId) ?? null;
  const errorLine = shownError ? (
    <p role="alert" className="mt-1 text-xs text-destructive">
      {shownError}
    </p>
  ) : null;
  const copyLink =
    unopenedUrl !== null ? (
      <Button size="xs" variant="outline" onClick={() => copyToClipboard(unopenedUrl, undefined)}>
        {isCopied ? <CheckIcon /> : <CopyIcon />}
        Copy link
      </Button>
    ) : null;

  switch (step.kind) {
    case "install":
    case "terminalInstall": {
      if (done) {
        return (
          <StepTitle done>
            {provider.version ? `Installed · ${provider.version}` : `Installed`}
          </StepTitle>
        );
      }
      const title = <StepTitle done={false}>{`Install ${name}`}</StepTitle>;
      if (!current) return title;
      if (step.kind === "terminalInstall") {
        return (
          <>
            {title}
            <StepText>
              This server cannot install it for you. Install it in a terminal here.
            </StepText>
            <StepActions>
              <Button size="xs" disabled={!terminalAvailable} onClick={onOpenTerminal}>
                Open terminal
              </Button>
            </StepActions>
          </>
        );
      }
      const running = isInstallRunning(install);
      const startError = setup.installErrors.get(instanceId) ?? null;
      const failed = startError !== null || install?.phase === "failed";
      const command = isFirstClassAgentDriver(provider.driver)
        ? vendorCliInstallCommand(provider.driver, platform)
        : null;
      return (
        <>
          {title}
          {running && install?.totalBytes ? (
            <div className="mt-2 h-0.5 w-48 max-w-full rounded-full bg-border">
              <div
                className="h-0.5 rounded-full bg-foreground"
                style={{
                  width: `${Math.min(100, Math.round((install.downloadedBytes / install.totalBytes) * 100))}%`,
                }}
              />
            </div>
          ) : null}
          {failed ? (
            <p role="alert" className="mt-0.5 text-destructive">
              {startError ?? install?.message ?? `Could not install.`}
            </p>
          ) : (
            <StepText>
              {running ? (
                <InstallProgressText install={install} />
              ) : setup.preparing.has(instanceId) ? (
                `Starting the official installer…`
              ) : (
                `Installs with the official installer.`
              )}
            </StepText>
          )}
          <StepActions>
            {!running && !setup.preparing.has(instanceId) ? (
              <Button
                size="xs"
                disabled={!canSetUp}
                onClick={() => setup.requestInstall(instanceId)}
              >
                {failed ? `Retry` : `Install`}
              </Button>
            ) : null}
            {command !== null ? (
              <InlineButton tone="muted" onClick={() => setShowCommand((shownNow) => !shownNow)}>
                {showCommand ? `Hide command` : `Show command`}
              </InlineButton>
            ) : null}
          </StepActions>
          {showCommand && command !== null ? (
            <div className="mt-2">
              <CommandBlock command={command} />
            </div>
          ) : null}
        </>
      );
    }
    case "terminalSignIn": {
      const title = <StepTitle done={done}>{`Sign in to ${name}`}</StepTitle>;
      if (!current) return title;
      return (
        <>
          {title}
          <StepText>Sign in from a terminal here. This page updates when you are done.</StepText>
          <StepActions>
            <Button size="xs" disabled={!terminalAvailable} onClick={onOpenTerminal}>
              Open terminal
            </Button>
          </StepActions>
        </>
      );
    }
    case "signIn": {
      const title = <StepTitle done={done}>{`Sign in to ${name}`}</StepTitle>;
      if (!current) return title;
      const startError = setup.signInErrors.get(instanceId) ?? null;
      const starting = setup.startingSignIn.has(instanceId);
      const failed = startError !== null || step.status === "failed";
      const canStart = !starting && (failed || step.status === "stopped" || step.status === "idle");
      if (authError !== null) {
        return (
          <>
            {title}
            <p role="alert" className="mt-0.5 text-destructive">
              {authError}
            </p>
            <StepActions>
              <Button size="xs" onClick={onRetryAuth}>
                {`Retry`}
              </Button>
              {otherWays}
            </StepActions>
          </>
        );
      }
      return (
        <>
          {title}
          {failed ? (
            <p role="alert" className="mt-0.5 text-destructive">
              {startError ?? step.message ?? `Could not sign in.`}
            </p>
          ) : (
            <StepText>
              {step.status === "verifying"
                ? `Checking your sign-in…`
                : step.status === "stopped" && !starting
                  ? `Sign-in stopped.`
                  : canStart
                    ? "Sign in to continue."
                    : "Getting the sign-in page ready…"}
            </StepText>
          )}
          <StepActions>
            {canStart ? (
              <Button size="xs" disabled={disabled} onClick={() => setup.restartSignIn(provider)}>
                {step.status === "idle" && !failed ? "Sign in" : "Start again"}
              </Button>
            ) : null}
            {otherWays}
          </StepActions>
        </>
      );
    }
    case "openPage": {
      const host = step.host ?? `the sign-in page`;
      if (done && unopenedUrl !== null) {
        return (
          <>
            <StepTitle done>{`Sign in at ${host}`}</StepTitle>
            <StepText>{unopenedMessage}</StepText>
            <StepActions>{copyLink}</StepActions>
          </>
        );
      }
      if (done) {
        return (
          <StepTitle done>
            {`${host} opened`}{" "}
            <span className="text-muted-foreground">
              ·{" "}
              <InlineButton tone="muted" onClick={() => openPage(step.url)}>
                Open again
              </InlineButton>
            </span>
          </StepTitle>
        );
      }
      const title = <StepTitle done={false}>{`Sign in at ${host}`}</StepTitle>;
      if (!current) return title;
      return (
        <>
          {title}
          <StepText>
            {marks.opened
              ? `Finish signing in at ${host}. This page updates when you are done.`
              : `This opens ${host} in a new tab. Sign in with your account, then come back here.`}
          </StepText>
          <StepActions>
            {marks.opened ? (
              <InlineButton tone="muted" onClick={() => openPage(step.url)}>
                Open again
              </InlineButton>
            ) : (
              <Button size="xs" disabled={disabled} onClick={() => openPage(step.url)}>
                {`Open ${host}`}
              </Button>
            )}
            {copyLink}
            {otherWays}
          </StepActions>
          {errorLine}
        </>
      );
    }
    case "pasteCode": {
      const host = step.host ?? `the sign-in page`;
      const title = <StepTitle done={done}>{`Paste the code`}</StepTitle>;
      if (!current || flowId === null) return title;
      const via = step.via;
      const field = via.type === "respond" ? via.fields[0] : undefined;
      const submit = (code: string) =>
        via.type === "complete"
          ? send(() =>
              complete({ environmentId, input: { instanceId, flowId, callbackUrl: code } }),
            )
          : field
            ? send(() =>
                respond({
                  environmentId,
                  input: {
                    instanceId,
                    flowId,
                    interactionId: via.interactionId,
                    response: { type: "credentials", values: { [field.name]: code } },
                  },
                }),
              )
            : Promise.resolve(false);
      return (
        <>
          {title}
          <StepText>{`${host} shows a code when you finish. Paste it here.`}</StepText>
          {via.type === "respond" && via.fields.length !== 1 ? (
            <ProviderAuthCredentialsForm
              fields={via.fields}
              disabled={disabled}
              submitLabel={`Finish`}
              onSubmit={(values) =>
                send(() =>
                  respond({
                    environmentId,
                    input: {
                      instanceId,
                      flowId,
                      interactionId: via.interactionId,
                      response: { type: "credentials", values },
                    },
                  }),
                )
              }
            />
          ) : (
            <CodeForm
              placeholder={`Code from ${host}`}
              disabled={disabled || auth?.phase === "verifying"}
              onSubmit={submit}
            />
          )}
          <StepActions>{otherWays}</StepActions>
          {errorLine}
        </>
      );
    }
    case "copyCode":
      return (
        <CopyCodeStep
          code={step.code}
          done={done}
          current={current}
          onCopied={() => onMark("copied")}
          otherWays={otherWays}
          error={errorLine}
        />
      );
    case "enterCode": {
      const host = step.host ?? `the sign-in page`;
      const title = <StepTitle done={done}>{`Enter it at ${host}`}</StepTitle>;
      if (!current) return title;
      return (
        <>
          {title}
          <StepText>
            {marks.opened
              ? `Finish at ${host}. This page updates when you are done.`
              : `This opens ${host} in a new tab. Paste your code there.`}
          </StepText>
          {provider.driver === "codex" ? (
            <p className="mt-1 text-xs text-muted-foreground">
              First time? Turn on device code sign-in in ChatGPT security settings.
            </p>
          ) : null}
          <StepActions>
            {marks.opened ? (
              <InlineButton tone="muted" onClick={() => openPage(step.url)}>
                Open again
              </InlineButton>
            ) : (
              <Button size="xs" disabled={disabled} onClick={() => openPage(step.url)}>
                {`Open ${host}`}
              </Button>
            )}
            {copyLink}
            {otherWays}
          </StepActions>
          {errorLine}
        </>
      );
    }
    case "credentials": {
      const title = <StepTitle done={done}>{`Sign in to ${name}`}</StepTitle>;
      if (!current || flowId === null) return title;
      return (
        <>
          {title}
          <ProviderAuthCredentialsForm
            key={step.interactionId}
            fields={step.fields}
            disabled={disabled}
            submitLabel={`Finish`}
            onSubmit={(values) =>
              send(() =>
                respond({
                  environmentId,
                  input: {
                    instanceId,
                    flowId,
                    interactionId: step.interactionId,
                    response: { type: "credentials", values },
                  },
                }),
              )
            }
          />
          <StepActions>{otherWays}</StepActions>
          {errorLine}
        </>
      );
    }
  }
}

function CopyCodeStep({
  code,
  done,
  current,
  onCopied,
  otherWays,
  error,
}: {
  readonly code: string;
  readonly done: boolean;
  readonly current: boolean;
  readonly onCopied: () => void;
  readonly otherWays: ReactNode;
  readonly error: ReactNode;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: "sign-in code",
  });
  if (done) {
    return (
      <StepTitle done>
        {`Your code`} <code className="font-mono text-foreground select-all">{code}</code>
      </StepTitle>
    );
  }
  const title = <StepTitle done={false}>{`Copy your code`}</StepTitle>;
  if (!current) return title;
  return (
    <>
      {title}
      <code className="mt-1 block font-mono text-2xl tracking-widest text-foreground select-all">
        {code}
      </code>
      {error}
      <StepActions>
        <Button
          size="xs"
          onClick={() => {
            copyToClipboard(code, undefined);
            onCopied();
          }}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          Copy code
        </Button>
        {otherWays}
      </StepActions>
    </>
  );
}

function CodeForm({
  placeholder,
  disabled,
  onSubmit,
}: {
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onSubmit: (code: string) => Promise<boolean>;
}) {
  const [code, setCode] = useState("");
  return (
    <form
      className="mt-2 flex max-w-md gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const value = code.trim();
        if (!value) return;
        void onSubmit(value).then((sent) => {
          if (sent) setCode("");
        });
      }}
    >
      <Input
        size="sm"
        type="password"
        autoComplete="off"
        aria-label={placeholder}
        placeholder={placeholder}
        value={code}
        disabled={disabled}
        maxLength={16_384}
        onChange={(event) => setCode(event.target.value)}
      />
      <Button type="submit" size="sm" disabled={disabled || !code.trim()}>
        {`Finish`}
      </Button>
    </form>
  );
}

function OtherWaysToSignIn({
  auth,
  activeMethod,
  disabled,
  terminalAvailable,
  onPickMethod,
  onUseTerminal,
}: {
  readonly auth: ProviderAuthState | null;
  readonly activeMethod: string | null;
  readonly disabled: boolean;
  readonly terminalAvailable: boolean;
  readonly onPickMethod: (methodId: string) => void;
  readonly onUseTerminal: () => void;
}) {
  const [open, setOpen] = useState(false);
  const methods = auth?.methods ?? [];
  const active = activeMethod ?? methods[0]?.id ?? null;
  const others = methods.filter((method) => method.id !== active);
  if (others.length === 0 && !terminalAvailable) return null;
  if (!open) {
    return (
      <InlineButton tone="muted" aria-expanded={false} onClick={() => setOpen(true)}>
        Other ways to sign in
      </InlineButton>
    );
  }
  return (
    <span className="flex basis-full flex-wrap items-center gap-2">
      {others.map((method) => (
        <Button
          key={method.id}
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onPickMethod(method.id);
          }}
        >
          {method.name}
        </Button>
      ))}
      {terminalAvailable ? (
        <Button size="xs" variant="outline" disabled={disabled} onClick={onUseTerminal}>
          Use a terminal
        </Button>
      ) : null}
    </span>
  );
}
