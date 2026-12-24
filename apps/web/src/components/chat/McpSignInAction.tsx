import { AuthSettingsWriteScope } from "@cocode/contracts/auth";
import type { EnvironmentId, ProviderThreadId, ThreadId } from "@cocode/contracts/baseSchemas";
import { isManagedSettingPath } from "@cocode/contracts/managedPolicy";
import type { McpStartupFailure } from "@cocode/contracts/server";
import { useAtomValue } from "@effect/atom-react";
import { writeAgentMcpServerOff } from "@cocode/client-runtime/state/server";
import { isAgentMcpServerOff, isCoCodeMcpServer } from "@cocode/shared/agentTools";
import { getMessages, T, useGT } from "gt-react";
import { type KeyboardEvent } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ManagedControl } from "../ManagedPolicy";
import { InlineButton } from "../ui/button";
import { useMcpSignInDialog } from "./McpSignInDialog";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

/**
 * Signs an MCP server in from the notice that says it needs one. "Turn off" keeps the agent's
 * own server out of CoCode's sessions on this environment without editing its config; a server CoCode
 * gives agents offers "Don't ask again", which stops the notice until it is signed in.
 */
export function McpSignInAction({
  environmentId,
  threadId,
  providerThreadId,
  server,
  noticeAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
  /** When the environment raised the notice, in epoch milliseconds. */
  readonly noticeAt: number;
}) {
  const gt = useGT();
  const allowed = useAtomValue(threadEnvironment.mcpSignInStart.permissionAtom(environmentId));
  const signedIn = useAtomValue(
    threadEnvironment.mcpSignedInAtom(environmentId, { threadId, server, noticeAt }),
  );
  const canDismiss = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const dismissedServers = settings?.dismissedMcpSignIns;
  // A server CoCode gives agents is switched in Settings → Tools; the agent's own one is turned off.
  // Codex config overrides split keys on every dot, so a dotted name cannot be turned off there.
  const perServerUpdates = config?.environment.capabilities.agentMcpServerUpdates === true;
  const canSwitchAgentServer =
    perServerUpdates || config?.environment.capabilities.agentMcpServerSwitch === true;
  const ownServer =
    settings != null &&
    canSwitchAgentServer &&
    !isCoCodeMcpServer(settings, server) &&
    !server.includes(".");
  const policy = config?.managedPolicy;
  const lockedReason =
    policy && isManagedSettingPath(policy, "disabledAgentMcpServers")
      ? gt`Managed by ${{ organization: policy.organization }}.`
      : undefined;
  const turnedOff = settings != null && isAgentMcpServerOff(settings, server);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  if (!allowed) return null;

  return (
    <>
      {signedIn ? (
        <span className="shrink-0 text-sm text-success-foreground">
          <T>Signed in</T>
        </span>
      ) : turnedOff ? (
        <span className="shrink-0 text-sm text-muted-foreground">
          <T context="an MCP server agents no longer load">Turned off</T>
        </span>
      ) : (
        <>
          <McpSessionSignIn
            environmentId={environmentId}
            target={{ threadId, providerThreadId }}
            server={server}
          />
          {canDismiss && settings != null && ownServer ? (
            <ManagedControl reason={lockedReason}>
              <InlineButton
                aria-label={gt`Turn off ${{ server }} for agents in CoCode`}
                disabled={lockedReason !== undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  if (perServerUpdates) {
                    void updateSettings({
                      environmentId,
                      input: { patch: { setAgentMcpServerOff: { name: server, off: true } } },
                    });
                    return;
                  }
                  void writeAgentMcpServerOff(
                    environmentId,
                    settings.disabledAgentMcpServers,
                    { server, off: true },
                    (disabledAgentMcpServers) =>
                      updateSettings({
                        environmentId,
                        input: { patch: { disabledAgentMcpServers } },
                      }),
                  );
                }}
                onKeyDown={stopRowToggle}
              >
                <T context="stops agents loading an MCP server">Turn off</T>
              </InlineButton>
            </ManagedControl>
          ) : canDismiss && dismissedServers !== undefined && !dismissedServers.includes(server) ? (
            <InlineButton
              aria-label={gt`Don't ask to sign in to ${{ server }} again`}
              onClick={(event) => {
                event.stopPropagation();
                void updateSettings({
                  environmentId,
                  input: { patch: { dismissedMcpSignIns: [...dismissedServers, server] } },
                });
              }}
              onKeyDown={stopRowToggle}
            >
              <T>Don't ask again</T>
            </InlineButton>
          ) : null}
        </>
      )}
    </>
  );
}

export function McpSessionSignIn({
  environmentId,
  target,
  server,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: McpStartupFailure["signIn"];
  readonly server: string;
}) {
  const gt = useGT();
  const start = useAtomCommand(threadEnvironment.mcpSignInStart, { reportFailure: false });
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, { reportFailure: false });
  const input = target && { ...target, server };
  const { begin, dialog } = useMcpSignInDialog(
    input
      ? {
          server,
          start: async () => {
            const result = await start({ environmentId, input });
            return result._tag === "Failure"
              ? {
                  ok: false,
                  message: formatEnvironmentQueryError(result.cause, await getMessages()),
                }
              : { ok: true, value: result.value.authorizationUrl };
          },
          complete: async (callbackUrl) => {
            const result = await complete({ environmentId, input: { ...input, callbackUrl } });
            return result._tag === "Failure"
              ? {
                  ok: false,
                  message: formatEnvironmentQueryError(result.cause, await getMessages()),
                }
              : { ok: true, value: result.value };
          },
        }
      : null,
  );
  return (
    <>
      {target ? (
        <InlineButton
          aria-label={gt`Sign in to ${{ server }}`}
          onClick={(event) => {
            event.stopPropagation();
            void begin();
          }}
          onKeyDown={stopRowToggle}
        >
          <T>Sign in</T>
        </InlineButton>
      ) : null}
      {dialog}
    </>
  );
}
