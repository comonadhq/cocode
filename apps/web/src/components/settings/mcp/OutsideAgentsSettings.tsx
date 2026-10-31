import {
  connectionRouteId,
  connectionRouteLabel,
  connectionRoutes,
  environmentMcpUrl,
} from "@cocode/client-runtime/connection";
import { groupMcpClientsByLabel } from "@cocode/client-runtime/state/mcpClients";
import { PeerPairingCodeError } from "@cocode/client-runtime/state/peerPairingCode";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthMcpClient,
  AuthMcpClientAccess,
  type EnvironmentId,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { Check, Copy } from "lucide";
import { TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { useNowMinute } from "../../../hooks/useNowMinute";
import {
  type EnvironmentPresentation,
  useRelayEnvironmentDiscovery,
} from "../../../state/environments";
import { mcpClientEnvironment } from "../../../state/mcpClients";
import { mintPairingCodeOn } from "../../../state/peerPairingCode";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope, usePreparedConnection } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../../timestampFormat";
import { accessConfig } from "../../auth/ConnectAgentSurface";
import { MorphIcon } from "../../MorphIcon";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { formatAccessTimestamp } from "../ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME } from "../itemRows";
import { useSettingsScope } from "../SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";
import { searchableSetting } from "../settingsSearch";
import {
  MCP_CLIENT_GUIDES,
  MCP_CLIENT_GUIDES_CHECKED_ON,
  type McpClientGuide,
  type McpClientSetup,
} from "./mcpClientGuides";
import { mcpRouteAccess, type McpRouteAccess } from "./mcpRouteAccess";

const OUTSIDE_AGENT_PAIRING_CODE_LABEL = "Outside agent";
const REVOKE_CONSEQUENCE =
  "Stops this agent from making new requests now. Threads it already started keep running.";
const isAuthMcpClientAccess = Schema.is(AuthMcpClientAccess);

export function OutsideAgentsSettings() {
  const { scope, environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment ? (
        <>
          <ConnectAgentGuide key={`guide:${environment.environmentId}`} environment={environment} />
          <OutsideAgentsList
            key={`agents:${environment.environmentId}`}
            environment={environment}
          />
        </>
      ) : (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          {scope.kind === "environment"
            ? `Reconnect ${scope.label} to connect outside agents to it.`
            : "Connect an environment to connect outside agents to it."}
        </p>
      )}
    </SettingsPageContainer>
  );
}

function useLastSeenRelayHttpBaseUrl(environmentId: EnvironmentId): string | undefined {
  const discovered =
    useRelayEnvironmentDiscovery().environments.get(environmentId)?.environment.endpoint
      .httpBaseUrl;
  const [lastSeen, setLastSeen] = useState(discovered);
  if (discovered !== undefined && discovered !== lastSeen) setLastSeen(discovered);
  return discovered ?? lastSeen;
}

function ConnectAgentGuide({ environment }: { readonly environment: EnvironmentPresentation }) {
  const relayHttpBaseUrl = useLastSeenRelayHttpBaseUrl(environment.environmentId);
  const prepared = usePreparedConnection(environment.environmentId);
  const mcpUrl = environmentMcpUrl({
    entry: environment.entry,
    relayHttpBaseUrl,
    connectedTarget: Option.isSome(prepared) ? prepared.value.target : null,
  });
  const routes = connectionRoutes(environment.entry).map((route) => ({
    id: connectionRouteId(route.target),
    label: connectionRouteLabel(route),
    access: mcpRouteAccess(environment.entry, route, relayHttpBaseUrl),
  }));
  const internetMcpUrl =
    routes.flatMap(({ access }) => (access._tag === "Internet" ? [access.mcpUrl] : []))[0] ?? null;

  return (
    <>
      <SettingsSection {...searchableSetting("outside-agents-connect")}>
        <SettingsRow
          title="MCP URL"
          description={
            mcpUrl === null
              ? "This environment has no address that agents can use."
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
        <SettingsRow
          title="Approve a sign-in"
          description={
            <>
              The agent opens a sign-in page on this environment. Approve it with a pairing code
              from here, or from <code>cocode auth pairing create</code> on the host.
            </>
          }
          control={<CreatePairingCodeAction environmentId={environment.environmentId} />}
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

function CreatePairingCodeAction({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canCreate = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<AuthMcpClientAccess>("read-only");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    const minted = await mintPairingCodeOn(environmentId, access, OUTSIDE_AGENT_PAIRING_CODE_LABEL);
    setBusy(false);
    if (Result.isSuccess(minted)) setCode(minted.success);
    else setError(pairingCodeFailureMessage(minted.failure));
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button size="xs" variant="outline" disabled={!canCreate}>
            Create pairing code
          </Button>
        }
      />
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Create a pairing code</DialogTitle>
          <DialogDescription>
            Enter the code on the agent&apos;s sign-in page and pick the same access there. It works
            once and expires in a few minutes.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {code === null ? (
              <PairingAccessSelect value={access} disabled={busy} onChange={setAccess} />
            ) : (
              <GuideCodeBlock label="Pairing code" code={code} />
            )}
            {error === null ? null : (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {code === null ? (
            <Button size="sm" disabled={busy} onClick={() => void create()}>
              {busy ? "Creating…" : "Create code"}
            </Button>
          ) : (
            <DialogClose render={<Button size="sm" variant="outline" />}>Done</DialogClose>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function pairingCodeFailureMessage(failure: unknown): string {
  return failure instanceof PeerPairingCodeError && failure.reason === "not_allowed"
    ? "This session cannot create a pairing code with that access."
    : "Could not create a pairing code. Try again.";
}

function PairingAccessSelect({
  value,
  disabled,
  onChange,
}: {
  readonly value: AuthMcpClientAccess;
  readonly disabled: boolean;
  readonly onChange: (access: AuthMcpClientAccess) => void;
}) {
  const labelId = useId();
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
            <SelectItem key={option} value={option}>
              {accessConfig[option].label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <p className="text-xs text-muted-foreground">{accessConfig[value].description}</p>
    </div>
  );
}

function OutsideAgentsList({ environment }: { readonly environment: EnvironmentPresentation }) {
  const { environmentId } = environment;
  const listsAgents = environment.serverConfig?.environment.capabilities.mcpClients === true;
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canRevoke = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const agents = useEnvironmentQuery(
    listsAgents && canRead ? mcpClientEnvironment.list({ environmentId, input: {} }) : null,
  );
  return (
    <SettingsSection title="Agents">
      {!listsAgents ? (
        <SettingsRow
          title="Update CoCode on this environment"
          description="This version cannot list its outside agents. Agents can still connect with the guide above."
        />
      ) : !canRead ? (
        <SettingsRow
          title="This session cannot see the agents on this environment."
          description={
            <>
              Run <code>cocode auth session list</code> on the host to see them.
            </>
          }
        />
      ) : agents.error !== null ? (
        <SettingsRow title="Could not load the agents" description={agents.error} />
      ) : agents.data === null ? (
        <SettingsRow title="Loading agents…" role="status" />
      ) : agents.data.clients.length === 0 ? (
        <SettingsRow
          title="No outside agents yet"
          description="Connect one with the guide above."
        />
      ) : (
        groupMcpClientsByLabel(agents.data.clients).map((group) => (
          <div key={group.label} className={ITEM_ROW_CLASSNAME}>
            <div className="flex min-h-5 items-baseline gap-2">
              <h3 className="text-sm font-medium text-foreground">{group.label}</h3>
              {group.clients.length > 1 ? (
                <span className="text-xs text-muted-foreground">
                  {group.clients.length} sign-ins
                </span>
              ) : null}
            </div>
            <ul aria-label={`${group.label} sign-ins`} className="divide-y divide-border/60">
              {group.clients.map((client) => (
                <McpClientRow
                  key={client.sessionId}
                  environmentId={environmentId}
                  client={client}
                  canRevoke={canRevoke}
                />
              ))}
            </ul>
          </div>
        ))
      )}
    </SettingsSection>
  );
}

function McpClientRow({
  environmentId,
  client,
  canRevoke,
}: {
  readonly environmentId: EnvironmentId;
  readonly client: AuthMcpClient;
  readonly canRevoke: boolean;
}) {
  const nowMinute = useNowMinute();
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
          {lastUsed} · Expires {formatAccessTimestamp(DateTime.formatIso(client.expiresAt))}
        </p>
      </div>
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={!canRevoke || busy}
        onClick={() => void confirmRevoke()}
      >
        {busy ? "Revoking…" : "Revoke"}
      </Button>
    </li>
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
  return (
    <SettingsRow
      title={guide.name}
      description={guide.note}
      status={
        <>
          Checked against{" "}
          <a
            href={guide.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            the vendor docs
          </a>{" "}
          on {MCP_CLIENT_GUIDES_CHECKED_ON}. Not tested with CoCode yet.
        </>
      }
    >
      <div className="space-y-2 pb-2">
        {mcpUrl === null ? (
          <p className="text-xs text-muted-foreground">
            {guide.name} needs an address on the internet, such as CoCode Connect.
          </p>
        ) : (
          <ClientSetup name={guide.name} setup={guide.setup} mcpUrl={mcpUrl} />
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
        <MorphIcon className="size-3.5" icon={isCopied ? Check : Copy} />
      </Button>
    </div>
  );
}
