import { normalizeProviderAccentColor } from "@cocode/client-runtime/state/provider-instance-display";
import {
  collectLimitAccounts,
  collectLimitPools,
  remainingPercent,
  usageLimitDisplayPercent,
  type LimitAccount,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@cocode/shared/usageLimits";

import { providerColors } from "../features/usage/providerColors";
import type { WidgetTheme } from "./widgetTheme";

export interface WidgetLimitAccount {
  readonly slot: number;
  readonly color?: string;
  readonly remaining?: number;
  readonly refill?: number;
  readonly resetsAt?: number;
  readonly durationMs?: number;
}

export interface SubscriptionUsageSnapshot {
  theme?: WidgetTheme;
  url?: string;
  checkedAt: number;
  providers: Array<{
    name: string;
    colors?: { light: string; dark: string };
    detail: string;
    windows: Array<{
      kind?: string;
      label: string;
      remaining: number;
      used?: number;
      reset: string;
      accounts?: WidgetLimitAccount[];
    }>;
    expiresAt: number;
    totalWindows: number;
  }>;
}

// Snapshots expire after 15 minutes; suspended refresh requires a separate authenticated transport.
const SNAPSHOT_MAX_AGE = 15 * 60_000;
export const WIDGET_REFRESH_INTERVAL = 5 * 60_000;

export function createWidgetRefresher<Id>(refresh: (id: Id) => Promise<unknown>) {
  const attempted = new Map<Id, number>();
  const pending = new Set<Id>();
  const run = async (connected: readonly Id[], now: number) => {
    await Promise.allSettled(
      connected.map(async (id) => {
        if (pending.has(id) || now - (attempted.get(id) ?? -Infinity) < WIDGET_REFRESH_INTERVAL)
          return;
        attempted.set(id, now);
        pending.add(id);
        try {
          await refresh(id);
        } finally {
          pending.delete(id);
        }
      }),
    );
  };
  return Object.assign(run, {
    resetCooldown: () => {
      attempted.clear();
    },
  });
}

const isUpcoming = (reset: LimitPoolWindow["resets"][number]) =>
  reset.at > Date.parse(reset.member.account.limits.checkedAt);

function accountSlots(window: LimitPoolWindow): WidgetLimitAccount[] {
  return window.columns.map((column, index) => {
    const slot = index + 1;
    if (column.window === null) return { slot };
    const color = normalizeProviderAccentColor(column.account.accentColor);
    const resetsAt = column.window.resetsAt ? Date.parse(column.window.resetsAt) : NaN;
    const upcoming = resetsAt > Date.parse(column.account.limits.checkedAt);
    const durationMins = column.window.windowDurationMins ?? 0;
    return {
      slot,
      ...(color ? { color } : {}),
      remaining: remainingPercent(column.window),
      refill: upcoming ? column.refillPercent : 0,
      ...(upcoming ? { resetsAt } : {}),
      ...(upcoming && durationMins > 0 ? { durationMs: durationMins * 60_000 } : {}),
    };
  });
}

function subscriptionUsageProps(
  accounts: readonly LimitAccount[],
  now: number,
  configuredDrivers: ReadonlySet<string>,
  { maxWindowsPerProvider = 6, includeAccountBreakdown, showUsed }: WidgetOptions,
): SubscriptionUsageSnapshot {
  const pools = collectLimitPools(accounts, now);
  const checked = accounts
    .filter((account) => account.driver === "codex" || account.driver === "claudeAgent")
    .map((account) => Date.parse(account.limits.checkedAt));
  return {
    checkedAt: checked.length > 0 && checked.every(Number.isFinite) ? Math.min(...checked) : 0,
    providers: (["codex", "claudeAgent"] as const)
      .filter(
        (driver) =>
          configuredDrivers.has(driver) || accounts.some((account) => account.driver === driver),
      )
      .map((driver) => {
        const pool = pools.find((candidate) => candidate.driver === driver);
        const name = driver === "codex" ? "Codex" : "Claude";
        const kind = driver === "codex" ? "codex" : "claude";
        const presentation = includeAccountBreakdown
          ? { colors: { light: providerColors("light")[kind], dark: providerColors("dark")[kind] } }
          : {};
        if (!pool)
          return {
            name,
            ...presentation,
            detail: "No limits available",
            windows: [],
            expiresAt: 0,
            totalWindows: 0,
          };
        const checkedAt = Math.min(...pool.accounts.map((a) => Date.parse(a.limits.checkedAt)));
        const expiresAt = Math.min(
          checkedAt + SNAPSHOT_MAX_AGE,
          ...pool.windows.flatMap((window) =>
            window.resets.filter(isUpcoming).map((reset) => reset.at),
          ),
        );
        const fresh = Number.isFinite(expiresAt) && expiresAt > now;
        const sortedWindows = [...pool.windows].sort(
          (a, b) => a.remainingPercent - b.remainingPercent,
        );
        const selectedWindows = [
          ...new Set([
            sortedWindows.find((window) => window.kind === "session"),
            sortedWindows.find((window) => window.kind === "weekly"),
            ...sortedWindows,
          ]),
        ]
          .filter((window) => window !== undefined)
          .slice(0, maxWindowsPerProvider)
          .sort((a, b) => a.remainingPercent - b.remainingPercent);
        return {
          name,
          ...presentation,
          detail: !fresh
            ? "Open CoCode to refresh"
            : pool.accounts.length > 1
              ? `${pool.accounts.length} accounts · pooled`
              : showUsed
                ? "Subscription used"
                : "Subscription remaining",
          expiresAt: fresh ? expiresAt : 0,
          totalWindows: fresh ? pool.windows.length : 0,
          windows: fresh
            ? selectedWindows.map((window) => ({
                kind: window.kind,
                label: window.label,
                remaining: window.remainingPercent,
                ...(showUsed
                  ? { used: usageLimitDisplayPercent(window.remainingPercent, true) }
                  : {}),
                reset: window.resets[0]
                  ? `${isUpcoming(window.resets[0]) ? "Next reset" : "Reset"} ${new Date(
                      window.resets[0].at,
                    ).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}`
                  : "Reset time unavailable",
                ...(includeAccountBreakdown && window.columns.length <= 5
                  ? { accounts: accountSlots(window) }
                  : {}),
              }))
            : [],
        };
      }),
  };
}

interface WidgetOptions {
  readonly maxWindowsPerProvider?: number;
  readonly includeAccountBreakdown?: boolean;
  readonly showUsed?: boolean;
}

export function buildSubscriptionUsageSnapshot(
  presentations: LimitPresentations,
  url: string,
  options: WidgetOptions = {},
): SubscriptionUsageSnapshot {
  const configuredDrivers = new Set(
    [...presentations.values()].flatMap((presentation) =>
      (presentation.serverConfig?.providers ?? [])
        // Servers report default-enabled drivers even when their CLI is missing.
        .filter(
          (provider) =>
            provider.enabled &&
            provider.installed &&
            provider.usageLimits?.unavailable?.reason !== "unsupported",
        )
        .map((provider) => provider.driver),
    ),
  );
  return {
    ...subscriptionUsageProps(collectLimitAccounts(presentations), 0, configuredDrivers, options),
    url,
  };
}

export function subscriptionUsageTimeline(snapshot: SubscriptionUsageSnapshot, now: number) {
  const deadlines = [...new Set(snapshot.providers.map((p) => p.expiresAt))]
    .filter((deadline) => deadline > now)
    .sort((a, b) => a - b);
  return [now, ...deadlines].map((date) => ({
    date: new Date(date),
    props: {
      ...snapshot,
      providers: snapshot.providers.map((provider) =>
        provider.windows.length > 0 && provider.expiresAt <= date
          ? { ...provider, detail: "Open CoCode to refresh", windows: [], totalWindows: 0 }
          : provider,
      ),
    },
  }));
}
