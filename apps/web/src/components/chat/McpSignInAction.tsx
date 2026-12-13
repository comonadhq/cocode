import { agentMcpServerSwitch, mcpSignInNoticeChange } from "@cocode/client-runtime/state/server";
import type { EnvironmentId, ProviderThreadId, ThreadId } from "@cocode/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { type KeyboardEvent } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ManagedControl } from "../ManagedPolicy";
import { InlineButton } from "../ui/button";
import { useMcpSignInDialog } from "./McpSignInDialog";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

/**
 * Signs an MCP server in from the notice that says it needs one. The agent keeps the
 * credential, or CoCode does when the Labs MCP gateway serves the server.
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
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const change = agentMcpServerSwitch(config, server);
  const notice = mcpSignInNoticeChange(config, server);
  const action = change ?? notice;
  const canSwitch = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId, action?.input),
  );
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const start = useAtomCommand(threadEnvironment.mcpSignInStart, { reportFailure: false });
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, { reportFailure: false });
  const input = { threadId, providerThreadId, server };
  const { begin, dialog } = useMcpSignInDialog({
    server,
    start: async () => {
      const result = await start({ environmentId, input });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({ environmentId, input: { ...input, callbackUrl } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: result.value };
    },
  });
  if (!allowed) return null;

  return (
    <>
      {signedIn ? (
        <span className="shrink-0 text-sm text-success-foreground">
          <T>Signed in</T>
        </span>
      ) : change?.disabled ? (
        <span className="shrink-0 text-sm text-muted-foreground">
          <T>Turned off</T>
        </span>
      ) : (
        <>
          <InlineButton
            aria-label={gt("Sign in to {server}", { server })}
            onClick={(event) => {
              event.stopPropagation();
              void begin();
            }}
            onKeyDown={stopRowToggle}
          >
            <T>Sign in</T>
          </InlineButton>
          {action !== null && canSwitch ? (
            <ManagedControl reason={action.lockedReason}>
              <InlineButton
                aria-label={
                  notice
                    ? notice.dismissed
                      ? gt("Ask to sign in to {server} again", { server })
                      : gt("Don't ask to sign in to {server} again", { server })
                    : gt("Turn off {server} for agents in CoCode", { server })
                }
                disabled={action.lockedReason !== undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  void update({ environmentId, input: action.input });
                }}
                onKeyDown={stopRowToggle}
              >
                {notice ? (
                  notice.dismissed ? (
                    <T>Ask again</T>
                  ) : (
                    <T>Don't ask again</T>
                  )
                ) : (
                  <T>Turn off</T>
                )}
              </InlineButton>
            </ManagedControl>
          ) : null}
        </>
      )}
      {dialog}
    </>
  );
}
