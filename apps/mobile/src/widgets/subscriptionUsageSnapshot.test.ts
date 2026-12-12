import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildSubscriptionUsageSnapshot,
  subscriptionUsageTimeline,
} from "./subscriptionUsageSnapshot";

const checkedAt = "2026-09-05T12:00:00.000Z";
const now = Date.parse(checkedAt);
const window = {
  id: "session",
  kind: "session",
  label: "5 hours",
  usedPercent: 40,
  resetsAt: "2026-09-05T12:10:00.000Z",
} as const;
const limits = { checkedAt, windows: [window] };
const deepLink = "cocode-dev://settings/usage?tab=limits";
function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "private@example.com" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limits,
    ...overrides,
  };
}
function presentations(providers: readonly ServerProvider[] = [provider()]) {
  return new Map([
    [
      EnvironmentId.make("env"),
      { entry: { target: { label: "Remote" } }, serverConfig: { providers } },
    ],
  ]);
}

describe("subscription widget snapshots", () => {
  it("[control:native-widget-identity] keeps anonymous Android account slots", () => {
    const snapshots = presentations([
      provider({
        displayName: "Private personal account",
        usageLimits: {
          checkedAt,
          windows: [{ ...window, windowDurationMins: 300 }],
        },
      }),
      provider({
        instanceId: ProviderInstanceId.make("codex-2"),
        displayName: "Private work account",
        auth: { status: "authenticated", email: "someone@work.test" },
        usageLimits: {
          checkedAt,
          windows: [{ ...window, id: "weekly", kind: "weekly" }],
        },
      }),
    ]);
    const snapshot = buildSubscriptionUsageSnapshot(snapshots, deepLink, {
      includeAccountBreakdown: true,
    });
    const session = snapshot.providers[0]?.windows.find((entry) => entry.kind === "session");
    expect(session).toMatchObject({
      accounts: [
        {
          slot: 1,
          remaining: 60,
          refill: 40,
          resetsAt: now + 600_000,
          durationMs: 300 * 60_000,
        },
        { slot: 2 },
      ],
    });
    expect(JSON.stringify(snapshot)).not.toMatch(/Private (personal|work) account|@|codex-2/);
    expect(
      buildSubscriptionUsageSnapshot(snapshots, deepLink).providers[0]?.windows[0],
    ).not.toHaveProperty("accounts");
  });

  it("uses provider data and its observation time without exposing account emails", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ displayName: "private@example.com" })]),
      deepLink,
    );
    expect(snapshot.checkedAt).toBe(now);
    expect(snapshot.providers[0]).toMatchObject({
      name: "Codex",
      windows: [{ remaining: 60 }],
      expiresAt: now + 10 * 60_000,
    });
    expect(snapshot.url).toBe(deepLink);
    expect(JSON.stringify(snapshot)).not.toContain("private@example.com");
  });
  it("uses the freshest copy of an account across environments before pooling", () => {
    const input = presentations();
    input.set(EnvironmentId.make("other"), {
      entry: { target: { label: "Other" } },
      serverConfig: {
        providers: [
          provider({
            usageLimits: {
              checkedAt: new Date(now + 60_000).toISOString(),
              windows: [{ ...window, usedPercent: 80 }],
            },
          }),
        ],
      },
    });
    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink);
    expect(snapshot.providers[0]?.detail).toBe("Subscription remaining");
    expect(snapshot.providers[0]?.windows[0]?.remaining).toBe(20);
    const consumed = buildSubscriptionUsageSnapshot(input, deepLink, { showUsed: true });
    expect(consumed.providers[0]).toMatchObject({
      detail: "Subscription used",
      windows: [{ remaining: 20, used: 80 }],
    });
    expect(
      subscriptionUsageTimeline(consumed, now).map((entry) => entry.props.providers[0]?.windows),
    ).toEqual([consumed.providers[0]?.windows, []]);
  });
});
