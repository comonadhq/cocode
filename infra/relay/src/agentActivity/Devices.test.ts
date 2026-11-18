import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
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
