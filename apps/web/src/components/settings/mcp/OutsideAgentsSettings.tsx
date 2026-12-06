import {
  connectionRouteId,
  connectionRouteLabel,
  connectionRoutes,
  environmentMcpUrl,
} from "@cocode/client-runtime/connection";
import { offersLinkedEnvironments } from "@cocode/client-runtime/link-request";
import { managedRelaySessionAtom, selectOutsideAgentsSource } from "@cocode/client-runtime/relay";
import { groupMcpClientsByLabel } from "@cocode/client-runtime/state/mcpClients";
import { PeerPairingCodeError } from "@cocode/client-runtime/state/peerPairingCode";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthCreateMcpPatInput,
  type AuthMcpClient,
  AuthMcpClientAccess,
  AuthRelayReadScope,
  type EnvironmentConnectReachability,
  EnvironmentOperationForbiddenError,
  EnvironmentScopeRequiredError,
  type EnvironmentId,
  MCP_CLIENT_LABEL_MAX_LENGTH,
  MCP_PAT_ACTIVE_LIMIT,
  MCP_PAT_DEFAULT_TTL_DAYS,
  MCP_PAT_MAX_TTL_DAYS,
  managedCapabilityDenial,
  managedRuntimeModeDenial,
  mcpClientScopes,
  sessionGrantsScope,
} from "@cocode/contracts";
import type { RelayMcpClientEnvironmentSnapshot } from "@cocode/contracts/relay";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { CheckIcon, CopyIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useId, useState } from "react";

import { requestSignInDialog, useAuth } from "../../../auth/AuthProvider";
import { readCachedCloudLinkState } from "../../../cloud/cloudLinkState";
import { afterFailedCheck } from "../../../cloud/cocodeConnectState";
import { checkReachability, readLinkState } from "../../../cloud/linkEnvironmentAtoms";
import { hasCloudPublicConfig } from "../../../cloud/publicConfig";
import { useCloudLinkController } from "../../../cloud/useCloudLinkController";
import { useCoCodeConnectTurnOn } from "../../../cloud/useCoCodeConnectTurnOn";
import { requestConfirmDialog } from "../../../confirmDialog";
import { isElectron } from "../../../env";
import { useCopyToClipboard, writeTextToClipboard } from "../../../hooks/useCopyToClipboard";
import { useNowMinute } from "../../../hooks/useNowMinute";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useClientSettings } from "../../../hooks/useSettings";
import { readLocalApi } from "../../../localApi";
import {
  type EnvironmentPresentation,
  useEnvironmentIdentities,
  useEnvironments,
  useRelayEnvironmentDiscovery,
} from "../../../state/environments";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { mcpClientEnvironment, mcpClientsMirror } from "../../../state/mcpClients";
import { mintMcpApprovalCodeOn, mintPairingCodeOn } from "../../../state/peerPairingCode";
import { peerLinkEnvironment } from "../../../state/peerLinks";
import { useEnvironmentQuery } from "../../../state/query";
import {
  useEnvironmentScope,
  useEnvironmentSessionState,
  usePreparedConnection,
} from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../../timestampFormat";
import { CommandBlock } from "../../CommandBlock";
import { accessConfig } from "../../auth/ConnectAgentSurface";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { formatAccessTimestamp } from "../ConnectionsSettings.logic";
import { isConnectedWithConfig } from "../scopedSettings";
import { useSettingsScope } from "../SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";
import { searchableSetting } from "../settingsSearch";
import {
  MCP_CLIENT_GUIDES,
  mcpClientHandoff,
  MCP_TOKEN_ENV_VAR,
  MCP_TOKEN_SETUPS,
  type McpClientGuide,
  type McpClientSetup,
} from "./mcpClientGuides";
import { mcpRouteAccess, type McpRouteAccess } from "./mcpRouteAccess";

const OUTSIDE_AGENT_PAIRING_CODE_LABEL = "Outside agent";
const REVOKE_CONSEQUENCE =
  "Stops this agent from making new requests now. Threads it already started keep running.";
const isAuthMcpClientAccess = Schema.is(AuthMcpClientAccess);
const decodeAccessTokenInput = Schema.decodeUnknownOption(AuthCreateMcpPatInput);
const isScopeRequiredError = Schema.is(EnvironmentScopeRequiredError);
const isOperationForbiddenError = Schema.is(EnvironmentOperationForbiddenError);

export function OutsideAgentsSettings() {
  const { scope, environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment ? (
        <ConnectAgentGuide
          key={`guide:${environment.environmentId}`}
          environment={environment}
          supportsMcpClients={listsMcpClients(environment)}
        />
      ) : (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          {scope.kind === "environment"
            ? `Reconnect ${scope.label} to connect outside agents to it.`
            : "Connect an environment to connect outside agents to it."}
        </p>
      )}
      <OutsideAgentsList />
    </SettingsPageContainer>
  );
}

function listsMcpClients(environment: EnvironmentPresentation): boolean {
  return environment.serverConfig?.environment.capabilities.mcpClients === true;
}

function useLastSeenRelayHttpBaseUrl(environmentId: EnvironmentId): string | undefined {
  const discovered =
    useRelayEnvironmentDiscovery().environments.get(environmentId)?.environment.endpoint
      .httpBaseUrl;
  const [lastSeen, setLastSeen] = useState(discovered);
  if (discovered !== undefined && discovered !== lastSeen) setLastSeen(discovered);
  return discovered ?? lastSeen;
}

function ConnectAgentGuide({
  environment,
  supportsMcpClients,
}: {
  readonly environment: EnvironmentPresentation;
  readonly supportsMcpClients: boolean;
}) {
  const gt = useGT();
  const tailscaleHttpsLabel = gt("Tailscale HTTPS");
  const relayHttpBaseUrl = useLastSeenRelayHttpBaseUrl(environment.environmentId);
  const prepared = usePreparedConnection(environment.environmentId);
  const mcpUrl = environmentMcpUrl({
    entry: environment.entry,
    relayHttpBaseUrl,
    connectedTarget: Option.isSome(prepared) ? prepared.value.target : null,
  });
  const routes = connectionRoutes(environment.entry).map((route) => ({
    id: connectionRouteId(route.target),
    label: connectionRouteLabel(route, tailscaleHttpsLabel),
    access: mcpRouteAccess(environment.entry, route, relayHttpBaseUrl),
  }));
  const internetMcpUrl =
    routes.flatMap(({ access }) => (access._tag === "Internet" ? [access.mcpUrl] : []))[0] ?? null;
  const mcpUrlIsCleartext = routes.some(
    ({ access }) => access._tag === "Cleartext" && access.mcpUrl === mcpUrl,
  );

  return (
    <>
      <SettingsSection {...searchableSetting("outside-agents-connect")}>
        <SettingsRow
          title="MCP URL"
          description={
            mcpUrl === null
              ? "This environment has no address that agents can use."
              : relayHttpBaseUrl
                ? "This is the CoCode Connect address. Agents can use it from anywhere. Each route below gives another address."
                : "Agents on this device use this address. Each route below gives another address."
          }
        >
          {mcpUrl === null ? null : (
            <div className="pb-2">
              <GuideCodeBlock label="MCP URL" code={mcpUrl} />
            </div>
          )}
        </SettingsRow>
        <SettingsRow
          title="Routes"
          description="Use the address of a route that the agent can reach."
        >
          <ul aria-label="Routes" className="space-y-3 pt-1 pb-2">
            {routes.map((route) => (
              <li key={route.id} className="space-y-1">
                <div className="flex min-w-0 items-baseline gap-2 text-sm">
                  <span className="shrink-0 font-medium">{route.label}</span>
                  {route.access._tag === "NoAddress" ? null : (
                    <code className="min-w-0 truncate text-xs text-muted-foreground">
                      {route.access.mcpUrl}
                    </code>
                  )}
                </div>
                {route.access._tag === "Cleartext" ? (
                  <Alert variant="warning">
                    <TriangleAlertIcon />
                    <AlertDescription>{routeVerdict(route.access)}</AlertDescription>
                  </Alert>
                ) : (
                  <p className="text-xs text-muted-foreground">{routeVerdict(route.access)}</p>
                )}
              </li>
            ))}
          </ul>
        </SettingsRow>
        {hasCloudPublicConfig() ? <CloudTunnelRow environment={environment} /> : null}
        <LinkedEnvironmentsRow environment={environment} />
        <SettingsRow
          title="Approve a sign-in"
          description={
            environment.serverConfig?.environment.capabilities.mcpHostedApproval === true ? (
              <>
                On a CoCode Connect tunnel, approve with the account linked to this environment.
                Other routes use a pairing code from here or <code>cocode auth pairing create</code>{" "}
                on the host.
              </>
            ) : (
              <>
                The agent opens a sign-in page on this environment. Approve with a pairing code from
                here or <code>cocode auth pairing create</code> on the host.
              </>
            )
          }
          control={<CreatePairingCodeAction environment={environment} />}
        />
        <SettingsRow
          title="Access tokens"
          description="For agents that send a fixed header instead of signing in, such as scripts and CI jobs. A token works only on /mcp."
          control={
            <CreateAccessTokenAction
              environmentId={environment.environmentId}
              supportsMcpClients={supportsMcpClients}
              mcpUrl={mcpUrl}
              mcpUrlIsCleartext={mcpUrlIsCleartext}
            />
          }
        />
      </SettingsSection>
      {mcpUrl === null ? null : (
        <SettingsSection {...searchableSetting("outside-agents-clients")}>
          {MCP_CLIENT_GUIDES.map((guide) => (
            <ClientGuideRow
              key={guide.id}
              guide={guide}
              mcpUrl={guide.reach === "internet" ? internetMcpUrl : mcpUrl}
            />
          ))}
        </SettingsSection>
      )}
    </>
  );
}

function routeVerdict(access: McpRouteAccess): string {
  switch (access._tag) {
    case "NoAddress":
      return "No address that agents can use.";
    case "ThisDevice":
      return "Only agents on the same computer can use it.";
    case "Cleartext":
      return "Plain http. Agents find the server here but cannot finish signing in. Use an https route or CoCode Connect.";
    case "PrivateNetwork":
      return "Agents on this network can sign in. Hosted agents such as ChatGPT cannot reach it.";
    case "Internet":
      return "Any agent can sign in, also hosted agents such as ChatGPT and Claude.";
    default:
      return access satisfies never;
  }
}

function CloudTunnelRow({ environment }: { readonly environment: EnvironmentPresentation }) {
  const environmentId = environment.environmentId;
  const { isLoaded, isSignedIn } = useAuth();
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const controller = useCloudLinkController(environmentId);
  const turnOnHere = useCoCodeConnectTurnOn(environmentId);
  const runCheck = useAtomCommand(checkReachability, { reportFailure: false });
  const readState = useAtomCommand(readLinkState, { reportFailure: false });
  const [check, setCheck] = useState<
    | "idle"
    | "running"
    | { readonly result: EnvironmentConnectReachability | null; readonly since: string | null }
  >("idle");
  const [connecting, setConnecting] = useState(false);

  const linkState = controller.linkState.data;
  const reported = linkState?.reachability;
  const reachability =
    check === "running"
      ? "checking"
      : check === "idle"
        ? (reported ?? null)
        : reported !== undefined && check.since !== null && reported.checkedAt > check.since
          ? reported
          : check.result;

  const runReachabilityCheck = async () => {
    setCheck("running");
    const prior = readCachedCloudLinkState({ environmentId });
    const result = await runCheck({ target: { environmentId } });
    controller.linkState.refresh();
    if (result._tag === "Success") {
      setCheck({ result: result.value, since: result.value.checkedAt });
      return;
    }
    const latest = await readState({ target: { environmentId } });
    setCheck(afterFailedCheck(prior, latest._tag === "Success" ? latest.value : null));
  };

  const turnOn = async () => {
    setConnecting(true);
    const ok = await controller.reconcileCloudState({
      managedTunnel: true,
      publish: controller.publishAgentActivity,
    });
    if (!ok) {
      setConnecting(false);
      return;
    }
    await runReachabilityCheck();
    setConnecting(false);
  };

  const waiting =
    (connecting && !controller.managedTunnelActive) ||
    (controller.managedTunnelActive &&
      reachability !== null &&
      reachability !== "checking" &&
      reachability.status === "unreachable");
  const refreshLinkState = useEffectEvent(() => controller.linkState.refresh());
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- polls the server's link state while the tunnel starts or recovers
  useEffect(() => {
    if (!waiting) return;
    const interval = window.setInterval(() => refreshLinkState(), 5_000);
    return () => window.clearInterval(interval);
  }, [waiting]);

  if (!isLoaded) {
    return (
      <SettingsRow
        title="CoCode Connect"
        description={
          <span role="status" className="inline-flex items-center gap-1.5">
            <Spinner size="xs" tone="muted" />
            Checking CoCode Connect…
          </span>
        }
      />
    );
  }

  if (!isSignedIn) {
    return (
      <SettingsRow
        title="CoCode Connect"
        description={`Cloud apps such as ChatGPT, Claude, and Poke need a public address to reach ${environment.label}.`}
        control={
          <Button size="xs" variant="outline" onClick={requestSignInDialog}>
            Sign in to CoCode Connect
          </Button>
        }
      />
    );
  }

  if (!canReadRelay) {
    return (
      <SettingsRow
        title="CoCode Connect"
        description={`This device needs the View relay permission on ${environment.label}.`}
      />
    );
  }

  if (controller.managedTunnelActive) {
    const checking = reachability === "checking";
    return (
      <SettingsRow
        title="CoCode Connect"
        description={
          checking ? (
            <span role="status" className="inline-flex items-center gap-1.5">
              <Spinner size="xs" tone="muted" />
              Checking tunnel…
            </span>
          ) : reachability?.status === "reachable" ? (
            "Tunnel reachable. Cloud apps such as ChatGPT, Claude, and Poke can connect."
          ) : reachability?.status === "unreachable" ? (
            `${environment.label}'s CoCode Connect tunnel is offline.`
          ) : (
            "Tunnel is active. Check reachability if cloud apps cannot connect."
          )
        }
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={checking}
            onClick={() => void runReachabilityCheck()}
          >
            {checking ? "Checking…" : reachability === null ? "Check tunnel" : "Check again"}
          </Button>
        }
      >
        {reachability !== null &&
        reachability !== "checking" &&
        reachability.status === "unreachable" ? (
          <div className="pb-2">
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                {reachability.reason} Fix: {reachability.fix}
              </AlertDescription>
            </Alert>
          </div>
        ) : null}
      </SettingsRow>
    );
  }

  return (
    <SettingsRow
      title="CoCode Connect"
      description={
        turnOnHere.kind === "policy"
          ? turnOnHere.reason
          : `${environment.label} gets a public https address for cloud apps, with no router setup.`
      }
      control={
        turnOnHere.kind === "here" ? (
          <Button size="xs" variant="outline" disabled={connecting} onClick={() => void turnOn()}>
            {connecting ? "Connecting…" : "Turn on"}
          </Button>
        ) : turnOnHere.kind === "on-host" ? (
          <Button size="xs" variant="outline" onClick={() => void runReachabilityCheck()}>
            Check again
          </Button>
        ) : undefined
      }
    >
      {turnOnHere.kind === "on-host" ? (
        <div className="space-y-2 pb-2">
          <CommandBlock command="cocode connect link" />
          <p className="text-xs text-muted-foreground">Restart CoCode on {environment.label}.</p>
        </div>
      ) : controller.operationError || controller.tunnelLimit !== null ? (
        <div className="space-y-2 pb-2 text-xs text-destructive-foreground">
          {controller.operationError ? <p>{controller.operationError}</p> : null}
          {controller.tunnelLimit !== null ? (
            <p>
              Your CoCode Connect account is out of tunnels.{" "}
              <Link
                to="/settings/access"
                search={{ machine: environmentId }}
                className="underline underline-offset-2"
              >
                Manage tunnels
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </SettingsRow>
  );
}

function LinkedEnvironmentsRow({ environment }: { readonly environment: EnvironmentPresentation }) {
  const offered = offersLinkedEnvironments(environment.serverConfig);
  const links = useEnvironmentQuery(
    offered
      ? peerLinkEnvironment.list({ environmentId: environment.environmentId, input: {} })
      : null,
  ).data?.links;
  const identities = useEnvironmentIdentities();
  if (!offered || links === undefined || links.length === 0) return null;
  const named = links.map((link) => {
    const name =
      identities.find((identity) => identity.environmentId === link.environmentId)?.label ??
      link.label;
    return `${name} · ${link.status === "expired" ? "Expired" : accessConfig[link.access].label}`;
  });
  return (
    <SettingsRow
      title="Linked environments"
      description={`Outside agents connected to ${environment.label} can also reach ${named.join(", ")}, capped at each link's access level.`}
    />
  );
}

function CreatePairingCodeAction({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const environmentId = environment.environmentId;
  const canCreate = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const session = useEnvironmentSessionState(environmentId).data;
  const policy = useManagedPolicy(environmentId);
  const remoteDenial = managedCapabilityDenial(policy, "remoteClients");
  const supportsApprovalCodes =
    environment.serverConfig?.environment.capabilities.mcpApprovalCodes === true;
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<AuthMcpClientAccess>("read-only");
  const [code, setCode] = useState<{
    readonly credential: string;
    readonly expiresAt: number | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNowSecond();
  const levelDisabledReason = (level: AuthMcpClientAccess): string | undefined =>
    remoteDenial ??
    (session !== null &&
    !mcpClientScopes(level).every((scope) => sessionGrantsScope(session, scope))
      ? `This device cannot grant this on ${environment.label}.`
      : level === "read-only"
        ? undefined
        : managedRuntimeModeDenial(policy, level));
  const selectedReason = levelDisabledReason(access);
  const expired = code !== null && code.expiresAt !== null && now >= code.expiresAt;
  const secondsLeft =
    code === null || code.expiresAt === null
      ? 0
      : Math.max(0, Math.floor((code.expiresAt - now) / 1000));
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    setOpen(next);
    if (!next) {
      setAccess("read-only");
      setCode(null);
      setError(null);
    }
  };
  const create = async () => {
    setBusy(true);
    setError(null);
    if (supportsApprovalCodes) {
      const minted = await mintMcpApprovalCodeOn(environmentId, access);
      setBusy(false);
      if (Result.isSuccess(minted)) {
        setCode({
          credential: minted.success.credential,
          expiresAt: minted.success.expiresAt.epochMilliseconds,
        });
      } else {
        setError(pairingCodeFailureMessage(minted.failure));
      }
      return;
    }
    const minted = await mintPairingCodeOn(environmentId, access, {
      label: OUTSIDE_AGENT_PAIRING_CODE_LABEL,
      purpose: "agent",
    });
    setBusy(false);
    if (Result.isSuccess(minted)) setCode({ credential: minted.success, expiresAt: null });
    else setError(pairingCodeFailureMessage(minted.failure));
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button size="xs" variant="outline" disabled={!canCreate || remoteDenial !== undefined}>
            Create pairing code
          </Button>
        }
      />
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Create a pairing code</DialogTitle>
          <DialogDescription>
            {supportsApprovalCodes
              ? "Enter the code on the agent's sign-in page. It locks access to the level you pick, works once, and expires in a few minutes."
              : "Enter the code on the agent's sign-in page and pick the same access there. It works once and expires in a few minutes."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {code === null ? (
              <AccessSelect
                value={access}
                disabled={busy}
                disabledReason={levelDisabledReason}
                onChange={setAccess}
              />
            ) : expired ? (
              <p className="text-xs text-muted-foreground">The code expired.</p>
            ) : (
              <>
                <GuideCodeBlock label="Pairing code" code={code.credential} />
                {code.expiresAt !== null ? (
                  <p className="text-xs text-muted-foreground">
                    {`Expires ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")} · one use`}
                  </p>
                ) : null}
              </>
            )}
            {error === null ? null : (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {code === null || expired ? (
            <Button
              size="sm"
              disabled={busy || selectedReason !== undefined}
              onClick={() => void create()}
            >
              {busy ? "Creating…" : code === null ? "Create code" : "New code"}
            </Button>
          ) : (
            <DialogClose render={<Button size="sm" variant="outline" />}>Done</DialogClose>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const isPeerPairingCodeError = Schema.is(PeerPairingCodeError);

function pairingCodeFailureMessage(failure: unknown): string {
  return isPeerPairingCodeError(failure) && failure.reason === "not_allowed"
    ? "This session cannot create a pairing code with that access."
    : "Could not create a pairing code. Try again.";
}

function AccessSelect({
  value,
  disabled,
  disabledReason,
  onChange,
}: {
  readonly value: AuthMcpClientAccess;
  readonly disabled: boolean;
  readonly disabledReason?: (access: AuthMcpClientAccess) => string | undefined;
  readonly onChange: (access: AuthMcpClientAccess) => void;
}) {
  const labelId = useId();
  const reason = disabledReason?.(value);
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium">
        Access
      </span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (isAuthMcpClientAccess(next)) onChange(next);
        }}
      >
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue>{accessConfig[value].label}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {AuthMcpClientAccess.literals.map((option) => (
            <SelectItem
              key={option}
              value={option}
              disabled={disabledReason?.(option) !== undefined}
            >
              {accessConfig[option].label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <p className="text-xs text-muted-foreground">{reason ?? accessConfig[value].description}</p>
    </div>
  );
}

function CreateAccessTokenAction({
  environmentId,
  supportsMcpClients,
  mcpUrl,
  mcpUrlIsCleartext,
}: {
  readonly environmentId: EnvironmentId;
  readonly supportsMcpClients: boolean;
  readonly mcpUrl: string | null;
  readonly mcpUrlIsCleartext: boolean;
}) {
  const canCreate = useEnvironmentScope(environmentId, AuthAccessWriteScope) && supportsMcpClients;
  const createToken = useAtomCommand(mcpClientEnvironment.createToken, {
    label: "create access token",
  });
  const labelId = useId();
  const lifetimeId = useId();
  const confirmationId = useId();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState<AuthMcpClientAccess>("read-only");
  const [lifetimeDays, setLifetimeDays] = useState(String(MCP_PAT_DEFAULT_TTL_DAYS));
  const [confirmation, setConfirmation] = useState("");
  const [token, setToken] = useState<Redacted.Redacted<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = decodeAccessTokenInput({ label, access, ttlDays: Number(lifetimeDays) });
  const confirmed = !runsCommandsUnasked(access) || confirmation === access;
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    setOpen(next);
    if (!next) {
      setLabel("");
      setAccess("read-only");
      setLifetimeDays(String(MCP_PAT_DEFAULT_TTL_DAYS));
      setConfirmation("");
      setToken(null);
      setError(null);
    }
  };
  const create = async () => {
    if (Option.isNone(input) || !confirmed) return;
    setBusy(true);
    setError(null);
    const result = await createToken({ environmentId, input: input.value });
    setBusy(false);
    if (result._tag === "Success") setToken(result.value.token);
    else if (!isAtomCommandInterrupted(result)) {
      setError(accessTokenFailureMessage(squashAtomCommandFailure(result)));
    }
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button size="xs" variant="outline" disabled={!canCreate}>
            Create access token
          </Button>
        }
      />
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {token === null ? "Create an access token" : "Copy the access token"}
          </DialogTitle>
          <DialogDescription>
            {token === null
              ? "The agent sends the token in a header. Revoke it from this page when the agent no longer needs it."
              : `CoCode shows this token only once. Set it as ${MCP_TOKEN_ENV_VAR} where the agent runs. The setups below read it from there.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {token === null ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor={labelId}>Label</Label>
                  <Input
                    id={labelId}
                    value={label}
                    placeholder="ci"
                    maxLength={MCP_CLIENT_LABEL_MAX_LENGTH}
                    disabled={busy}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </div>
                <AccessSelect
                  value={access}
                  disabled={busy}
                  onChange={(next) => {
                    setAccess(next);
                    setConfirmation("");
                  }}
                />
                {runsCommandsUnasked(access) ? (
                  <>
                    <Alert variant="warning">
                      <TriangleAlertIcon />
                      <AlertDescription>
                        Anyone with this token can start threads that run commands without your
                        approval.
                      </AlertDescription>
                    </Alert>
                    <div className="space-y-1.5">
                      <Label htmlFor={confirmationId}>
                        Type <code>{access}</code> to confirm
                      </Label>
                      <Input
                        id={confirmationId}
                        value={confirmation}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        onChange={(event) => setConfirmation(event.target.value)}
                      />
                    </div>
                  </>
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor={lifetimeId}>Lifetime in days</Label>
                  <Input
                    id={lifetimeId}
                    type="number"
                    min={1}
                    max={MCP_PAT_MAX_TTL_DAYS}
                    value={lifetimeDays}
                    disabled={busy}
                    onChange={(event) => setLifetimeDays(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    From 1 to {MCP_PAT_MAX_TTL_DAYS} days. A token cannot last forever.
                  </p>
                </div>
                {mcpUrlIsCleartext ? (
                  <Alert variant="warning">
                    <TriangleAlertIcon />
                    <AlertDescription>
                      {mcpUrl} uses plain http. Anyone on that network can read the token. Use an
                      https route or CoCode Connect if you can.
                    </AlertDescription>
                  </Alert>
                ) : null}
              </>
            ) : (
              <AccessTokenReveal token={token} mcpUrl={mcpUrl} />
            )}
            {error === null ? null : (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {token === null ? (
            <Button
              size="sm"
              disabled={busy || Option.isNone(input) || !confirmed}
              onClick={() => void create()}
            >
              {busy ? "Creating…" : "Create token"}
            </Button>
          ) : (
            <DialogClose render={<Button size="sm" variant="outline" />}>Done</DialogClose>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function runsCommandsUnasked(access: AuthMcpClientAccess): boolean {
  return access === "auto" || access === "full-access";
}

function accessTokenFailureMessage(failure: unknown): string {
  if (isScopeRequiredError(failure)) {
    return "This session cannot create a token with that access.";
  }
  if (isOperationForbiddenError(failure) && failure.reason === "mcp_pat_limit_reached") {
    return `This environment already has ${MCP_PAT_ACTIVE_LIMIT} active tokens. Revoke one first.`;
  }
  return "Could not create the token. Try again.";
}

function AccessTokenReveal({
  token,
  mcpUrl,
}: {
  readonly token: Redacted.Redacted<string>;
  readonly mcpUrl: string | null;
}) {
  return (
    <>
      <GuideCodeBlock label="Access token" code={Redacted.value(token)} />
      {mcpUrl === null
        ? null
        : MCP_TOKEN_SETUPS.map((guide) => (
            <div key={guide.id} className="space-y-1.5">
              <h3 className="text-xs font-medium">{guide.name}</h3>
              <ClientSetup name={guide.name} setup={guide.setup} mcpUrl={mcpUrl} />
            </div>
          ))}
    </>
  );
}

function OutsideAgentsList() {
  const { environments } = useEnvironments();
  const discovery = useRelayEnvironmentDiscovery();
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const mirror = useEnvironmentQuery(accountId === null ? null : mcpClientsMirror(accountId));
  const snapshots = mirror.data ?? [];
  const savedIds = new Set(environments.map(({ environmentId }) => environmentId));
  const unsaved = snapshots.filter(({ environmentId }) => !savedIds.has(environmentId));
  if (environments.length === 0 && unsaved.length === 0 && mirror.error === null) return null;
  return (
    <SettingsSection title="Agents">
      {mirror.error === null ? null : (
        <SettingsRow title="Could not load agents from CoCode Connect" description={mirror.error} />
      )}
      {environments.map((environment) => (
        <EnvironmentAgents
          key={environment.environmentId}
          environmentId={environment.environmentId}
          label={environment.label}
          environment={environment}
          mirror={snapshots.find(
            ({ environmentId }) => environmentId === environment.environmentId,
          )}
        />
      ))}
      {unsaved.map((snapshot) => (
        <EnvironmentAgents
          key={snapshot.environmentId}
          environmentId={snapshot.environmentId}
          label={
            discovery.environments.get(snapshot.environmentId)?.environment.label ??
            snapshot.environmentId
          }
          environment={null}
          mirror={snapshot}
        />
      ))}
    </SettingsSection>
  );
}

function EnvironmentAgents({
  environmentId,
  label,
  environment,
  mirror,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly environment: EnvironmentPresentation | null;
  readonly mirror: RelayMcpClientEnvironmentSnapshot | undefined;
}) {
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const source = selectOutsideAgentsSource({
    connected: environment !== null && isConnectedWithConfig(environment),
    listsAgents: environment !== null && listsMcpClients(environment),
    canRead,
    mirror,
  });
  switch (source._tag) {
    case "Live":
      return <LiveEnvironmentAgents environmentId={environmentId} label={label} />;
    case "Mirror":
      return <MirroredEnvironmentAgents label={label} snapshot={source.snapshot} />;
    case "NotConnected":
      return (
        <EnvironmentAgentsRow
          label={label}
          description={`Connect to ${label} to see its agents.`}
        />
      );
    case "UpdateRequired":
      return (
        <EnvironmentAgentsRow
          label={label}
          description="Update CoCode on this environment. This version cannot list its outside agents."
        />
      );
    case "NoAccess":
      return (
        <EnvironmentAgentsRow
          label={label}
          description={
            <>
              This session cannot see the agents on this environment. Run{" "}
              <code>cocode auth session list</code> on the host to see them.
            </>
          }
        />
      );
    default:
      return source satisfies never;
  }
}

function EnvironmentAgentsRow({
  label,
  status,
  description,
  children,
}: {
  readonly label: string;
  readonly status?: string;
  readonly description: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <SettingsRow
      role="group"
      aria-label={label}
      title={label}
      status={status}
      description={description}
    >
      {children}
    </SettingsRow>
  );
}

function LiveEnvironmentAgents({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const canRevoke = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const agents = useEnvironmentQuery(mcpClientEnvironment.list({ environmentId, input: {} }));
  const clients = agents.data?.clients ?? [];
  return (
    <EnvironmentAgentsRow
      label={label}
      description={
        agents.error !== null ? (
          `Could not load the agents. ${agents.error}`
        ) : agents.data === null ? (
          <span role="status">Loading agents…</span>
        ) : clients.length === 0 ? (
          "No outside agents yet. Connect one with the guide above."
        ) : undefined
      }
    >
      {clients.length === 0 ? null : (
        <McpClientGroups clients={clients} revoke={{ environmentId, canRevoke }} />
      )}
    </EnvironmentAgentsRow>
  );
}

function MirroredEnvironmentAgents({
  label,
  snapshot,
}: {
  readonly label: string;
  readonly snapshot: RelayMcpClientEnvironmentSnapshot;
}) {
  const nowMinute = useNowMinute();
  return (
    <EnvironmentAgentsRow
      label={label}
      status={`As of ${formatRelativeTimeLabel(DateTime.formatIso(snapshot.receivedAt), Date.parse(`${nowMinute}Z`))}`}
      description={
        snapshot.clients.length === 0 ? (
          "No outside agents yet."
        ) : (
          <>
            This page cannot revoke these agents. They can still act on {label} if they reach it
            another way. To revoke one, open this page on a device that reaches {label}, or run{" "}
            <code>cocode auth session revoke</code> on the host.
          </>
        )
      }
    >
      {snapshot.clients.length === 0 ? null : (
        <McpClientGroups clients={snapshot.clients} revoke={null} />
      )}
    </EnvironmentAgentsRow>
  );
}

function McpClientGroups({
  clients,
  revoke,
}: {
  readonly clients: ReadonlyArray<AuthMcpClient>;
  readonly revoke: { readonly environmentId: EnvironmentId; readonly canRevoke: boolean } | null;
}) {
  return (
    <div className="space-y-3 pt-1 pb-2">
      {groupMcpClientsByLabel(clients).map((group) => (
        <div key={group.label}>
          <div className="flex min-h-5 items-baseline gap-2">
            <h4 className="text-sm font-medium text-foreground">{group.label}</h4>
            {group.clients.length > 1 ? (
              <span className="text-xs text-muted-foreground">{group.clients.length} sign-ins</span>
            ) : null}
          </div>
          <ul aria-label={`${group.label} sign-ins`} className="divide-y divide-border/60">
            {group.clients.map((client) => (
              <McpClientRow key={client.sessionId} client={client}>
                {revoke === null ? null : (
                  <RevokeMcpClientButton
                    environmentId={revoke.environmentId}
                    client={client}
                    canRevoke={revoke.canRevoke}
                  />
                )}
              </McpClientRow>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function McpClientRow({
  client,
  children,
}: {
  readonly client: AuthMcpClient;
  readonly children: ReactNode;
}) {
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const lastUsed =
    client.lastUsedAt === null
      ? "No use recorded"
      : `Last used ${formatRelativeTimeLabel(DateTime.formatIso(client.lastUsedAt), Date.parse(`${nowMinute}Z`))}`;
  return (
    <li className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-0.5 text-xs">
        <p className="text-foreground">
          {credentialLabel(client.credential)} ·{" "}
          {client.access === null ? "Access not recorded" : accessConfig[client.access].label}
        </p>
        <p className="text-muted-foreground">
          {lastUsed} · Expires{" "}
          {formatAccessTimestamp(DateTime.formatIso(client.expiresAt), timestampFormat)}
        </p>
      </div>
      {children}
    </li>
  );
}

function RevokeMcpClientButton({
  environmentId,
  client,
  canRevoke,
}: {
  readonly environmentId: EnvironmentId;
  readonly client: AuthMcpClient;
  readonly canRevoke: boolean;
}) {
  const revoke = useAtomCommand(mcpClientEnvironment.revoke, { label: "revoke outside agent" });
  const [busy, setBusy] = useState(false);
  const confirmRevoke = async () => {
    const confirmed = await (requestConfirmDialog(
      `Revoke ${client.label}?\n${REVOKE_CONSEQUENCE}`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await revoke({ environmentId, input: client.sessionId });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Could not revoke ${client.label}`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  return (
    <Button
      size="xs"
      variant="destructive-outline"
      disabled={!canRevoke || busy}
      onClick={() => void confirmRevoke()}
    >
      {busy ? "Revoking…" : "Revoke"}
    </Button>
  );
}

function credentialLabel(credential: AuthMcpClient["credential"]): string {
  switch (credential) {
    case "oauth":
      return "OAuth";
    case "personal-access-token":
      return "Access token";
    case "peer-link":
      return "Linked environment";
    case "cli":
      return "cocode thread";
    case null:
      return "Sign-in";
    default:
      return credential satisfies never;
  }
}

function ClientGuideRow({
  guide,
  mcpUrl,
}: {
  readonly guide: McpClientGuide;
  readonly mcpUrl: string | null;
}) {
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const action = mcpUrl === null ? null : mcpClientHandoff(guide, mcpUrl);
  const handOff = async () => {
    if (action === null) return;
    setHandoffError(null);
    const api = readLocalApi();
    if (api === undefined) {
      setHandoffError("Could not open the app. Use the setup instructions below.");
      return;
    }
    try {
      if (action.copy !== null) {
        const copied = await writeTextToClipboard(action.copy.text, `${guide.name} setup`);
        if (!copied) {
          setHandoffError("Could not copy. Use the setup instructions below.");
          return;
        }
        toastManager.add({
          type: "success",
          title: action.copy.title,
          ...(isElectron && action.appUrl === null
            ? {}
            : {
                actionProps: {
                  children: action.appUrl === null ? `Open ${guide.name}` : `Get ${guide.name}`,
                  onClick: () => {
                    void api.shell.openExternal(action.url).catch(() => {
                      setHandoffError("Could not open the app. Use the setup instructions below.");
                    });
                  },
                },
              }),
        });
      }
      if (action.appUrl !== null && !isElectron) {
        window.location.assign(action.appUrl);
      } else if (action.appUrl !== null) {
        await api.shell.openExternal(action.appUrl).catch(() => api.shell.openExternal(action.url));
      } else {
        await api.shell.openExternal(action.url);
      }
    } catch (error) {
      setHandoffError(
        error instanceof Error
          ? `${error.message} Use the setup instructions below.`
          : "Could not connect the app. Use the setup instructions below.",
      );
    }
  };
  return (
    <SettingsRow
      title={
        guide.logo ? (
          <span className="inline-flex items-center gap-2">
            <img
              src={guide.logo}
              alt=""
              className="size-5 rounded-md ring-1 ring-black/10 dark:ring-white/12"
            />
            <span>{guide.name}</span>
          </span>
        ) : (
          guide.name
        )
      }
      description={guide.note}
      status={
        guide.docsUrl === null ? null : (
          <a
            href={guide.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            Vendor instructions
          </a>
        )
      }
    >
      <div className="space-y-2 pb-2">
        {mcpUrl === null ? (
          <p className="text-xs text-muted-foreground">
            {guide.name} needs an address on the internet, such as CoCode Connect.
          </p>
        ) : (
          <>
            {action === null ? null : (
              <Button onClick={() => void handOff()}>{action.label}</Button>
            )}
            {handoffError === null ? null : <p role="alert">{handoffError}</p>}
            {guide.handoff?._tag === "Message" && action?.copy ? (
              <GuideCodeBlock label={`${guide.name} setup message`} code={action.copy.text} />
            ) : null}
            <ClientSetup name={guide.name} setup={guide.setup} mcpUrl={mcpUrl} />
          </>
        )}
      </div>
    </SettingsRow>
  );
}

function ClientSetup({
  name,
  setup,
  mcpUrl,
}: {
  readonly name: string;
  readonly setup: McpClientSetup;
  readonly mcpUrl: string;
}) {
  switch (setup._tag) {
    case "Commands":
      return <GuideCodeBlock label={`${name} commands`} code={setup.commands(mcpUrl)} />;
    case "ConfigFile":
      return (
        <>
          <p className="text-xs text-muted-foreground">
            Add this to <code>{setup.file}</code>.
          </p>
          <GuideCodeBlock label={`${name} ${setup.file}`} code={setup.config(mcpUrl)} />
        </>
      );
    case "Steps":
      return (
        <>
          <ol className="list-decimal space-y-0.5 ps-5 text-xs text-muted-foreground">
            {setup.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <GuideCodeBlock label={`${name} server URL`} code={mcpUrl} />
        </>
      );
    default:
      return setup satisfies never;
  }
}

function GuideCodeBlock({ label, code }: { readonly label: string; readonly code: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500, target: label });
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 py-1.5 ps-3 pe-1.5"
    >
      <pre className="min-w-0 flex-1 overflow-x-auto py-1 font-mono text-xs leading-relaxed">
        {code}
      </pre>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={`Copy ${label}`}
        onClick={() => copyToClipboard(code, undefined)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}
