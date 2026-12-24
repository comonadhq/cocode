import { ConnectionTransientError } from "@cocode/client-runtime/connection";
import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import type { SignOutResult } from "@cocode/client-runtime/google-sign-in";
import { managedRelaySessionAtom, signOutFailedText } from "@cocode/client-runtime/relay";
import {
  type ConnectMcpApprovalCall,
  ConnectMcpApprovalUnavailableError,
} from "@cocode/client-runtime/state/connectMcpApproval";
import { type AuthMcpApprovalDetails, AuthMcpAuthorizationRequest } from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { getMessages, msg, T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { runConnectMcpApproval } from "../../state/connectMcpApproval";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import {
  type McpApprovalAnswer,
  type McpApprovalTransport,
  McpConsent,
} from "./ConnectAgentSurface";

const isUnavailable = Schema.is(ConnectMcpApprovalUnavailableError);
const isConnectionTransientError = Schema.is(ConnectionTransientError);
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

/** Sends each call with the owner's CoCode Connect session and remembers where the environment is. */
function connectTransport(
  environmentId: EnvironmentId,
  onEnvironment: (environment: { readonly url: string; readonly label: string }) => void,
): McpApprovalTransport {
  const send = async (
    call: ConnectMcpApprovalCall,
  ): Promise<McpApprovalAnswer<AuthMcpApprovalDetails>> => {
    const result = await runConnectMcpApproval(environmentId, call);
    if (Result.isFailure(result)) {
      const { failure } = result;
      const m = await getMessages();
      if (isConnectionTransientError(failure) && failure.verificationCode !== undefined) {
        return {
          kind: "error",
          message: errorDisplayMessage(failure, m) ?? failure.message,
          deviceCode: failure.verificationCode,
        };
      }
      return {
        kind: "error",
        message: isUnavailable(failure)
          ? failure.message
          : m(msg("Could not reach this environment. Try again.")),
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

/**
 * The consent screen for an agent sign-in on a CoCode Connect environment: the owner signs in to
 * CoCode Connect here and approves with that session, so no sign-in code is needed.
 */
export function ApproveAgentSurface() {
  const gt = useGT();
  const [request] = useState(readRequest);
  // Another site could frame this page and steer a click onto Approve.
  const [framed] = useState(() => window.top !== window.self);
  const [environment, setEnvironment] = useState<{
    readonly url: string;
    readonly label: string;
  } | null>(null);
  const [transport] = useState(() =>
    request === null ? null : connectTransport(request.environmentId, setEnvironment),
  );
  const { isLoaded, isSignedIn, userId } = useAuth();
  const session = useAtomValue(managedRelaySessionAtom);

  if (request === null || transport === null) {
    return (
      <Message
        title={gt`This sign-in link is incomplete`}
        description={gt`Close this page and start the sign-in again from your agent.`}
      />
    );
  }
  if (framed) {
    return (
      <Message
        title={gt`Open this page in its own window`}
        description={gt`For your safety, agent sign-ins cannot be approved inside another site.`}
      />
    );
  }
  if (!isLoaded || (isSignedIn && (session === null || session.accountId !== userId))) {
    return (
      <Message
        title={gt`Connecting to CoCode Connect`}
        description={gt`One moment while your account loads.`}
      >
        <Spinner size="lg" tone="muted" />
      </Message>
    );
  }
  if (!isSignedIn) {
    return (
      <Message
        title={gt`Sign in to approve`}
        description={gt`Sign in to CoCode Connect with the account this environment is linked to.`}
      >
        <Button onClick={requestSignInDialog}>
          <T>Sign in</T>
        </Button>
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
      environmentLabel={environment?.label}
      footer={
        <ApprovalFooter
          codeUrl={
            environment === null
              ? null
              : `${new URL("/connect-agent", environment.url).toString()}?${search}`
          }
        />
      }
    />
  );
}

function ApprovalFooter({ codeUrl }: { readonly codeUrl: string | null }) {
  const m = useMessages();
  const { signOut } = useAuth();
  const [accountSwitch, setAccountSwitch] = useState<
    { readonly kind: "idle" | "running" } | SignOutResult
  >({ kind: "idle" });
  const switchAccount = async () => {
    setAccountSwitch({ kind: "running" });
    setAccountSwitch(await signOut("this-device"));
  };
  return (
    <div className="mt-6 space-y-3">
      {accountSwitch.kind === "failed" ? (
        <Alert variant="error">
          <AlertDescription>{signOutFailedText("this-device", accountSwitch, m)}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {codeUrl === null ? null : (
          <Button size="sm" variant="link" render={<a href={codeUrl} />}>
            <T>Use a sign-in code instead</T>
          </Button>
        )}
        <Button
          size="sm"
          variant="link"
          type="button"
          disabled={accountSwitch.kind === "running"}
          onClick={() => void switchAccount()}
        >
          <T>Use another account</T>
        </Button>
      </div>
    </div>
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
  const gt = useGT();
  return (
    <StandalonePage>
      <StandalonePageHeader context={gt`Agent sign-in`} title={title} description={description} />
      {children ? <div className="mt-6">{children}</div> : null}
    </StandalonePage>
  );
}
