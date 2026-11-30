import {
  type AuthMcpApprovalDecision,
  type AuthMcpApprovalDetails,
  AuthMcpApprovalError,
  AuthMcpClientAccess,
  AuthMcpAuthorizationRequest,
  isRuntimeModeAbove,
  managedRuntimeModeCeilingMessage,
  parseMcpApprovalCode,
} from "@cocode/contracts";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { isLoopbackHost } from "@cocode/shared/preview";
import { EyeIcon, type LucideIcon } from "lucide-react";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type ReactNode, useEffect, useState } from "react";

import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";
import { cn } from "~/lib/utils";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

export const accessConfig: Record<
  AuthMcpClientAccess,
  { readonly label: string; readonly description: string; readonly icon: LucideIcon }
> = {
  "read-only": {
    label: "Read only",
    description: "Read projects and threads. Cannot start, message or change anything.",
    icon: EyeIcon,
  },
  ...runtimeModeConfig,
};

function redirectsToThisComputer(redirectHost: string): boolean {
  return isLoopbackHost(new URL(`http://${redirectHost}`).hostname);
}

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "ready"; readonly details: AuthMcpApprovalDetails };

const UNREACHABLE = "Could not reach this environment. Try again.";
const isApprovalError = Schema.is(AuthMcpApprovalError);
const isMcpClientAccess = Schema.is(AuthMcpClientAccess);

export type McpApprovalAnswer =
  | { readonly kind: "ok"; readonly value: AuthMcpApprovalDetails }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "error"; readonly message: string };

export interface McpApprovalTransport {
  readonly load: (authorization: AuthMcpAuthorizationRequest) => Promise<McpApprovalAnswer>;
  readonly decide: (
    authorization: AuthMcpAuthorizationRequest,
    decision: AuthMcpApprovalDecision,
  ) => Promise<McpApprovalAnswer>;
}

function runApproval(
  call: (
    client: Context.Service.Shape<typeof PrimaryEnvironmentHttpClient>,
  ) => Effect.Effect<AuthMcpApprovalDetails | { readonly redirectTo: string }, unknown>,
): Promise<McpApprovalAnswer> {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap(call),
      Effect.map((value): McpApprovalAnswer =>
        "redirectTo" in value ? { kind: "redirect", url: value.redirectTo } : { kind: "ok", value },
      ),
      Effect.catch((error) =>
        Effect.succeed<McpApprovalAnswer>({
          kind: "error",
          message: isApprovalError(error) ? error.message : UNREACHABLE,
        }),
      ),
    ),
  ).catch((): McpApprovalAnswer => ({ kind: "error", message: UNREACHABLE }));
}

const primaryTransport: McpApprovalTransport = {
  load: (authorization) =>
    runApproval((client) => client.mcpOAuth.approval({ headers: {}, payload: authorization })),
  decide: (authorization, decision) =>
    runApproval((client) =>
      client.mcpOAuth.decision({ headers: {}, payload: { authorization, decision } }),
    ),
};

const decodeAuthorizationRequest = Schema.decodeSync(AuthMcpAuthorizationRequest);

function readAuthorizationRequest(): AuthMcpAuthorizationRequest {
  return decodeAuthorizationRequest(Object.fromEntries(new URL(window.location.href).searchParams));
}

/** Sessions can grant only scopes they hold. */
function oneClickApproves(details: AuthMcpApprovalDetails, access: AuthMcpClientAccess) {
  return details.csrfToken !== undefined && (details.oneClickAccess ?? []).includes(access);
}

export function ConnectAgentSurface() {
  const [authorization] = useState(readAuthorizationRequest);
  return <McpConsent authorization={authorization} transport={primaryTransport} acceptsCode />;
}

export function McpConsent({
  authorization,
  transport,
  acceptsCode = false,
  requireLevelChoice = false,
  environmentLabel,
  footer,
}: {
  readonly authorization: AuthMcpAuthorizationRequest;
  readonly transport: McpApprovalTransport;
  readonly acceptsCode?: boolean;
  readonly requireLevelChoice?: boolean;
  readonly environmentLabel?: string;
  readonly footer?: ReactNode;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [access, setAccess] = useState<AuthMcpClientAccess | null>(
    requireLevelChoice ? null : "read-only",
  );
  const [pairingCode, setPairingCode] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- fetches the MCP OAuth approval and redirects the window or stores details, ignoring stale answers
  useEffect(() => {
    let cancelled = false;
    void transport.load(authorization).then((answer) => {
      if (cancelled) return;
      if (answer.kind === "redirect") {
        window.location.replace(answer.url);
        return;
      }
      setLoaded(
        answer.kind === "error"
          ? { status: "invalid", message: answer.message }
          : { status: "ready", details: answer.value },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [authorization, transport]);

  const decide = async (choice: "approve" | "deny") => {
    const trimmedCode = pairingCode.trim();
    const codeAccess = acceptsCode ? parseMcpApprovalCode(trimmedCode)?.access : undefined;
    const effectiveAccess = codeAccess ?? access;
    if (loaded.status !== "ready" || (choice === "approve" && effectiveAccess === null)) return;
    setPending(choice);
    setErrorMessage("");
    const { csrfToken } = loaded.details;
    let decision: AuthMcpApprovalDecision;
    if (choice === "deny") {
      decision = { _tag: "deny" };
    } else if (effectiveAccess !== null && acceptsCode && trimmedCode.length > 0) {
      decision = { _tag: "pairing-code", access: effectiveAccess, code: trimmedCode };
    } else if (
      effectiveAccess !== null &&
      csrfToken !== undefined &&
      oneClickApproves(loaded.details, effectiveAccess)
    ) {
      decision = { _tag: "browser-session", access: effectiveAccess, csrfToken };
    } else {
      setPending(null);
      setErrorMessage("Your session cannot approve this access. Use a sign-in code instead.");
      return;
    }
    const answer = await transport.decide(authorization, decision);
    if (answer.kind === "redirect") {
      window.location.replace(answer.url);
      return;
    }
    setPending(null);
    if (answer.kind === "ok") {
      setLoaded({ status: "ready", details: answer.value });
      setAccess(null);
      setPairingCode("");
      setErrorMessage("Review the current access and approve again.");
      return;
    }
    setErrorMessage(answer.message);
  };

  if (loaded.status === "loading") {
    return (
      <StandalonePage>
        <ConnectAgentHeading
          title="Checking the sign-in request"
          description="One moment while this environment verifies the agent's request."
        />
        <Spinner className="mt-6" size="lg" tone="muted" />
      </StandalonePage>
    );
  }

  if (loaded.status === "invalid") {
    return (
      <StandalonePage>
        <ConnectAgentHeading title="This sign-in cannot continue" description={loaded.message} />
        <p className="mt-4 text-sm text-muted-foreground">
          Close this page and start the sign-in again from your agent.
        </p>
        {footer}
      </StandalonePage>
    );
  }

  const { details } = loaded;
  const trimmedCode = pairingCode.trim();
  const codeAccess = acceptsCode ? parseMcpApprovalCode(trimmedCode)?.access : undefined;
  const oneClick = access !== null && oneClickApproves(details, access);
  const canApprove =
    pending === null &&
    (codeAccess !== undefined ||
      (access !== null && (oneClick || (acceptsCode && trimmedCode.length > 0))));

  return (
    <StandalonePage>
      <ConnectAgentHeading
        title={`Connect ${details.clientName}`}
        description={
          <>
            This agent wants to use the threads in every project on{" "}
            <span className="font-medium text-foreground">
              {environmentLabel ?? details.environmentHost}
            </span>
            .
          </>
        }
      />
      <p className="mt-2 text-xs text-muted-foreground">
        {redirectsToThisComputer(details.redirectHost) ? (
          <>
            The name is chosen by the agent. Approval returns to {details.redirectHost} on the
            computer that opened this page. Only approve a sign-in you just started.
          </>
        ) : (
          <>
            The name is chosen by the agent. Approval gives access to whoever runs{" "}
            <span className="font-medium text-foreground">{details.redirectHost}</span>. Only
            approve a sign-in you just started there.
          </>
        )}
      </p>
      <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Lasts</dt>
        <dd>{details.grantDays} days, unless you revoke it sooner in Settings → Outside agents</dd>
        <dt className="text-muted-foreground">Client ID</dt>
        <dd className="font-mono break-all text-muted-foreground">{details.clientId}</dd>
      </dl>

      <form
        className="mt-6 space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (canApprove) void decide("approve");
        }}
      >
        {acceptsCode ? (
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="connect-agent-pairing-code">
              Pairing code
            </label>
            <Input
              id="connect-agent-pairing-code"
              autoCapitalize="none"
              autoComplete="one-time-code"
              autoCorrect="off"
              disabled={pending !== null}
              nativeInput
              onChange={(event) => setPairingCode(event.currentTarget.value)}
              placeholder="Paste a one-time pairing code"
              spellCheck={false}
              value={pairingCode}
            />
            <p className="text-xs text-muted-foreground">
              Get one from Settings → Outside agents, Settings → Sharing & access, or{" "}
              <code>cocode auth pairing create</code> on this machine.
            </p>
          </div>
        ) : null}

        {codeAccess ? (
          <p className="text-sm">
            <span className="text-muted-foreground">Access</span>{" "}
            <span className="font-medium">{accessConfig[codeAccess].label}</span>
          </p>
        ) : (
          <div className="space-y-2">
            <span id="connect-agent-access-label" className="text-sm font-medium">
              What it may do
            </span>
            <RadioGroup
              aria-labelledby="connect-agent-access-label"
              value={access ?? ""}
              onValueChange={(value) => {
                if (isMcpClientAccess(value)) setAccess(value);
              }}
            >
              {AuthMcpClientAccess.literals.map((option) => (
                <AccessOption
                  key={option}
                  access={option}
                  selected={option === access}
                  disabledReason={ceilingReason(details, option)}
                />
              ))}
            </RadioGroup>
            <p className="text-xs text-muted-foreground">
              Beyond read only, it can start, message and stop threads, and none of them can run
              with more than the mode you pick.
            </p>
          </div>
        )}

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button disabled={!canApprove} type="submit">
            {pending === "approve" ? "Approving…" : "Approve"}
          </Button>
          <Button
            disabled={pending !== null}
            onClick={() => void decide("deny")}
            type="button"
            variant="outline"
          >
            {pending === "deny" ? "Denying…" : "Deny"}
          </Button>
        </div>
      </form>
      {footer}
    </StandalonePage>
  );
}

function ConnectAgentHeading({
  title,
  description,
}: {
  readonly title: string;
  readonly description: ReactNode;
}) {
  return <StandalonePageHeader context="Agent sign-in" title={title} description={description} />;
}

function ceilingReason(details: AuthMcpApprovalDetails, access: AuthMcpClientAccess) {
  const ceiling = details.runtimeModeCeiling;
  return ceiling === undefined ||
    access === "read-only" ||
    !isRuntimeModeAbove(access, ceiling.maxRuntimeMode)
    ? undefined
    : managedRuntimeModeCeilingMessage(ceiling.organization, ceiling.maxRuntimeMode);
}

function AccessOption({
  access,
  selected,
  disabledReason,
}: {
  readonly access: AuthMcpClientAccess;
  readonly selected: boolean;
  readonly disabledReason: string | undefined;
}) {
  const { label, description, icon: Icon } = accessConfig[access];
  return (
    <RadioPrimitive.Root
      value={access}
      disabled={disabledReason !== undefined}
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow]",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        disabledReason !== undefined && "cursor-not-allowed opacity-50",
        selected
          ? "border-primary bg-background ring-2 ring-inset ring-primary/25 dark:border-transparent dark:bg-primary/10 dark:ring-1 dark:ring-primary/30"
          : "border-border bg-background hover:bg-muted/50 dark:border-transparent dark:bg-white/[0.035] dark:hover:bg-accent",
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          selected ? "text-primary" : "text-muted-foreground",
        )}
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="block text-xs text-muted-foreground">{disabledReason ?? description}</span>
      </span>
    </RadioPrimitive.Root>
  );
}
