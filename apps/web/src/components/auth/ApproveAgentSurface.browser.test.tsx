import { RegistryContext } from "@effect/atom-react";
import { setManagedRelaySession } from "@cocode/client-runtime/relay";
import { ConnectMcpApprovalUnavailableError } from "@cocode/client-runtime/state/connectMcpApproval";
import type { AuthMcpApprovalDetails } from "@cocode/contracts";
import { AtomRegistry } from "effect/reactivity";
import * as Result from "effect/Result";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";

const fake = vi.hoisted(() => ({
  signedIn: true,
  accountId: "owner",
  signIn: vi.fn(),
  signOut: vi.fn(),
  run: vi.fn(),
}));

vi.mock("../../auth/AuthProvider", () => ({
  requestSignInDialog: fake.signIn,
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: fake.signedIn,
    userId: fake.accountId,
    signOut: fake.signOut,
  }),
}));
vi.mock("../../state/connectMcpApproval", () => ({ runConnectMcpApproval: fake.run }));

import { ApproveAgentSurface } from "./ApproveAgentSurface";
import { McpConsent } from "./ConnectAgentSurface";

function setup({ signedIn = true, relayAccountId = "owner" } = {}) {
  fake.signedIn = signedIn;
  fake.accountId = "owner";
  fake.signIn.mockReset();
  fake.signOut.mockReset().mockResolvedValue(undefined);
  const details = {
    clientName: "Outside agent",
    clientId: "client-1",
    redirectHost: "agent.example.com",
    environmentHost: "box.relay.example.com",
    grantDays: 90,
    csrfToken: "csrf-proof",
    oneClickAccess: ["read-only"],
  } satisfies AuthMcpApprovalDetails;
  fake.run.mockReset().mockResolvedValue(
    Result.succeed({
      answer: { kind: "details", details },
      environmentUrl: "https://box.relay.example.com",
      environmentLabel: "Work computer",
    }),
  );
  const previous = window.location.href;
  const frame = stubGlobal("self", window.top);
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
  const registry = AtomRegistry.make();
  setManagedRelaySession(
    registry,
    signedIn
      ? {
          accountId: relayAccountId,
          readClerkToken: async () => "supabase-token",
        }
      : null,
  );
  return {
    details,
    ui: (
      <RegistryContext value={registry}>
        <ApproveAgentSurface />
      </RegistryContext>
    ),
    [Symbol.dispose]() {
      registry.dispose();
      frame[Symbol.dispose]();
      window.history.replaceState(window.history.state, "", previous);
    },
  };
}

it("[control:int-mcp-consent-choice] requires a deliberate access choice and keeps the code fallback after account refusal", async () => {
  using fixture = setup();
  await using screen = await render(fixture.ui);
  await expect
    .element(screen.getByRole("heading", { name: "Connect Outside agent" }))
    .toBeVisible();
  await expect.element(screen.getByText("Work computer", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("textbox", { name: "Pairing code" }))
    .not.toBeInTheDocument();
  await screen.getByRole("radio", { name: "Read only", exact: false }).click();
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  fake.run.mockResolvedValue(
    Result.succeed({
      answer: { kind: "refused", message: "This account cannot approve this request." },
      environmentUrl: "https://box.relay.example.com",
      environmentLabel: "Work computer",
    }),
  );
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This account cannot approve this request.");
  const fallback = screen.getByRole("link", { name: "Use a sign-in code instead" });
  const url = new URL(fallback.element().getAttribute("href") ?? "");
  expect(url.origin + url.pathname).toBe("https://box.relay.example.com/connect-agent");
  expect(url.searchParams.has("environment")).toBe(false);
  expect(url.searchParams.get("client_id")).toBe("client-1");
  expect(fake.run).toHaveBeenLastCalledWith("desk", {
    kind: "decision",
    payload: {
      authorization: expect.objectContaining({ client_id: "client-1" }),
      decision: { _tag: "browser-session", access: "read-only", csrfToken: "csrf-proof" },
    },
  });
});

it("[control:int-mcp-consent-refresh] requires another access choice after refreshed consent and uses its new proof", async () => {
  using fixture = setup();
  await using screen = await render(fixture.ui);
  await screen.getByRole("radio", { name: "Read only", exact: false }).click();
  fake.run.mockResolvedValueOnce(
    Result.succeed({
      answer: {
        kind: "details",
        details: { ...fixture.details, csrfToken: "renewed-proof" },
      },
      environmentUrl: "https://box.relay.example.com",
      environmentLabel: "Work computer",
    }),
  );
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Review the current access and approve again.");
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  expect(fake.run).toHaveBeenCalledTimes(2);
  await screen.getByRole("radio", { name: "Read only", exact: false }).click();
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  fake.run.mockResolvedValueOnce(
    Result.succeed({
      answer: { kind: "refused", message: "The environment refused approval." },
      environmentUrl: "https://box.relay.example.com",
      environmentLabel: "Work computer",
    }),
  );
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The environment refused approval.");
  expect(fake.run).toHaveBeenLastCalledWith("desk", {
    kind: "decision",
    payload: {
      authorization: expect.objectContaining({ client_id: "client-1" }),
      decision: { _tag: "browser-session", access: "read-only", csrfToken: "renewed-proof" },
    },
  });
});

it("opens CoCode sign-in for a signed-out owner without submitting approval", async () => {
  using fixture = setup({ signedIn: false });
  await using screen = await render(fixture.ui);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(fake.signIn).toHaveBeenCalledTimes(1);
  expect(fake.run).not.toHaveBeenCalled();
});

it("[control:int-mcp-consent-account] waits for the relay session to match the signed-in account", async () => {
  using fixture = setup({ relayAccountId: "previous-owner" });
  await using screen = await render(fixture.ui);
  await expect
    .element(screen.getByRole("heading", { name: "Connecting to CoCode Connect" }))
    .toBeVisible();
  expect(fake.run).not.toHaveBeenCalled();
});

it.each(["unavailable", "refused"] as const)(
  "[control:int-mcp-consent-recovery] keeps account recovery after an initial %s approval request",
  async (failure) => {
    using fixture = setup();
    fake.run.mockResolvedValue(
      failure === "unavailable"
        ? Result.fail(new ConnectMcpApprovalUnavailableError({ cause: new Error("Wrong account") }))
        : Result.succeed({
            answer: { kind: "refused", message: "This account cannot approve this request." },
            environmentUrl: "https://box.relay.example.com",
            environmentLabel: "Work computer",
          }),
    );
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
    expect(fake.signOut).toHaveBeenCalledWith({ scope: "local" });
  },
);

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
  await screen.getByRole("textbox", { name: "Pairing code" }).fill("SUPERVISED-ABCDEFGHJKLM");
  await expect.element(screen.getByRole("radiogroup")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Supervised", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  expect(decided).toHaveBeenCalledWith(authorization, {
    _tag: "pairing-code",
    access: "approval-required",
    code: "SUPERVISED-ABCDEFGHJKLM",
  });
});
