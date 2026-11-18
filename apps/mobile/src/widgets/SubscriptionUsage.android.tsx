import {
  Box,
  Button,
  Column,
  getMaterialColors,
  Row,
  Spacer,
  Text,
} from "@expo/ui/jetpack-compose";
import {
  background,
  cornerRadius,
  fillMaxSize,
  fillMaxWidth,
  height,
  padding,
  paddingAll,
  size,
  width,
} from "@expo/ui/jetpack-compose/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { SubscriptionUsageSnapshot, WidgetLimitAccount } from "./subscriptionUsageSnapshot";

type Provider = SubscriptionUsageSnapshot["providers"][number];
type LimitWindow = Provider["windows"][number];
type WidgetLine =
  | { readonly key: string; readonly provider: Provider; readonly window: LimitWindow }
  | { readonly key: string; readonly provider: Provider; readonly note: string };

export function SubscriptionUsage(
  props: SubscriptionUsageSnapshot,
  environment: WidgetEnvironment,
) {
  "widget";
  const now = Date.now();
  const mode = props.theme?.mode;
  const appearance =
    mode === "light" || mode === "dark"
      ? mode
      : environment.colorScheme === "dark"
        ? "dark"
        : "light";
  const palette = props.theme?.[appearance];
  const material = getMaterialColors({ scheme: appearance });
  const colors = {
    surface: palette?.background ?? material.surface,
    text: palette?.foreground ?? material.onSurface,
    muted: palette?.secondary ?? material.onSurfaceVariant,
    track: palette?.track ?? material.surfaceVariant,
    accent: palette?.accent ?? material.primary,
    danger: palette?.danger ?? material.error,
  };
  const providers: readonly Provider[] = props.providers ?? [
    { name: "Codex", detail: "Open CoCode to connect", windows: [], expiresAt: 0, totalWindows: 0 },
    {
      name: "Claude",
      detail: "Open CoCode to connect",
      windows: [],
      expiresAt: 0,
      totalWindows: 0,
    },
  ];

  const pad = 12;
  const footerHeight = 16;
  const widgetWidth =
    "width" in environment &&
    typeof environment.width === "number" &&
    Number.isFinite(environment.width) &&
    environment.width > 0
      ? environment.width
      : 250;
  const widgetHeight =
    "height" in environment &&
    typeof environment.height === "number" &&
    Number.isFinite(environment.height) &&
    environment.height > 0
      ? environment.height
      : 180;
  const contentWidth = Math.max(128, widgetWidth - pad * 2);
  const contentHeight = Math.max(22, widgetHeight - pad * 2 - footerHeight);
  const labelWidth = Math.min(106, Math.round(contentWidth * 0.42));
  const kindOrder = (kind: string | undefined) =>
    kind === "session" ? 0 : kind === "weekly" ? 1 : 2;
  let unstored = 0;
  const lines = providers.flatMap((provider): WidgetLine[] => {
    const stale = provider.expiresAt > 0 && provider.expiresAt <= now;
    if (stale || provider.windows.length === 0) {
      return [
        {
          key: provider.name,
          provider,
          note: stale ? "Open CoCode to refresh" : provider.detail,
        },
      ];
    }
    unstored += Math.max(
      0,
      (provider.totalWindows ?? provider.windows.length) - provider.windows.length,
    );
    return [...provider.windows]
      .sort((left, right) => kindOrder(left.kind) - kindOrder(right.kind))
      .map((window, index) => ({ key: provider.name + ":" + index, provider, window }));
  });

  const totalRows = lines.length + (unstored > 0 ? 1 : 0);
  const roomy = totalRows * 38 <= contentHeight;
  const capacity = Math.max(1, Math.min(9, Math.floor(contentHeight / (roomy ? 38 : 22))));
  const shown = totalRows > capacity ? lines.slice(0, capacity - 1) : lines;
  const hidden = lines.length - shown.length + unstored;
  const rowHeight = Math.min(
    roomy ? 48 : 28,
    contentHeight / Math.max(1, shown.length + (hidden > 0 ? 1 : 0)),
  );

  const fractionLeft = (account: WidgetLimitAccount) =>
    account.resetsAt !== undefined && account.durationMs !== undefined
      ? Math.min(1, Math.max(0, (account.resetsAt - now) / account.durationMs))
      : null;
  const pace = (accounts: readonly WidgetLimitAccount[]) => {
    let total = 0;
    let timed = 0;
    for (const account of accounts) {
      const time = fractionLeft(account);
      if (time === null || account.remaining === undefined) continue;
      total += time * 100 - account.remaining;
      timed += 1;
    }
    const gap = timed === 0 ? 0 : total / timed;
    return timed === 0 ? "" : gap > 5 ? " ↗" : gap < -5 ? " ↘" : " →";
  };

  const segment = (
    account: WidgetLimitAccount,
    color: string,
    segmentWidth: number,
    barHeight: number,
    showPercent: boolean,
  ) => {
    const remaining = account.remaining;
    if (remaining === undefined) {
      return <Spacer key={account.slot} modifiers={[size(segmentWidth, barHeight)]} />;
    }
    const fill = (segmentWidth * remaining) / 100;
    const refill =
      (segmentWidth * Math.max(0, Math.min(100 - remaining, account.refill ?? 0))) / 100;
    const time = fractionLeft(account);
    const tick =
      time === null ? null : Math.max(0, Math.min(segmentWidth - 2, segmentWidth * time - 1));
    return (
      <Column key={account.slot} modifiers={[width(segmentWidth)]}>
        <Box modifiers={[size(segmentWidth, barHeight), background(colors.track), cornerRadius(4)]}>
          {fill > 0 ? (
            <Box modifiers={[size(fill, barHeight), background(color), cornerRadius(4)]} />
          ) : null}
          {refill > 0 ? (
            <Box contentAlignment="bottomEnd" modifiers={[size(segmentWidth, barHeight)]}>
              <Box modifiers={[size(refill, 2), background(color)]} />
            </Box>
          ) : null}
          {tick === null ? null : (
            <Row verticalAlignment="center" modifiers={[size(segmentWidth, barHeight)]}>
              <Spacer modifiers={[width(tick)]} />
              <Box modifiers={[size(2, barHeight), background(colors.text)]} />
            </Row>
          )}
        </Box>
        {showPercent ? (
          <Text maxLines={1} color={colors.muted} style={{ fontSize: 9 }}>
            {(segmentWidth >= 59 && account.slot > 0 ? "A" + account.slot + " · " : "") +
              remaining +
              "%"}
          </Text>
        ) : null}
      </Column>
    );
  };

  const bar = (provider: Provider, window: LimitWindow, barWidth: number) => {
    const accounts =
      window.accounts && window.accounts.length > 0 && window.accounts.length <= 5
        ? window.accounts
        : [{ slot: 0, remaining: window.remaining }];
    const gap = 3;
    const segmentWidth = (barWidth - (accounts.length - 1) * gap) / accounts.length;
    return (
      <Row modifiers={[width(barWidth)]}>
        {accounts.flatMap((account, index) => [
          index > 0 ? <Spacer key={"gap-" + account.slot} modifiers={[width(gap)]} /> : null,
          segment(
            account,
            account.color ?? provider.colors?.[appearance] ?? colors.accent,
            segmentWidth,
            roomy ? 10 : 5,
            roomy && accounts.length > 1 && segmentWidth >= 30,
          ),
        ])}
      </Row>
    );
  };

  const renderLine = (line: WidgetLine) => {
    if ("note" in line) {
      return (
        <Row
          key={line.key}
          verticalAlignment="center"
          modifiers={[fillMaxWidth(), height(rowHeight)]}
        >
          <Text color={colors.text} style={{ fontSize: 11, fontWeight: "bold" }}>
            {line.provider.name}
          </Text>
          <Text
            color={colors.muted}
            maxLines={1}
            modifiers={[padding(7, 0, 0, 0)]}
            style={{ fontSize: 11 }}
          >
            {line.note}
          </Text>
        </Row>
      );
    }
    const { provider, window } = line;
    const label = provider.name + " · " + window.label;
    const numberColor = window.remaining <= 10 ? colors.danger : colors.text;
    if (!roomy) {
      return (
        <Row
          key={line.key}
          verticalAlignment="center"
          modifiers={[fillMaxWidth(), height(rowHeight)]}
        >
          <Text
            color={colors.muted}
            maxLines={1}
            modifiers={[width(labelWidth)]}
            style={{ fontSize: 10 }}
          >
            {label}
          </Text>
          {bar(provider, window, contentWidth - labelWidth - 36)}
          <Box contentAlignment="centerEnd" modifiers={[width(36)]}>
            <Text color={numberColor} style={{ fontSize: 11, fontWeight: "bold" }}>
              {window.remaining + "%"}
            </Text>
          </Box>
        </Row>
      );
    }
    return (
      <Row
        key={line.key}
        verticalAlignment="center"
        modifiers={[fillMaxWidth(), height(rowHeight)]}
      >
        <Column modifiers={[width(labelWidth)]}>
          <Text color={colors.muted} maxLines={1} style={{ fontSize: 10 }}>
            {label}
          </Text>
          <Text color={numberColor} maxLines={1} style={{ fontSize: 16, fontWeight: "bold" }}>
            {window.remaining + "% left" + pace(window.accounts ?? [])}
          </Text>
        </Column>
        <Column modifiers={[width(contentWidth - labelWidth)]}>
          {bar(provider, window, contentWidth - labelWidth)}
          {(window.accounts?.length ?? 0) <= 1 ? (
            <Text color={colors.muted} maxLines={1} style={{ fontSize: 9 }}>
              {window.reset}
            </Text>
          ) : null}
        </Column>
      </Row>
    );
  };

  return (
    // The Android widget runtime exposes card taps as app events.
    <Button
      colors={{ containerColor: colors.surface }}
      modifiers={[fillMaxSize()]}
      onClick={() => {}}
    >
      <Column modifiers={[fillMaxSize(), paddingAll(pad)]}>
        <Column modifiers={[fillMaxWidth(), height(contentHeight)]}>
          {shown.map(renderLine)}
          {hidden > 0 ? (
            <Text color={colors.muted} maxLines={1} style={{ fontSize: 10 }}>
              {hidden + " more in CoCode"}
            </Text>
          ) : null}
        </Column>
        <Text
          color={colors.muted}
          maxLines={1}
          style={{ fontSize: 10 }}
          modifiers={[height(footerHeight)]}
        >
          {props.checkedAt
            ? "As of " +
              new Date(props.checkedAt).toLocaleString(undefined, {
                hour: "numeric",
                minute: "2-digit",
                month: "short",
                day: "numeric",
              })
            : "Tap to connect in CoCode"}
        </Text>
      </Column>
    </Button>
  );
}

export default createWidget("SubscriptionUsage", SubscriptionUsage);
