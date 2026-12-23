import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayLiveActivities, relayMobileDevices } from "../persistence/schema.ts";
import * as Devices from "./Devices.ts";

const layer = Devices.layer.pipe(Layer.provide(PgliteRelayDb.layerMigrated));

it.live(
  "reports notifications enabled only for devices that have both permission and a push token",
  () =>
    Effect.gen(function* () {
      const devices = yield* Devices.Devices;
      const userId = "user-1";
      const register = (deviceId: string, notificationsEnabled: boolean, pushToken?: string) =>
        devices.register({
          userId,
          registration: {
            deviceId,
            label: deviceId,
            platform: "ios",
            ...(pushToken === undefined ? {} : { pushToken }),
            preferences: {
              notificationsEnabled,
              liveActivitiesEnabled: true,
              notifyOnApproval: true,
              notifyOnInput: true,
              notifyOnCompletion: true,
              notifyOnFailure: true,
            },
          },
        });
      yield* register("waiting", true);
      yield* register("ready", true, "apns-ready");
      yield* register("revoked", false, "apns-revoked");

      const rows = yield* devices.listForUser({ userId });
      expect(
        rows.map(({ deviceId, notifications }) => [deviceId, notifications.enabled]).sort(),
      ).toEqual([
        ["ready", true],
        ["revoked", false],
        ["waiting", false],
      ]);
      for (const row of rows) {
        expect(row).not.toHaveProperty("pushToken");
        expect(row.liveActivities.enabled).toBe(true);
      }
    }).pipe(Effect.provide(layer)),
);

it.effect("prunes devices that stayed unreachable for 30 days, with their Live Activity", () =>
  Effect.gen(function* () {
    const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
    yield* TestClock.setTime(now.epochMilliseconds);
    const daysAgo = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
    const db = yield* RelayDb.RelayDb;
    const device = (deviceId: string, updatedAt: string, pushToken: string | null = null) => ({
      userId: "user-1",
      deviceId,
      platform: "ios" as const,
      pushToken,
      preferencesJson: {
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
      },
      createdAt: daysAgo(90),
      updatedAt,
    });
    yield* db
      .insert(relayMobileDevices)
      .values([
        device("stale", daysAgo(31)),
        device("stale-armed", daysAgo(31)),
        device("stale-recent-card", daysAgo(31)),
        device("recent", daysAgo(29)),
        device("reachable", daysAgo(31), "apns-token"),
      ]);
    const liveActivity = (
      deviceId: string,
      activityPushToken: string | null,
      updatedAt = daysAgo(31),
    ) => ({
      userId: "user-1",
      deviceId,
      activityPushToken,
      createdAt: daysAgo(31),
      updatedAt,
    });
    yield* db
      .insert(relayLiveActivities)
      .values([
        liveActivity("stale", null),
        liveActivity("stale-armed", "activity-token"),
        liveActivity("stale-recent-card", null, daysAgo(1)),
      ]);
    const devices = yield* Devices.Devices;

    expect(yield* devices.pruneTokenless).toBe(1);
    expect(
      (yield* db.select().from(relayMobileDevices)).map((row) => row.deviceId).toSorted(),
    ).toEqual(["reachable", "recent", "stale-armed", "stale-recent-card"]);
    expect(
      (yield* db.select().from(relayLiveActivities)).map((row) => row.deviceId).toSorted(),
    ).toEqual(["stale-armed", "stale-recent-card"]);
  }).pipe(Effect.provide(Devices.layer.pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated)))),
);
