import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import {
  type ConnectMcpApprovalCall,
  ConnectMcpApprovalUnavailableError,
} from "@cocode/client-runtime/state/connectMcpApproval";
import { AuthMcpAuthorizationRequest, EnvironmentId } from "@cocode/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type ReactNode, useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { runConnectMcpApproval } from "../../state/connectMcpApproval";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import {
  type McpApprovalAnswer,
  type McpApprovalTransport,
  McpConsent,
} from "./ConnectAgentSurface";

const isUnavailable = Schema.is(ConnectMcpApprovalUnavailableError);
const decodeRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    ...AuthMcpAuthorizationRequest.fields,
    environment: EnvironmentId,
  }),
);

function readRequest() {
  const request = decodeRequest(Object.fromEntries(new URL(window.location.href).searchParams));
  if (Option.isNone(request)) return null;
  const { environment, ...authorization } = request.value;
  return { environmentId: environment, authorization };
}

function connectTransport(
  environmentId: EnvironmentId,
  onEnvironment: (environment: { readonly url: string; readonly label: string }) => void,
): McpApprovalTransport {
  const send = async (call: ConnectMcpApprovalCall): Promise<McpApprovalAnswer> => {
    const result = await runConnectMcpApproval(environmentId, call);
    if (Result.isFailure(result)) {
      return {
        kind: "error",
        message: isUnavailable(result.failure)
          ? result.failure.message
          : "Could not reach this environment. Try again.",
      };
    }
    onEnvironment({ url: result.success.environmentUrl, label: result.success.environmentLabel });
    const { answer } = result.success;
    switch (answer.kind) {
      case "details":
        return { kind: "ok", value: answer.details };
      case "redirect":
        return { kind: "redirect", url: answer.url };
      case "refused":
        return { kind: "error", message: answer.message };
      default:
        return answer satisfies never;
    }
  };
  return {
    load: (authorization) => send({ kind: "approval", payload: authorization }),
    decide: (authorization, decision) =>
      send({ kind: "decision", payload: { authorization, decision } }),
  };
}

export function ApproveAgentSurface() {
  const [request] = useState(readRequest);
  const [framed] = useState(() => window.top !== window.self);
  const [environment, setEnvironment] = useState<{
    readonly url: string;
    readonly label: string;
  } | null>(null);
  const [transport] = useState(() =>
    request === null ? null : connectTransport(request.environmentId, setEnvironment),
  );
  const { isLoaded, isSignedIn, userId, signOut } = useAuth();
  const session = useAtomValue(managedRelaySessionAtom);

  if (request === null || transport === null) {
    return (
      <Message
        title="This sign-in link is incomplete"
        description="Close this page and start the sign-in again from your agent."
      />
    );
  }
  if (framed) {
    return (
      <Message
        title="Open this page in its own window"
        description="Agent sign-ins cannot be approved inside another site."
      />
    );
  }
  if (!isLoaded || (isSignedIn && (session === null || session.accountId !== userId))) {
    return (
      <Message
        title="Connecting to CoCode Connect"
        description="One moment while your account loads."
      >
        <Spinner size="lg" tone="muted" />
      </Message>
    );
  }
  if (!isSignedIn) {
    return (
      <Message
        title="Sign in to approve"
        description="Sign in to CoCode Connect with the account this environment is linked to."
      >
        <Button onClick={requestSignInDialog}>Sign in</Button>
      </Message>
    );
  }
  const search = new URLSearchParams(window.location.search);
  search.delete("environment");
  return (
    <McpConsent
      key={`${request.environmentId}:${userId}`}
      authorization={request.authorization}
      transport={transport}
      requireLevelChoice
      {...(environment === null ? {} : { environmentLabel: environment.label })}
      footer={
        <div className="mt-6 flex flex-wrap gap-2">
          {environment === null ? null : (
            <Button
              size="sm"
              variant="link"
              render={<a href={`${new URL("/connect-agent", environment.url)}?${search}`} />}
            >
              Use a sign-in code instead
            </Button>
          )}
          <Button size="sm" variant="link" onClick={() => void signOut({ scope: "local" })}>
            Use another account
          </Button>
        </div>
      }
    />
  );
}

function Message({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <StandalonePage>
      <StandalonePageHeader context="Agent sign-in" title={title} description={description} />
      <div className="mt-6">{children}</div>
    </StandalonePage>
  );
}
