import { USAGE_CONTRACT_VERSION } from "@cocode/contracts/usage";
import { mergeUsage, type ModelTotals, type ProviderTotals } from "@cocode/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import { buildUsageRows, usageBreakdown } from "./usageBreakdown";

describe("usage chart totals", () => {
  it("[control:sync-usage-charts] orders providers by the selected metric and preserves session counts and exact spoken totals", () => {
    const entries = [
      {
        provider: "claude",
        costUsd: 3,
        totalTokens: 512,
        costShare: 0.75,
        tokenShare: 0.25,
        sessions: 1,
        records: 1,
      },
      {
        provider: "codex",
        costUsd: 1,
        totalTokens: 1536,
        costShare: 0.25,
        tokenShare: 0.75,
        sessions: 2,
        records: 2,
      },
    ] satisfies ProviderTotals[];
    expect(buildUsageRows(entries, "tokens").map((row) => row.accessibilityLabel)).toEqual([
      "Codex, 2 sessions, 1,536 tokens, 75.0% of tokens, $1.00",
      "Claude Code, 1 session, 512 tokens, 25.0% of tokens, $3.00",
    ]);
    expect(buildUsageRows(entries, "cost").map((row) => row.accessibilityLabel)).toEqual([
      "Claude Code, 1 session, $3.00, 75.0% of cost, 512 tokens",
      "Codex, 2 sessions, $1.00, 25.0% of cost, 1,536 tokens",
    ]);
  });

  it("shows token share for unpriced models without assigning them a zero dollar cost", () => {
    const model = {
      model: "unknown",
      provider: "grok",
      records: 1,
      unpricedRecords: 1,
      unpricedTokens: 1,
      tokens: {
        uncachedInputTokens: 1,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      totalTokens: 1,
      costUsd: 0,
      costShare: 0,
      tokenShare: 1,
    } satisfies ModelTotals;
    expect(buildUsageRows([model], "cost")[0]).toMatchObject({
      primary: "Unpriced",
      secondary: "1 token",
      detail: "Grok Build",
      accessibilityLabel: "unknown, Grok Build, Unpriced, 1 token",
    });
    expect(buildUsageRows([model], "tokens")[0]).toMatchObject({
      primary: "1",
      secondary: "Unpriced",
      detail: "100.0% · Grok Build",
    });
  });

  it("keeps speed premiums and unsplit costs out of the token breakdown", () => {
    const usage = {
      ...mergeUsage([], USAGE_CONTRACT_VERSION),
      totalTokens: 100,
      uncachedInputTokens: 10,
      cachedInputTokens: 20,
      cacheCreationTokens: 30,
      outputTokens: 40,
      reasoningTokens: 8,
      costUsd: 11,
      categoryCost: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, unsplit: 1 },
      speedCost: { standard: 8, fast: 3, ultrafast: 0, premium: 1 },
    };
    expect(usageBreakdown(usage, "tokens")).toEqual({
      byType: { input: 10, cacheRead: 20, cacheWrite: 30, output: 40, other: 0 },
      bySpeed: null,
    });
    expect(usageBreakdown(usage, "cost")).toEqual({
      byType: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, other: 1 },
      bySpeed: { standard: 8, fast: 3, ultrafast: 0, premium: 1 },
    });
  });
});
