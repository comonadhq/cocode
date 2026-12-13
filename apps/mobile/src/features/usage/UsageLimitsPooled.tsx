import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@cocode/contracts";
import { providerClients } from "@cocode/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@cocode/client-runtime/state/provider-instance-display";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectExternalUsageLinks,
  collectLimitNotices,
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  formatResetsIn,
  paceRemainingPercent,
  remainingPercent,
  usageLimitBar,
  type LimitAccount,
  type LimitPoolWindow,
} from "@cocode/shared/usageLimits";
import { type ReactNode, useId, useState } from "react";
import { Pressable, View } from "react-native";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Defs, Path, Pattern, Rect, Svg } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { environmentPresentations } from "../../state/presentation";
import { usageLimitsShowUsedAtom } from "../../state/preferences";
import { ResetCredits } from "./UsageLimitsSection";
import { usageProviderKind, useProviderColors } from "./usageProviders";

const PACE_LABEL = { ahead: "Ahead of pace", on: "On pace", under: "Under pace" } as const;

function accountName(account: LimitAccount) {
  if (account.displayName) return account.displayName;
  if (!account.email) return providerClients.get(account.driver)?.label ?? account.driver;
  return emailInitials(account.email) || "Account";
}

function emailInitials(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function accountHue(email: string) {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

// Same hashed hue as the web account chip, so an account keeps its color across clients.
function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  return (
    <View
      className="size-5 items-center justify-center rounded-full"
      style={{ backgroundColor: `hsl(${hue}, 45%, 82%)` }}
    >
      <Text className="text-[9px] font-cocode-bold" style={{ color: `hsl(${hue}, 45%, 28%)` }}>
        {emailInitials(email)}
      </Text>
    </View>
  );
}

// Same gap-and-tick as the Limits rows: two clipped copies of the segment leave a see-through gap.
function PaceGap({
  tick,
  children,
}: {
  readonly tick: number | null;
  readonly children: ReactNode;
}) {
  const [width, setWidth] = useState(0);
  const tickX =
    tick === null || width < 6 ? null : Math.min(Math.max((width * tick) / 100, 3), width - 3);
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {tickX === null
        ? children
        : (
            [
              [0, tickX - 3],
              [tickX + 3, width],
            ] as const
          ).map(([start, end]) => (
            <View
              key={start}
              className="absolute top-0 bottom-0 overflow-hidden"
              style={{ left: start, width: end - start }}
            >
              <View className="absolute top-0 bottom-0" style={{ left: -start, width }}>
                {children}
              </View>
            </View>
          ))}
      {tickX !== null ? (
        <View
          className="absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground"
          style={{ left: tickX - 1 }}
        />
      ) : null}
    </View>
  );
}

function AccountSegment({
  bar,
  color,
  solid = false,
}: {
  readonly bar: ReturnType<typeof usageLimitBar>;
  readonly solid?: boolean;
  readonly color: string;
}) {
  const patternId = useId().replace(/:/g, "");
  const [size, setSize] = useState({ width: 0, height: 0 });
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) =>
          previous.width === width && previous.height === height ? previous : { width, height },
        );
      }}
    >
      {size.width > 0 && size.height > 0 ? (
        // Numeric canvas dimensions clear Android SVG geometry cached before a segment resized.
        <Svg width={size.width} height={size.height} accessible={false}>
          <Defs>
            <Pattern id={patternId} width={6} height={6} patternUnits="userSpaceOnUse">
              <Path d="M-1 1L1 -1M0 6L6 0M5 7L7 5" stroke={color} strokeWidth={1} opacity={0.22} />
            </Pattern>
          </Defs>
          <Rect
            width={`${bar.percent}%`}
            height="100%"
            fill={color}
            opacity={solid ? 0.85 : 0.35}
          />
          {bar.refillWidth > 0 ? (
            <Rect
              x={`${bar.refillStart}%`}
              width={`${bar.refillWidth}%`}
              height="100%"
              fill={`url(#${patternId})`}
            />
          ) : null}
        </Svg>
      ) : null}
    </View>
  );
}

function PoolWindowRow({
  pool,
  color,
  now,
  environmentIds,
  label,
  heading,
  accountLabel,
  description,
  wide,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly label?: string | null;
  readonly heading?: ReactNode;
  readonly accountLabel: string;
  readonly description?: string;
  readonly wide: boolean;
}) {
  const navigation = useNavigation();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const single = pool.columns.length === 1 ? pool.members[0] : undefined;
  const quota = usageLimitBar(
    pool.remainingPercent,
    showUsed,
    pool.paceRemainingPercent,
    single?.window.resetsAt ? single.refillPercent : 0,
  );
  const [barWidth, setBarWidth] = useState(0);
  // Each segment needs room for its account, percent and reset to label itself.
  const segmentWidth = barWidth / Math.max(pool.columns.length, 1);
  const inlineLabels = wide && segmentWidth >= 96;
  const inlineReset = wide && segmentWidth >= 150;
  const inlineName = wide && segmentWidth >= 220;
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const openAccount = (account: LimitAccount) =>
    navigation.navigate("SettingsUsageAccount", {
      accountKey: account.key,
      windowId: pool.id,
      windowKind: pool.kind,
      environmentIds,
    });
  const reset = nextRefill
    ? [formatResetsIn(nextRefill.member.window, now), `Restores ${nextRefill.restoresPercent}%`]
        .filter(Boolean)
        .join(" · ")
    : single && formatResetsIn(single.window, now);
  const summary = (
    <View className="gap-1.5">
      <View className="flex-row items-center gap-2">
        {heading ?? (
          <Text className="min-w-0 flex-1 text-base font-cocode-medium text-foreground">
            {label ?? pool.label}
          </Text>
        )}
        <Text className="text-base font-cocode-medium tabular-nums text-foreground">
          {quota.label}
        </Text>
        {single ? (
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-foreground-tertiary"
          />
        ) : null}
      </View>
      {description ? <Text className="text-sm text-foreground-muted">{description}</Text> : null}
      {single ? (
        <View className="h-2.5">
          <PaceGap tick={quota.tick}>
            <View className="absolute inset-0 overflow-hidden rounded-full bg-subtle">
              <AccountSegment
                bar={quota}
                color={normalizeProviderAccentColor(single.account.accentColor) ?? color}
                solid
              />
            </View>
          </PaceGap>
        </View>
      ) : null}
      {reset || pool.pace ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
          {reset ? (
            <Text className="text-sm tabular-nums text-foreground-muted">{reset}</Text>
          ) : null}
          {pool.pace ? (
            <Text className="text-sm text-foreground-muted">{PACE_LABEL[pool.pace]}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
  if (single) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          accountLabel,
          label === null ? null : (label ?? pool.label),
          description,
          quota.label,
          pool.paceRemainingPercent === null
            ? null
            : `${pool.paceRemainingPercent}% of the window left`,
          reset,
          pool.pace && PACE_LABEL[pool.pace],
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint="Show account details"
        onPress={() => openAccount(single.account)}
        className="min-h-[44px] justify-center active:opacity-60"
      >
        {summary}
      </Pressable>
    );
  }
  const bar = (
    <View
      className="flex-row gap-1"
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
    >
      {pool.columns.map((member, index) => {
        if (!member.window)
          return (
            <View
              key={member.account.key}
              className={wide ? "h-9 min-w-0 flex-1" : "h-7 min-w-0 flex-1"}
            />
          );
        const { account, window } = member;
        const timeLeft = paceRemainingPercent(window, now);
        const segment = usageLimitBar(
          remainingPercent(window),
          showUsed,
          timeLeft,
          window.resetsAt ? member.refillPercent : 0,
        );
        const credits = account.limits.resetCredits?.availableCount ?? 0;
        const resetsIn = formatResetsIn(window, now)?.replace("resets in ", "");
        return (
          <Pressable
            key={account.key}
            accessibilityRole="button"
            accessibilityLabel={`Segment ${index + 1}, ${accountName(account)}, ${segment.label}${timeLeft === null ? "" : `, ${timeLeft}% of the window left`}`}
            accessibilityHint="Show account details"
            onPress={() => openAccount(account)}
            className={wide ? "h-9 min-w-0 flex-1 rounded-md" : "h-7 min-w-0 flex-1 rounded-md"}
          >
            <PaceGap tick={segment.tick}>
              <View className="absolute inset-0 rounded-md bg-subtle" />
              <View className="absolute inset-0 overflow-hidden rounded-md">
                <AccountSegment
                  bar={segment}
                  color={normalizeProviderAccentColor(account.accentColor) ?? color}
                />
              </View>
            </PaceGap>
            {inlineLabels ? (
              <View
                pointerEvents="none"
                className="absolute inset-0 flex-row items-center justify-between gap-2 overflow-hidden rounded-md px-2"
              >
                <View className="min-w-0 shrink flex-row items-center gap-1.5">
                  {account.email ? <AccountChip email={account.email} /> : null}
                  {account.email && !(account.displayName && inlineName) ? null : (
                    <Text
                      numberOfLines={1}
                      className="min-w-0 shrink text-xs font-cocode-medium text-foreground"
                    >
                      {accountName(account)}
                    </Text>
                  )}
                  <Text className="text-sm font-cocode-bold tabular-nums text-foreground">
                    {segment.percent}%
                  </Text>
                </View>
                {inlineReset && (resetsIn || credits) ? (
                  <View className="shrink-0 flex-row items-center gap-1 rounded bg-grouped-card/85 px-1.5 py-0.5">
                    {resetsIn ? (
                      <>
                        <SymbolView
                          name="arrow.clockwise"
                          size={11}
                          tintColorClassName="accent-foreground-muted"
                        />
                        <Text className="text-xs tabular-nums text-foreground-muted">
                          {resetsIn}
                        </Text>
                      </>
                    ) : null}
                    {credits ? (
                      <>
                        <SymbolView name="ticket" size={12} tintColorClassName="accent-icon" />
                        <Text className="text-xs font-cocode-medium tabular-nums text-foreground">
                          {credits}
                        </Text>
                      </>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : (
              <View
                pointerEvents="none"
                className="absolute inset-0 items-center justify-center overflow-hidden rounded-md"
              >
                <Text
                  numberOfLines={1}
                  className="max-w-full shrink text-xs font-cocode-medium tabular-nums text-foreground"
                >
                  {index + 1}
                </Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
  const legend = (
    <View>
      {pool.columns.map(({ account, window }, index) => {
        if (!window) return null;
        const segmentColor = normalizeProviderAccentColor(account.accentColor) ?? color;
        const segment = usageLimitBar(remainingPercent(window), showUsed);
        const credits = account.limits.resetCredits?.availableCount ?? 0;
        const resetsIn = formatResetsIn(window, now);
        return (
          <Pressable
            key={account.key}
            accessibilityRole="button"
            accessibilityLabel={`Segment ${index + 1}, ${accountName(account)}, ${segment.label}${resetsIn ? `, ${resetsIn}` : ""}${credits ? `, ${credits} ${credits === 1 ? "reset credit" : "reset credits"} banked` : ""}`}
            accessibilityHint="Show account details"
            onPress={() => openAccount(account)}
            className="min-h-[44px] flex-row items-center gap-2 active:opacity-60"
          >
            <View className="relative size-5 items-center justify-center overflow-hidden rounded-md bg-subtle-strong">
              <View
                pointerEvents="none"
                className="absolute inset-0"
                style={{ backgroundColor: segmentColor, opacity: 0.35 }}
              />
              <Text className="text-xs font-cocode-medium tabular-nums text-foreground">
                {index + 1}
              </Text>
            </View>
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-sm font-cocode-medium text-foreground"
            >
              {accountName(account)}
            </Text>
            <Text className="text-sm font-cocode-medium tabular-nums text-foreground">
              {segment.percent}%
            </Text>
            <View className="flex-row items-center gap-1">
              {resetsIn ? (
                <>
                  <SymbolView
                    name="arrow.clockwise"
                    size={12}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <Text className="text-xs tabular-nums text-foreground-muted">
                    {resetsIn.replace("resets in ", "")}
                  </Text>
                </>
              ) : null}
              {credits ? (
                <>
                  {resetsIn ? <Text className="text-xs text-foreground-tertiary">·</Text> : null}
                  <SymbolView name="ticket" size={13} tintColorClassName="accent-icon" />
                  <Text className="text-xs font-cocode-medium tabular-nums text-foreground">
                    {credits}
                  </Text>
                </>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
  if (wide) {
    return (
      <View className="flex-row items-center gap-6">
        <View className="w-44 gap-1">{summary}</View>
        <View className="min-w-0 flex-1 gap-1">
          {bar}
          {inlineLabels ? null : legend}
        </View>
      </View>
    );
  }
  return (
    <View className="gap-2">
      {summary}
      {bar}
      {legend}
    </View>
  );
}

export function UsageLimitsSection({
  now,
  failedLabels,
  selectedEnvironmentIds,
  wide = false,
}: {
  readonly now: number;
  readonly failedLabels: readonly string[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly wide?: boolean;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const pools = collectLimitPools(collectLimitAccounts(selected), now);
  const quotaSources = collectHttpQuotaSources(selected);
  const notices = collectLimitNotices(selected);
  const externalLinks = collectExternalUsageLinks(selected);
  const colors = useProviderColors();
  return (
    <View className="gap-4">
      {pools.length === 0 &&
      notices.length === 0 &&
      failedLabels.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <Text className="py-12 text-center text-base text-foreground-muted">
          {selected.size === 0
            ? "Select an environment to see limits."
            : "No provider on the selected environments reports subscription limits."}
        </Text>
      ) : null}
      {quotaSources.map((source) => (
        <View key={source.key} className="gap-3 rounded-[24px] bg-grouped-card p-4">
          <Text className="text-base font-cocode-medium text-foreground">{source.label}</Text>
          {source.quotaAccounts?.map((account) => (
            <View key={account.id} className="gap-1">
              <Text className="text-sm font-cocode-medium text-foreground">{account.label}</Text>
              {account.windows.map((window) => {
                const reset = formatResetsIn(window, now)?.replace("resets in ", "");
                return (
                  <View key={window.id} className="flex-row justify-between gap-3">
                    <Text className="shrink text-sm text-foreground-muted">{window.label}</Text>
                    <Text className="text-sm text-foreground-muted">
                      {usageLimitBar(remainingPercent(window), showUsed).label}
                      {reset ? ` · ${reset}` : ""}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ))}
      {pools.map((pool) => {
        const single = pool.accounts.length === 1 ? pool.accounts[0] : undefined;
        const provider = providerClients.get(pool.driver)?.label ?? pool.driver;
        const account = single && accountName(single);
        const count = single?.limits.resetCredits?.availableCount ?? 0;
        const credits =
          count > 0 ? `${count} reset ${count === 1 ? "credit" : "credits"} banked` : undefined;
        const accountLabel = [provider, account === provider ? null : account, credits]
          .filter(Boolean)
          .join(", ");
        const heading = (
          <View className="min-w-0 grow shrink flex-row items-center gap-2">
            <ProviderIcon provider={pool.driver} size={20} />
            <View className="min-w-0 flex-1">
              <Text className="text-base font-cocode-medium text-foreground">{provider}</Text>
              {account && account !== provider ? (
                <Text numberOfLines={1} className="text-sm text-foreground-muted">
                  {account}
                </Text>
              ) : null}
            </View>
            {count > 0 ? (
              <View className="flex-row items-center gap-1" accessible accessibilityLabel={credits}>
                <SymbolView name="ticket" size={13} tintColorClassName="accent-icon" />
                <Text className="text-sm font-cocode-medium tabular-nums text-foreground">
                  {count}
                </Text>
              </View>
            ) : null}
          </View>
        );
        const rows = displayLimitWindows(pool).map((window) => ({
          window,
          details: pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool) : undefined,
        }));
        const inlineHeading = rows.length === 1 && rows[0]?.details?.label === null;
        return (
          <View
            key={pool.driver}
            className="gap-4 rounded-[24px] border-continuous bg-grouped-card p-4"
          >
            {inlineHeading ? null : heading}
            {rows.map(({ window, details }) => (
              <PoolWindowRow
                key={`${window.kind}:${window.id}`}
                pool={window}
                color={colors[usageProviderKind(pool.driver) ?? "codex"]}
                now={now}
                environmentIds={
                  selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds]
                }
                heading={inlineHeading ? heading : null}
                accountLabel={accountLabel}
                label={details?.label}
                description={details?.description}
                wide={wide}
              />
            ))}
          </View>
        );
      })}
      {externalLinks.map((link) => (
        <View
          key={`${link.driver}:${link.url}`}
          className="gap-3 rounded-xl border border-border-subtle p-4"
        >
          <Text className="text-base font-cocode-medium text-foreground">{link.label}</Text>
          <Text className="text-xs text-foreground-muted">{link.accounts.join(", ")}</Text>
          {link.message ? (
            <Text className="text-sm text-foreground-muted">{link.message}</Text>
          ) : null}
          <Pressable
            accessibilityRole="link"
            className="min-h-11 justify-center"
            onPress={() => void tryOpenExternalUrl(link.url)}
          >
            <Text className="text-sm font-cocode-medium text-primary">Manage usage</Text>
          </Pressable>
        </View>
      ))}
      {notices.length > 0 || failedLabels.length > 0 ? (
        <View
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-3"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={16}
            tintColorClassName="accent-warning-foreground"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            {notices.map((notice) => (
              <Text key={notice} className="text-sm font-cocode-medium text-warning-foreground">
                {notice}
              </Text>
            ))}
            {failedLabels.length > 0 ? (
              <Text className="text-sm font-cocode-medium text-warning-foreground">
                {failedLabels.join(", ")} could not refresh limits. Showing the last known values.
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

type AccountScreenProps = StaticScreenProps<{
  accountKey: string;
  windowId: string;
  windowKind: LimitPoolWindow["kind"];
  environmentIds: readonly string[] | null;
}>;

export function UsageLimitAccountScreen({ route }: AccountScreenProps) {
  const insets = useSafeAreaInsets();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { accountKey, windowId, windowKind, environmentIds } = route.params;
  const now = useNowMinuteMs();
  const selectedIds =
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id)));
  const selected =
    selectedIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedIds.has(id)));
  const accounts = collectLimitAccounts(selected);
  const account = accounts.find((candidate) => candidate.key === accountKey);
  const pool = collectLimitPools(accounts, now)
    .find((candidate) => candidate.driver === account?.driver)
    ?.windows.find((candidate) => candidate.id === windowId && candidate.kind === windowKind);
  const window = pool?.members.find((member) => member.account.key === accountKey)?.window;
  const quota = window
    ? usageLimitBar(remainingPercent(window), showUsed, paceRemainingPercent(window, now))
    : null;
  const reset = pool?.resets.find((candidate) => candidate.member.account.key === accountKey);
  const [revealed, setRevealed] = useState(false);
  return (
    <SettingsScreen title="Account">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {!account || !window || !quota ? (
          <Text className="text-base text-foreground-muted">
            This account is no longer reporting limits on the selected environments.
          </Text>
        ) : (
          <>
            <View className="gap-2">
              <View className="flex-row items-center gap-2">
                <ProviderIcon provider={account.driver} size={24} />
                <Text className="flex-1 text-xl font-cocode-bold text-foreground">
                  {account.displayName ??
                    providerClients.get(account.driver)?.label ??
                    account.driver}
                </Text>
              </View>
              {account.email ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={revealed ? "Hide account email" : "Reveal account email"}
                  onPress={() => setRevealed((value) => !value)}
                  className="min-h-[44px] justify-center"
                >
                  <Text className="text-sm text-foreground-muted">
                    {revealed ? account.email : "••••••@••••••"}
                  </Text>
                </Pressable>
              ) : null}
              {account.plan ? (
                <Text selectable className="text-sm text-foreground-muted">
                  {account.plan}
                </Text>
              ) : null}
            </View>
            <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-cocode-medium text-foreground">{window.label}</Text>
              <Text className="text-3xl font-cocode-bold tabular-nums text-foreground">
                {quota.label}
              </Text>
              {window.resetsAt ? (
                <Text selectable className="text-sm text-foreground-muted">
                  Resets{" "}
                  {new Date(window.resetsAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </Text>
              ) : null}
              {quota.tick !== null ? (
                <Text className="text-sm text-foreground-muted">
                  Even pace: {quota.tick}% {showUsed ? "used" : "left"} by now
                </Text>
              ) : null}
              {reset && reset.restoresPercent > 0 ? (
                <Text className="text-sm text-foreground-muted">
                  Restores {reset.restoresPercent}% of the pool
                </Text>
              ) : null}
            </View>
            <View className="gap-2 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-cocode-medium text-foreground">
                {account.environments.length ? "Signed in" : "Source"}
              </Text>
              {account.environments.length ? (
                account.environments.map((environment) => (
                  <Text key={environment.environmentId} className="text-sm text-foreground-muted">
                    {environment.label}
                  </Text>
                ))
              ) : (
                <Text className="text-sm text-foreground-muted">{account.sourceLabel}</Text>
              )}
            </View>
            {account.redeem && account.limits.resetCredits ? (
              <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
                <Text className="text-sm font-cocode-medium text-foreground">Reset credits</Text>
                <ResetCredits
                  key={account.key}
                  environmentId={account.redeem.environmentId}
                  input={account.redeem.input}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
