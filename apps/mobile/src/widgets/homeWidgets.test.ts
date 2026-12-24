import { EnvironmentId, HomeWidgetId, IsoDateTime, ThreadId } from "@cocode/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  homeWidgetEntries,
  homeWidgetPayloadWidgets,
  mergeHomeWidgetCache,
  unsyncedHomeWidgetEdits,
} from "./homeWidgets";

describe("unsyncedHomeWidgetEdits", () => {
  const elements = [
    { type: "list", toggleable: true, items: [{ text: "Ship" }] },
    { type: "counter", label: "Coffees", value: 2 },
  ] as const;

  it("counts an unchecked tap as landed on an item without a done flag", () => {
    const edit = { rev: 1, items: { "0.0": { text: "Ship", done: false } } };

    expect(unsyncedHomeWidgetEdits(elements, edit, true).items).toEqual([]);
    expect(unsyncedHomeWidgetEdits(elements, edit, false).items).toHaveLength(1);
  });

  it("drops taps whose element text or label changed and keeps pending counter updates", () => {
    const edit = {
      rev: 2,
      items: { "0.0": { text: "Renamed", done: true } },
      counters: { "1": { label: "Coffees", value: 3 } },
    };

    expect(unsyncedHomeWidgetEdits(elements, edit, true)).toEqual({
      items: [],
      counters: [{ element: 1, label: "Coffees", value: 3 }],
    });
  });
});

describe("mergeHomeWidgetCache", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");

  it("[control:v17-expo-widgets-state] preserves cached offline environments, drops removed ones, and sorts newest first", () => {
    const initial = {
      [envA]: homeWidgetEntries(envA, "Mac", [
        {
          id: HomeWidgetId.make("w-1"),
          title: "Older",
          elements: [{ type: "text", text: "Hello" }],
          threadId: ThreadId.make("t-1"),
          createdAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
          updatedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
        },
      ]),
      [EnvironmentId.make("env-gone")]: homeWidgetEntries(EnvironmentId.make("env-gone"), "Old", [
        {
          id: HomeWidgetId.make("w-gone"),
          title: "Removed",
          elements: [{ type: "text", text: "Gone" }],
          createdAt: IsoDateTime.make("2026-01-03T00:00:00.000Z"),
          updatedAt: IsoDateTime.make("2026-01-03T00:00:00.000Z"),
        },
      ]),
    };

    const merged = mergeHomeWidgetCache(initial, new Set([envA, envB]), [
      { environmentId: envA, label: "Mac", widgets: null },
      {
        environmentId: envB,
        label: "Studio",
        widgets: [
          {
            id: HomeWidgetId.make("w-2"),
            title: "Newer",
            elements: [{ type: "text", text: "Latest" }],
            createdAt: IsoDateTime.make("2026-01-02T00:00:00.000Z"),
            updatedAt: IsoDateTime.make("2026-01-02T00:00:00.000Z"),
          },
        ],
      },
    ]);

    expect(homeWidgetPayloadWidgets(merged).map((entry) => entry.title)).toEqual([
      "Newer",
      "Older",
    ]);
  });
});
