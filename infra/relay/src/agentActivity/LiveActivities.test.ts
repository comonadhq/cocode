import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { RelayAgentActivityAggregateState } from "@cocode/contracts/relay";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayLiveActivities } from "../persistence/schema.ts";
import * as LiveActivities from "./LiveActivities.ts";

const layer = LiveActivities.layer.pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated));

const aggregate: RelayAgentActivityAggregateState = {
  title: "CoCode",
  subtitle: "Agent work in progress",
  activeCount: 1,
  updatedAt: "2026-11-25T00:00:00.000Z",
  activities: [
    {
      environmentId: EnvironmentId.make("env"),
      threadId: ThreadId.make("thread"),
      projectTitle: "Project",
      threadTitle: "Thread",
      modelTitle: "gpt-5.4",
      phase: "running",
      status: "Working",
      updatedAt: "2026-11-25T00:00:00.000Z",
      deepLink: "/threads/env/thread",
    },
  ],
};

it.effect("clears ended and abandoned aggregates while keeping recent updates", () =>
  Effect.gen(function* () {
    const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
    yield* TestClock.setTime(now.epochMilliseconds);
    const minutesAgo = (minutes: number) => DateTime.formatIso(DateTime.subtract(now, { minutes }));
    const day = 24 * 60;
    const db = yield* RelayDb.RelayDb;
    const activity = (deviceId: string, endedAt: string | null, lastDeliveryAt: string) => ({
      userId: "user-1",
      deviceId,
      endedAt,
      lastAggregateJson: aggregate,
      lastLiveActivityDeliveryAt: lastDeliveryAt,
      createdAt: minutesAgo(3 * day),
      updatedAt: lastDeliveryAt,
    });
    yield* db
      .insert(relayLiveActivities)
      .values([
        activity("ended", minutesAgo(61), minutesAgo(61)),
        activity("recently-ended", minutesAgo(59), minutesAgo(59)),
        activity("updated-after-end", minutesAgo(180), minutesAgo(120)),
        activity("abandoned", null, minutesAgo(day + 1)),
        activity("abandoned-after-restart", minutesAgo(2 * day), minutesAgo(day + 1)),
        activity("waiting", null, minutesAgo(day - 1)),
      ]);
    const liveActivities = yield* LiveActivities.LiveActivities;

    yield* liveActivities.clearExpiredAggregates;
    const rows = yield* db.select().from(relayLiveActivities);
    expect(
      rows
        .filter((row) => row.lastAggregateJson !== null)
        .map((row) => row.deviceId)
        .toSorted(),
    ).toEqual(["recently-ended", "updated-after-end", "waiting"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects a Live Activity for a device the relay no longer has", () =>
  Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;
    const liveActivities = yield* LiveActivities.LiveActivities;
    const error = yield* liveActivities
      .register({
        userId: "user-1",
        registration: { deviceId: "pruned", activityPushToken: "activity-token" },
      })
      .pipe(Effect.flip);
    expect(error._tag).toBe("LiveActivityDeviceNotRegisteredError");
    expect(yield* db.select().from(relayLiveActivities)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);
