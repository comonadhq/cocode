import type { UsageProviderKind } from "@cocode/contracts/usage";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@cocode/shared/usageFormat";
import { isModelCostUnknown, type MergedUsage } from "@cocode/shared/usageMerge";
import type { UsageChartMetric } from "./usageChartData";

export const PROVIDER_LABEL: Record<UsageProviderKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok Build",
  cursor: "Cursor",
  githubCopilot: "GitHub Copilot",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  muse: "Muse Code",
};

export function sessionLabel(count: number) {
  return `${formatCount(count)} ${count === 1 ? "session" : "sessions"}`;
}

export function tokenLabel(count: number, formatted = formatCount(count)) {
  return `${formatted} ${count === 1 ? "token" : "tokens"}`;
}

export function buildUsageRows(
  entries: MergedUsage["providers"] | MergedUsage["models"],
  metric: UsageChartMetric,
) {
  const cost = metric === "cost";
  const ordered = [...entries].sort((a, b) =>
    cost
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );
  return ordered.map((entry) => {
    const { provider, totalTokens } = entry;
    const model = "model" in entry;
    const unpriced = model && isModelCostUnknown(entry);
    const amount = unpriced ? "Unpriced" : formatUsd(entry.costUsd);
    const tokens = formatTokens(totalTokens);
    const share =
      cost && unpriced ? null : formatPercent(cost ? entry.costShare : entry.tokenShare);
    const name = model ? entry.model : PROVIDER_LABEL[provider];
    const detail = model ? PROVIDER_LABEL[provider] : sessionLabel(entry.sessions);
    const spokenTokens = tokenLabel(totalTokens);
    return {
      key: model ? `${provider}:${entry.model}` : provider,
      isModel: model,
      provider,
      name,
      detail: share ? `${share} · ${detail}` : detail,
      primary: cost ? amount : tokens,
      secondary: cost ? tokenLabel(totalTokens, tokens) : amount,
      accessibilityLabel: [
        name,
        detail,
        cost ? amount : spokenTokens,
        share && `${share} of ${metric}`,
        cost ? spokenTokens : amount,
      ]
        .filter(Boolean)
        .join(", "),
    };
  });
}

export function usageBreakdown(merged: MergedUsage, metric: UsageChartMetric) {
  if (metric === "tokens") {
    return {
      byType: {
        input: merged.uncachedInputTokens,
        cacheRead: merged.cachedInputTokens,
        cacheWrite: merged.cacheCreationTokens,
        output: merged.outputTokens,
        other: 0,
      },
      bySpeed: null,
    };
  }
  const { categoryCost, speedCost } = merged;
  const { input, cacheRead, cacheWrite, output, unsplit } = categoryCost;
  return {
    byType: { input, cacheRead, cacheWrite, output, other: unsplit >= 0.005 ? unsplit : 0 },
    bySpeed: speedCost.fast + speedCost.ultrafast > 0 ? speedCost : null,
  };
}
