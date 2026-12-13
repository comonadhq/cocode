import type { EnvironmentCloudLinkStateResult } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  afterFailedCheck,
  cloudChangeReplacesLink,
  environmentDiscoveryActivity,
  cocodeConnectMcpUrl,
  resolveCoCodeConnectTurnOn,
} from "./cocodeConnectState";

function linkState(input: {
  readonly linked: boolean;
  readonly tunnel: boolean;
  readonly revoked?: boolean;
}): EnvironmentCloudLinkStateResult {
  return {
    linked: input.linked,
    cloudUserId: input.linked ? "user" : null,
    relayUrl: input.linked ? "https://relay.example.test" : null,
    relayIssuer: null,
    managedTunnelActive: input.tunnel,
    publishAgentActivity: input.linked,
    linkRevoked: input.revoked ?? false,
  };
}

it("[control:sync-fix-51819] waits for the first device list and watches an empty list until another machine appears", () => {
  const start = {
    onboarding: true,
    refreshWhileEmpty: false,
    firstListComplete: false,
    offline: false,
    visible: false,
  };
  const ready = { ...start, firstListComplete: true };
  expect(environmentDiscoveryActivity(start)).toEqual({ poll: true, waiting: true });
  expect(environmentDiscoveryActivity(ready)).toEqual({ poll: true, waiting: false });
  expect(environmentDiscoveryActivity({ ...ready, visible: true })).toEqual({
    poll: false,
    waiting: false,
  });
  expect(environmentDiscoveryActivity({ ...start, offline: true })).toEqual({
    poll: false,
    waiting: false,
  });
  const settings = { ...start, onboarding: false };
  expect(environmentDiscoveryActivity(settings)).toEqual({ poll: false, waiting: false });
  expect(environmentDiscoveryActivity({ ...settings, refreshWhileEmpty: true })).toEqual({
    poll: true,
    waiting: false,
  });
});
describe("cloudChangeReplacesLink", () => {
  it.each([
    {
      name: "linking a tunnel",
      state: { linked: false, tunnel: false },
      tunnel: true,
      publish: false,
      expected: true,
    },
    {
      name: "repairing a revoked link",
      state: { linked: true, tunnel: true, revoked: true },
      tunnel: true,
      publish: true,
      expected: true,
    },
    {
      name: "dropping the tunnel but keeping publish",
      state: { linked: true, tunnel: true },
      tunnel: false,
      publish: true,
      expected: true,
    },
    {
      name: "unlinking",
      state: { linked: true, tunnel: true },
      tunnel: false,
      publish: false,
      expected: false,
    },
    {
      name: "toggling publish on a tunnel link",
      state: { linked: true, tunnel: true },
      tunnel: true,
      publish: false,
      expected: false,
    },
  ])("$name → $expected", ({ state, tunnel, publish, expected }) => {
    expect(
      cloudChangeReplacesLink(linkState(state), undefined, { managedTunnel: tunnel, publish }),
    ).toBe(expected);
  });
});

describe("cocodeConnectMcpUrl", () => {
  it("accepts plain https tunnel hostnames and rejects unsafe hostnames or manual endpoints", () => {
    expect(
      cocodeConnectMcpUrl({
        thisMachine: true,
        tunnelHostname: "prod-a1.cocoderelay.com",
        relayEndpoint: undefined,
      }),
    ).toBe("https://prod-a1.cocoderelay.com/mcp");
    expect(
      cocodeConnectMcpUrl({
        thisMachine: true,
        tunnelHostname: "a.com;touch$IFS/tmp/x",
        relayEndpoint: undefined,
      }),
    ).toBeNull();
    expect(
      cocodeConnectMcpUrl({
        thisMachine: false,
        tunnelHostname: "ignored.cocoderelay.com",
        relayEndpoint: {
          httpBaseUrl: "https://prod-b2.cocoderelay.com",
          wsBaseUrl: "wss://prod-b2.cocoderelay.com",
          providerKind: "cloudflare_tunnel",
        },
      }),
    ).toBe("https://prod-b2.cocoderelay.com/mcp");
    expect(
      cocodeConnectMcpUrl({
        thisMachine: false,
        tunnelHostname: undefined,
        relayEndpoint: {
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
          providerKind: "manual",
        },
      }),
    ).toBeNull();
  });
});

describe("resolveCoCodeConnectTurnOn", () => {
  it("prefers policy denial, then local turn-on when permitted, otherwise on-host", () => {
    expect(
      resolveCoCodeConnectTurnOn({
        linkableHere: true,
        cloudConfigured: true,
        canReadRelay: true,
        canWriteRelay: true,
        connectDenial: "Blocked by org policy",
      }),
    ).toEqual({ kind: "policy", reason: "Blocked by org policy" });
    expect(
      resolveCoCodeConnectTurnOn({
        linkableHere: true,
        cloudConfigured: true,
        canReadRelay: true,
        canWriteRelay: true,
        connectDenial: undefined,
      }),
    ).toEqual({ kind: "here" });
    expect(
      resolveCoCodeConnectTurnOn({
        linkableHere: false,
        cloudConfigured: true,
        canReadRelay: true,
        canWriteRelay: true,
        connectDenial: undefined,
      }),
    ).toEqual({ kind: "on-host" });
  });
});

describe("afterFailedCheck", () => {
  const reachable = {
    status: "reachable",
    checkedAt: "2026-11-08T00:00:00.000Z",
    readyConnections: 4,
    protocol: "quic",
  } as const;
  const base = linkState({ linked: true, tunnel: true });
  const at = (checkedAt: string) => ({ ...base, reachability: { ...reachable, checkedAt } });
  const older = at("2026-11-08T00:00:00.000Z");
  const newer = at("2026-11-08T00:01:00.000Z");

  it.each([
    [
      "a check the server finished anyway",
      older,
      newer,
      { result: newer.reachability, since: newer.reachability.checkedAt },
    ],
    ["no newer check", newer, newer, { result: null, since: newer.reachability.checkedAt }],
    [
      "nothing known before, so the read is only a baseline",
      null,
      newer,
      { result: null, since: newer.reachability.checkedAt },
    ],
    [
      "no read after, so the old result is the baseline",
      older,
      null,
      { result: null, since: older.reachability.checkedAt },
    ],
    ["nothing read at all, so only a retry counts", null, null, { result: null, since: null }],
    [
      "a first server check",
      base,
      newer,
      { result: newer.reachability, since: newer.reachability.checkedAt },
    ],
    ["no server check yet, so any later one counts", base, null, { result: null, since: "" }],
  ] as const)("with %s", (_, prior, latest, expected) => {
    expect(afterFailedCheck(prior, latest)).toEqual(expected);
  });
});
