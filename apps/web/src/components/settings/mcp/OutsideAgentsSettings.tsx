import {
  connectionRouteId,
  connectionRouteLabel,
  connectionRoutes,
  environmentMcpUrl,
} from "@cocode/client-runtime/connection";
import type { EnvironmentId } from "@cocode/contracts";
import * as Option from "effect/Option";
import { Check, Copy } from "lucide";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import {
  type EnvironmentPresentation,
  useRelayEnvironmentDiscovery,
} from "../../../state/environments";
import { usePreparedConnection } from "../../../state/session";
import { MorphIcon } from "../../MorphIcon";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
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

export function OutsideAgentsSettings() {
  const { scope, environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment ? (
        <ConnectAgentGuide key={environment.environmentId} environment={environment} />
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
              from <code>cocode auth pairing create</code> on the host, or from Sharing &amp; access
              in CoCode on the host.
            </>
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
