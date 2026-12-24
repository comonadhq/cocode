import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";

import { checkEnvironment, checkRelay, checkSignIn, runConnectionCheck } from "./connectionCheck";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";

function respond(status: number, body: unknown = {}): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

const environment = (overrides: Partial<ConnectedEnvironmentSummary> = {}) =>
  ({
    environmentId: "env-1" as EnvironmentId,
    environmentLabel: "MacBook",
    displayUrl: "",
    isRelayManaged: true,
    isEnabled: true,
    isPinned: false,
    connectionState: "connected",
    connectionError: null,
    connectionErrorTraceId: null,
    ...overrides,
  }) satisfies ConnectedEnvironmentSummary;

describe("connection check", () => {
  it("reports a healthy relay", async () => {
    const result = await checkRelay({
      relayUrl: "https://relay.example.com",
      fetch: respond(200, { ok: true, service: "relay" }),
    });
    expect(result.status).toBe("ok");
  });

  it("explains an unhealthy relay", async () => {
    const result = await checkRelay({ relayUrl: "https://relay.example.com", fetch: respond(500) });
    expect(result).toMatchObject({ status: "failed", detail: expect.stringContaining("500") });
  });

  it("reports a network failure", async () => {
    const result = await checkSignIn({
      supabaseUrl: "https://x.supabase.co",
      supabasePublishableKey: "key",
      fetch: (async () => {
        throw new TypeError("Network request failed");
      }) as unknown as typeof fetch,
    });
    expect(result.status).toBe("failed");
  });

  it("times out a relay that stalls while sending its body", async () => {
    const stalled = (async () =>
      ({
        ok: true,
        status: 200,
        json: () => new Promise(() => {}),
      }) as unknown as Response) as unknown as typeof fetch;
    const result = await checkRelay({
      relayUrl: "https://relay.example.com",
      fetch: stalled,
      timeoutMs: 20,
    });
    expect(result).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("No response"),
    });
  });

  it("skips unconfigured services", async () => {
    expect((await checkRelay({ relayUrl: null })).status).toBe("skipped");
  });

  it("maps environment states", () => {
    expect(checkEnvironment(environment()).status).toBe("ok");
    expect(checkEnvironment(environment({ isEnabled: false })).status).toBe("skipped");
    expect(
      checkEnvironment(environment({ connectionState: "error", connectionError: "Tunnel down" })),
    ).toMatchObject({ status: "failed", detail: "Tunnel down" });
  });

  it("flags a missing server", async () => {
    const results = await runConnectionCheck({
      supabaseUrl: null,
      supabasePublishableKey: null,
      relayUrl: null,
      environments: [],
    });
    expect(results.at(-1)).toMatchObject({ id: "environment:none", status: "failed" });
  });
});
