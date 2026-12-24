import { RegistryContext } from "@effect/atom-react";
import { setManagedRelaySession } from "@cocode/client-runtime/relay";
import { AuthAccessTokenType, type AuthMcpApprovalDetails } from "@cocode/contracts/auth";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@cocode/contracts/environment";
import { RelayAccessTokenType, RelayEnvironmentConnectScope } from "@cocode/contracts/relay";
import { AuthRetryableFetchError, GoTrueClient, type Session } from "@supabase/supabase-js";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";

const RELAY_ORIGIN = "https://relay-approve.test";
const ENV_ORIGIN = "https://box.relay.example.com";

vi.stubEnv("VITE_COCODE_RELAY_URL", RELAY_ORIGIN);

const { AuthProvider } = await import("../../auth/AuthProvider");
const { appAtomRegistry } = await import("../../rpc/atomRegistry");
const { ApproveAgentSurface } = await import("./ApproveAgentSurface");
const { McpConsent } = await import("./ConnectAgentSurface");

let clientSeq = 0;

const ownerSession: Session = {
  access_token: "supabase-token",
  refresh_token: "refresh-token",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "owner",
    email: "owner@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

const envDescriptor = {
  environmentId: "desk",
  label: "Work computer",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "1.0.0",
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  capabilities: {},
};

const baseDetails: AuthMcpApprovalDetails = {
  clientName: "Outside agent",
  clientId: "client-1",
  redirectHost: "agent.example.com",
  environmentHost: "box.relay.example.com",
  grantDays: 90,
  csrfToken: "csrf-proof",
  oneClickAccess: ["read-only"],
};

function setup({
  signedIn = true,
  relayAccountId = "owner",
  connectOk = true,
  approvalPending = false,
  onApproval,
  onDecision,
}: {
  readonly signedIn?: boolean;
  readonly relayAccountId?: string;
  readonly connectOk?: boolean;
  readonly approvalPending?: boolean;
  readonly onApproval?: ((body: unknown) => Response) | undefined;
  readonly onDecision?: ((body: unknown) => Response) | undefined;
} = {}) {
  const stack = new DisposableStack();
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", `https://supabase-approve-${++clientSeq}.test`);
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", RELAY_ORIGIN);
  stack.defer(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_COCODE_RELAY_URL", RELAY_ORIGIN);
  });

  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((cb) => ({
      data: { subscription: { id: "sub", callback: cb, unsubscribe: () => {} } },
    })),
  );
  stack.use(
    vi
      .spyOn(GoTrueClient.prototype, "getSession")
      .mockResolvedValue(
        signedIn
          ? { data: { session: ownerSession }, error: null }
          : { data: { session: null }, error: null },
      ),
  );
  const signOut = stack.use(
    vi.spyOn(GoTrueClient.prototype, "signOut").mockResolvedValue({ error: null }),
  );

  const approvalCalls: Array<unknown> = [];
  const decisionCalls: Array<unknown> = [];
  let approvalHandler = onApproval ?? (() => Response.json(baseDetails));
  let decisionHandler =
    onDecision ??
    (() =>
      Response.json(
        { _tag: "AuthMcpApprovalError", message: "This account cannot approve this request." },
        { status: 400 },
      ));

  const realFetch = globalThis.fetch;
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.href,
      );
      if (url.origin === RELAY_ORIGIN) {
        if (url.pathname === "/v1/client/dpop-token") {
          return Response.json({
            access_token: "relay-dpop-access",
            issued_token_type: RelayAccessTokenType,
            token_type: "DPoP",
            expires_in: 3600,
            scope: RelayEnvironmentConnectScope,
          });
        }
        if (url.pathname === "/v1/environments/desk/connect") {
          if (!connectOk) {
            return Response.json(
              { _tag: "RelayForbiddenError", message: "Wrong account" },
              { status: 403 },
            );
          }
          return Response.json({
            environmentId: "desk",
            endpoint: {
              httpBaseUrl: ENV_ORIGIN,
              wsBaseUrl: "wss://box.relay.example.com",
              providerKind: "cocode_relay",
            },
            credential: "env-bootstrap-cred",
            expiresAt: "2099-01-01T00:00:00.000Z",
          });
        }
      }
      if (url.origin === ENV_ORIGIN) {
        if (url.pathname === "/.well-known/cocode/environment") {
          return Response.json(envDescriptor);
        }
        if (url.pathname === "/oauth/token" && approvalPending) {
          return Response.json(
            {
              _tag: "EnvironmentConnectApprovalPendingError",
              code: "connect_approval_pending",
              traceId: "trace-1",
            },
            { status: 403 },
          );
        }
        if (url.pathname === "/oauth/token") {
          return Response.json({
            access_token: "env-dpop-access",
            issued_token_type: AuthAccessTokenType,
            token_type: "DPoP",
            expires_in: 3600,
            scope: "environment:read",
          });
        }
        const bodyText =
          input instanceof Request
            ? await input.clone().text()
            : init?.body !== undefined && init.body !== null
              ? await new Response(init.body).text()
              : "";
        const body: unknown = bodyText ? JSON.parse(bodyText) : null;
        if (url.pathname === "/oauth/mcp/approval") {
          approvalCalls.push(body);
          return approvalHandler(body);
        }
        if (url.pathname === "/oauth/mcp/decision") {
          decisionCalls.push(body);
          return decisionHandler(body);
        }
      }
      if (
        url.origin === window.location.origin &&
        url.pathname === "/.well-known/cocode/environment"
      ) {
        return Response.json({}, { status: 404 });
      }
      return realFetch(input, init);
    }),
  );

  const previous = window.location.href;
  stack.use(stubGlobal("self", window.top));
  const query = new URLSearchParams({
    environment: "desk",
    response_type: "code",
    client_id: "client-1",
    redirect_uri: "https://agent.example.com/callback",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    resource: "https://box.relay.example.com/mcp",
  });
  window.history.replaceState(window.history.state, "", `/approve-agent?${query}`);
  stack.defer(() => window.history.replaceState(window.history.state, "", previous));

  setManagedRelaySession(
    appAtomRegistry,
    signedIn
      ? {
          accountId: relayAccountId,
          readClerkToken: async () => "supabase-token",
        }
      : null,
  );
  stack.defer(() => setManagedRelaySession(appAtomRegistry, null));

  return {
    details: baseDetails,
    signOut,
    approvalCalls,
    decisionCalls,
    setApprovalHandler: (next: (body: unknown) => Response) => {
      approvalHandler = next;
    },
    setDecisionHandler: (next: (body: unknown) => Response) => {
      decisionHandler = next;
    },
    ui: (
      <RegistryContext value={appAtomRegistry}>
        <AuthProvider>
          <ApproveAgentSurface />
        </AuthProvider>
      </RegistryContext>
    ),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

it("[control:int-mcp-consent-choice] requires a deliberate access choice and keeps the code fallback after account refusal", async () => {
  using fixture = setup();
  await using screen = await render(fixture.ui);
  await expect
    .element(screen.getByRole("heading", { name: "Connect Outside agent" }))
    .toBeVisible();
  await expect.element(screen.getByText("Work computer", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Choose what it may do", exact: true }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("textbox", { name: "Sign-in code" }))
    .not.toBeInTheDocument();
  await screen.getByRole("radio", { name: "Read only", exact: false }).click();
  const approve = screen.getByRole("button", { name: "Approve Read only", exact: true });
  await expect.element(approve).toBeEnabled();
  await approve.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This account cannot approve this request.");
  const fallback = screen.getByRole("link", { name: "Use a sign-in code instead" });
  const url = new URL(fallback.element().getAttribute("href") ?? "");
  expect(url.origin + url.pathname).toBe("https://box.relay.example.com/connect-agent");
  expect(url.searchParams.has("environment")).toBe(false);
  expect(url.searchParams.get("client_id")).toBe("client-1");
  expect(fixture.decisionCalls.at(-1)).toEqual({
    authorization: expect.objectContaining({ client_id: "client-1" }),
    decision: { _tag: "browser-session", access: "read-only", csrfToken: "csrf-proof" },
  });
});

it("[control:int-mcp-consent-refresh] requires another access choice after refreshed consent and uses its new proof", async () => {
  using fixture = setup();
  let decisionAttempts = 0;
  fixture.setDecisionHandler(() => {
    decisionAttempts += 1;
    return Response.json(
      {
        _tag: "AuthMcpApprovalError",
        message: decisionAttempts === 1 ? "Session expired." : "The environment refused approval.",
      },
      { status: 400 },
    );
  });
  await using screen = await render(fixture.ui);
  await screen.getByRole("radio", { name: "Read only", exact: false }).click();
  fixture.setApprovalHandler(() =>
    Response.json({ ...fixture.details, csrfToken: "renewed-proof" }),
  );
  const approve = screen.getByRole("button", { name: "Approve Read only", exact: true });
  await expect.element(approve).toBeEnabled();
  await approve.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Review the current access and approve again.");
  await expect
    .element(screen.getByRole("button", { name: "Choose what it may do", exact: true }))
    .toBeDisabled();
  expect(fixture.approvalCalls).toHaveLength(2);
  await screen.getByRole("radio", { name: "Read only", exact: false }).click();
  await expect.element(approve).toBeEnabled();
  await approve.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The environment refused approval.");
  expect(fixture.decisionCalls.at(-1)).toEqual({
    authorization: expect.objectContaining({ client_id: "client-1" }),
    decision: { _tag: "browser-session", access: "read-only", csrfToken: "renewed-proof" },
  });
});

it("opens CoCode sign-in for a signed-out owner without submitting approval", async () => {
  using fixture = setup({ signedIn: false });
  await using screen = await render(fixture.ui);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(fixture.approvalCalls).toHaveLength(0);
  expect(fixture.decisionCalls).toHaveLength(0);
});

it("[control:int-mcp-consent-account] waits for the relay session to match the signed-in account", async () => {
  using fixture = setup({ relayAccountId: "previous-owner" });
  await using screen = await render(fixture.ui);
  await expect
    .element(screen.getByRole("heading", { name: "Connecting to CoCode Connect" }))
    .toBeVisible();
  expect(fixture.approvalCalls).toHaveLength(0);
});

it.each(["unavailable", "refused"] as const)(
  "[control:int-mcp-consent-recovery] keeps account recovery after an initial %s approval request",
  async (failure) => {
    using fixture = setup({
      connectOk: failure !== "unavailable",
      onApproval:
        failure === "refused"
          ? () =>
              Response.json(
                {
                  _tag: "AuthMcpApprovalError",
                  message: "This account cannot approve this request.",
                },
                { status: 400 },
              )
          : undefined,
    });
    await using screen = await render(fixture.ui);
    await expect
      .element(screen.getByRole("heading", { name: "This sign-in cannot continue" }))
      .toBeVisible();
    if (failure === "refused") {
      await expect
        .element(screen.getByRole("link", { name: "Use a sign-in code instead" }))
        .toHaveAttribute(
          "href",
          expect.stringContaining("https://box.relay.example.com/connect-agent?"),
        );
    }
    await screen.getByRole("button", { name: "Use another account" }).click();
    expect(fixture.signOut).toHaveBeenCalledWith({ scope: "local" });
  },
);

it("says that the person is still signed in when Use another account fails", async () => {
  using fixture = setup();
  fixture.signOut.mockResolvedValue({ error: new AuthRetryableFetchError("Failed to fetch", 0) });
  await using screen = await render(fixture.ui);

  await screen.getByRole("button", { name: "Use another account" }).click();

  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("You are still signed in. CoCode could not reach the sign-in service.");
  await expect.element(screen.getByRole("button", { name: "Use another account" })).toBeEnabled();
});

it("locks access to the level named by a level-bound MCP approval code", async () => {
  const decided = vi.fn().mockResolvedValue({ kind: "error", message: "Stop redirect" });
  const authorization = {
    response_type: "code",
    client_id: "client-1",
    redirect_uri: "https://agent.example.com/callback",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    resource: "https://box.relay.example.com/mcp",
  };
  const details: AuthMcpApprovalDetails = {
    clientName: "Outside agent",
    clientId: "client-1",
    redirectHost: "agent.example.com",
    environmentHost: "box.relay.example.com",
    grantDays: 90,
  };
  await using screen = await render(
    <McpConsent
      authorization={authorization}
      acceptsCode
      transport={{
        load: async () => ({ kind: "ok", value: details }),
        decide: decided,
      }}
    />,
  );
  await expect.element(screen.getByRole("radiogroup")).toBeVisible();
  await screen.getByRole("textbox", { name: "Sign-in code" }).fill("SUPERVISED-ABCDEFGHJKLM");
  await expect.element(screen.getByRole("radiogroup")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Supervised", { exact: true })).toBeVisible();
  const approve = screen.getByRole("button", { name: "Approve Supervised", exact: true });
  await expect.element(approve).toBeEnabled();
  await approve.click();
  expect(decided).toHaveBeenCalledWith(authorization, {
    _tag: "pairing-code",
    access: "approval-required",
    code: "SUPERVISED-ABCDEFGHJKLM",
  });
});

it("shows the device code and the host command while this browser waits for device approval", async () => {
  using fixture = setup({ approvalPending: true });
  await using screen = await render(fixture.ui);
  await expect.element(screen.getByRole("heading", { name: "Waiting for approval" })).toBeVisible();
  const command = screen.getByText(/^cocode auth connect-device approve \S+$/);
  await expect.element(command).toBeVisible();
  const code = command.element().textContent.split(" ").at(-1);
  await expect
    .element(screen.getByText(`Approve this device on Work computer. It shows code ${code}.`))
    .toBeVisible();
  expect(fixture.approvalCalls).toHaveLength(0);
});
