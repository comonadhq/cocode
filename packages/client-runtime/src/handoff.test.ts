import {
  ProviderInstanceId,
  ScheduledTaskId,
  RunId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveModelSwitchChange,
  resolvePendingHandoff,
  type HandoffTimelineRun,
} from "./handoff.ts";

import { v2Now, v2MessageRow } from "./state/orchestrationV2TestFixtures.ts";

const from = ProviderInstanceId.make("codex_personal");
const to = ProviderInstanceId.make("claudeAgent");
const run = (
  id: string,
  ordinal: number,
  instanceId: ProviderInstanceId,
  model: string,
): HandoffTimelineRun => ({
  id: RunId.make(id),
  ordinal,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model },
});

const projection = {
  runs: [
    {
      ...run("source", 1, from, "source"),
      status: "completed",
      contextHandoffId: null,
      startedAt: "2026-10-11T00:00:00Z",
    },
  ],
  visibleTurnItems: [{ item: { type: "user_message" } }],
} as unknown as OrchestrationV2ThreadProjection;

describe("pending context handoff", () => {
  it("appears on selection, updates the destination, and disappears on returning", () => {
    expect(resolvePendingHandoff(projection, { instanceId: to, model: "first" }, [])).toEqual({
      from: [{ instanceId: from, model: "source" }],
      to: { instanceId: to, model: "first" },
    });
    expect(
      resolvePendingHandoff(projection, { instanceId: to, model: "second" }, [])?.to.model,
    ).toBe("second");
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "source" }, [])).toBeNull();
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "other" }, [])).toBeNull();
  });

  it("[control:sync-fix-51434] suppresses handoff from clear until the fresh run starts", () => {
    const selection = { instanceId: to, model: "first" };
    const [source] = projection.runs;
    if (!source) throw new Error("Expected a completed source run");
    const previous = { instanceId: from, model: "source" };
    expect(resolvePendingHandoff(projection, selection, [], true)).toBeNull();
    const fresh = {
      ...source,
      ...run("fresh", 2, to, "first"),
      contextHandoffId: null,
      startedAt: null,
      freshContext: true,
    };
    const withRun = (status: typeof source.status) => ({
      ...projection,
      runs: [source, { ...fresh, status }],
    });
    for (const status of ["preparing", "queued", "starting"] as const) {
      expect(resolvePendingHandoff(withRun(status), selection, [])).toBeNull();
    }
    for (const status of ["cancelled", "rolled_back"] as const) {
      expect(resolvePendingHandoff(withRun(status), selection, [])?.from).toEqual([previous]);
    }
    const row = v2MessageRow("scheduled", 2);
    if (row.item.type !== "user_message") throw new Error("Expected a user message");
    expect(
      resolvePendingHandoff(
        {
          ...withRun("starting"),
          visibleTurnItems: [
            ...projection.visibleTurnItems,
            {
              ...row,
              item: { ...row.item, runId: fresh.id, scheduledTaskId: ScheduledTaskId.make("task") },
            },
          ],
        },
        selection,
        [],
      )?.from,
    ).toEqual([previous]);
    expect(
      resolvePendingHandoff(
        {
          ...projection,
          runs: [source, { ...fresh, status: "running", startedAt: v2Now }],
        },
        previous,
        [],
      )?.from,
    ).toEqual([selection]);
  });
});

describe("model switch change", () => {
  const selection = (model: string, options?: Record<string, string>) => ({
    instanceId: from,
    model,
    ...(options === undefined
      ? {}
      : { options: Object.entries(options).map(([id, value]) => ({ id, value })) }),
  });
  const providers = [
    {
      instanceId: from,
      models: ["gpt", "mini"].map((slug) => ({
        slug,
        capabilities: {
          optionDescriptors: [
            { id: "serviceTier", type: "select", options: [{ id: "fast", label: "Fast" }] },
            {
              id: "thought_level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      })),
    },
  ] as unknown as ServerProvider[];

  it("shows only what changed, reading an unset effort as the default", () => {
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { thought_level: "high" }) },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Medium", to: "High" } });
    expect(
      resolveModelSwitchChange({ from: selection("gpt"), to: selection("mini") }, providers),
    ).toEqual({ modelChanged: true, effort: null });
  });

  it("[control:sync-effort-51278] labels the default variant sentinel when the catalog lacks the model", () => {
    expect(
      resolveModelSwitchChange(
        {
          from: selection("retired", { variant: "cocode:default" }),
          to: selection("retired", { variant: "high" }),
        },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Default", to: "high" } });
  });
});
