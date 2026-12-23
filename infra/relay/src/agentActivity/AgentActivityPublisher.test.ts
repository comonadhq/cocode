import { makeAggregateState } from "./agentActivityAggregate.ts";
import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import type {
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
} from "@cocode/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import { and, eq } from "drizzle-orm";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import {
  relayAgentActivityRows,
  relayEnvironmentLinks,
  relayLiveActivities,
  relayMobileDevices,
} from "../persistence/schema.ts";
import * as WebCrypto from "../WebCrypto.ts";
import * as AgentActivityPublisher from "./AgentActivityPublisher.ts";
import * as AgentActivityRows from "./AgentActivityRows.ts";
import * as ApnsClient from "./ApnsClient.ts";
import * as ApnsDeliveries from "./ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "./ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "./ApnsProviderTokens.ts";
import * as DeliveryAttempts from "./DeliveryAttempts.ts";
import * as FcmAssertionSigner from "./FcmAssertionSigner.ts";
import * as FcmClient from "./FcmClient.ts";
import * as FcmDeliveries from "./FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "./FcmDeliveryQueueSender.ts";
import * as LiveActivities from "./LiveActivities.ts";
import type { SignedApnsDeliveryJob } from "./apnsDeliveryJobs.ts";

const state: RelayAgentActivityState = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  projectTitle: "Project",
  threadTitle: "Thread",
  modelTitle: "gpt-5.4",
  phase: "running",
  headline: "Running",
  updatedAt: "1970-01-01T00:00:00.000Z",
  deepLink: "/threads/env/thread",
};

const enabledPreferences: RelayAgentAwarenessPreferences = {
  liveActivitiesEnabled: true,
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};

const baseConfig = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: "https://relay.example.test",
  apns: {
    environment: "sandbox",
    teamId: "team-id",
    keyId: "key-id",
    privateKey: Redacted.make("apns-private-key"),
    bundleId: "com.cocode.cocode.dev",
  },
  fcmServiceAccount: Redacted.make("test-fcm-service-account"),
  apnsDeliveryJobSigningSecret: Redacted.make("job-signing-secret"),
  supabaseIssuer: "https://test.supabase.co/auth/v1",
  supabaseJwksUrl: "https://test.supabase.co/auth/v1/.well-known/jwks.json",
  allowedUserIds: new Set(),
  hostedAppUrl: "https://app.example.test",
  cloudMintPrivateKey: Redacted.make("cloud-private-key"),
  cloudMintPublicKey: "cloud-public-key",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
});

function makePublisherHarness(options?: {
  readonly onListForUser?: () => void;
  readonly onAppleSendForTarget?: (
    input: Parameters<ApnsDeliveries.ApnsDeliveries["Service"]["sendForTarget"]>[0],
  ) => void;
}) {
  const queuedApnsJobs: Array<SignedApnsDeliveryJob> = [];
  const queuedFcmJobs: Array<FcmDeliveries.FcmDeliveryJob> = [];

  const externalBoundaries = Layer.mergeAll(
    RelayConfiguration.layer(baseConfig),
    NodeCryptoLayer.layer,
    FetchHttpClient.layer,
    Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
    Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
      send: (job) =>
        Effect.sync(() => {
          queuedApnsJobs.push(job);
        }),
    }),
    Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
      send: (job) =>
        Effect.sync(() => {
          queuedFcmJobs.push(job);
        }),
    }),
  );

  const activityRowsLayer = options?.onListForUser
    ? Layer.effect(
        AgentActivityRows.AgentActivityRows,
        Effect.map(AgentActivityRows.AgentActivityRows, (real) => ({
          ...real,
          listForUser: (input) =>
            Effect.sync(() => {
              options.onListForUser?.();
            }).pipe(Effect.andThen(real.listForUser(input))),
        })),
      ).pipe(Layer.provide(AgentActivityRows.layer))
    : AgentActivityRows.layer;

  const storageLayers = Layer.mergeAll(
    activityRowsLayer,
    EnvironmentLinks.layer,
    LiveActivities.layer,
    DeliveryAttempts.layer,
  ).pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated), Layer.provideMerge(externalBoundaries));

  const realApnsDeliveriesLayer = ApnsDeliveries.layer.pipe(
    Layer.provide(ApnsClient.layer.pipe(Layer.provide(ApnsProviderTokens.layer))),
    Layer.provide(ApnsDeliveryQueue.layer),
    Layer.provideMerge(storageLayers),
  );

  const apnsDeliveriesLayer = options?.onAppleSendForTarget
    ? Layer.effect(
        ApnsDeliveries.ApnsDeliveries,
        Effect.map(ApnsDeliveries.ApnsDeliveries, (real) => ({
          ...real,
          sendForTarget: (input) =>
            Effect.sync(() => {
              options.onAppleSendForTarget?.(input);
            }).pipe(Effect.andThen(real.sendForTarget(input))),
        })),
      ).pipe(Layer.provide(realApnsDeliveriesLayer))
    : realApnsDeliveriesLayer;

  const fcmDeliveriesLayer = FcmDeliveries.layer.pipe(
    Layer.provide(FcmClient.layer.pipe(Layer.provide(FcmAssertionSigner.layer))),
    Layer.provideMerge(storageLayers),
  );

  const layer = AgentActivityPublisher.layer.pipe(
    Layer.provideMerge(storageLayers),
    Layer.provide(Layer.merge(apnsDeliveriesLayer, fcmDeliveriesLayer)),
  );

  return { queuedApnsJobs, queuedFcmJobs, layer };
}

describe("AgentActivityPublisher", () => {
  it.effect.each([
    { name: "Android only", ios: null, activityReads: 0 },
    {
      name: "Android and idle iOS",
      ios: { deviceId: "ios", activityToken: null },
      activityReads: 0,
    },
    {
      name: "Android and running iOS",
      ios: { deviceId: "ios", activityToken: "activity-token" },
      activityReads: 1,
    },
  ])("[control:relay-live] reads activity for $name", ({ ios, activityReads }) => {
    const appleDeliveries: Array<{
      readonly deviceId: string;
      readonly activeCount: number | null;
      readonly state: RelayAgentActivityState | null | undefined;
    }> = [];
    let listed = 0;
    const harness = makePublisherHarness({
      onListForUser: () => {
        listed += 1;
      },
      onAppleSendForTarget: (input) => {
        appleDeliveries.push({
          deviceId: input.target.device_id,
          activeCount: input.aggregate?.activeCount ?? null,
          state: input.state,
        });
      },
    });
    return Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const now = "1970-01-01T00:00:00.000Z";
      yield* db.insert(relayEnvironmentLinks).values({
        userId: "dev:julius",
        environmentId: state.environmentId,
        environmentPublicKey: "key",
        endpointHttpBaseUrl: "https://env.example.test/",
        endpointWsBaseUrl: "wss://env.example.test/ws",
        endpointProviderKind: "manual",
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        createdAt: now,
        updatedAt: now,
      });
      yield* db.insert(relayMobileDevices).values([
        {
          userId: "dev:julius",
          deviceId: "android",
          platform: "android",
          iosMajorVersion: null,
          appVersion: "1.0.0",
          pushToken: "fcm-token",
          pushToStartToken: null,
          preferencesJson: enabledPreferences,
          createdAt: now,
          updatedAt: now,
        },
        ...(ios === null
          ? []
          : [
              {
                userId: "dev:julius",
                deviceId: ios.deviceId,
                platform: "ios" as const,
                iosMajorVersion: 18,
                appVersion: "1.0.0",
                pushToken: null,
                pushToStartToken: "start-token",
                preferencesJson: enabledPreferences,
                createdAt: now,
                updatedAt: now,
              },
            ]),
      ]);
      if (ios !== null && ios.activityToken !== null) {
        yield* db.insert(relayLiveActivities).values({
          userId: "dev:julius",
          deviceId: ios.deviceId,
          activityPushToken: ios.activityToken,
          remoteStartedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }

      const publisher = yield* AgentActivityPublisher.AgentActivityPublisher;
      yield* publisher.publish({
        environmentId: state.environmentId,
        environmentPublicKey: "key",
        threadId: state.threadId,
        state,
        proofJti: "publish-1",
      });
      expect(listed).toBe(activityReads);
      yield* publisher.replayForLiveActivityRegistration({
        userId: "dev:julius",
        deviceId: "android",
      });
      expect(harness.queuedFcmJobs).toMatchObject([
        { userId: "dev:julius", deviceId: "android", token: "fcm-token", state },
        {
          userId: "dev:julius",
          deviceId: "android",
          token: "fcm-token",
          state: null,
          replay: true,
        },
      ]);
      expect(appleDeliveries).toEqual(
        ios === null ? [] : [{ deviceId: ios.deviceId, activeCount: activityReads || null, state }],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("replays the latest aggregate when a Live Activity token registers", () => {
    const harness = makePublisherHarness();
    return Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const rows = yield* AgentActivityRows.AgentActivityRows;
      const now = "1970-01-01T00:00:00.000Z";
      yield* db.insert(relayEnvironmentLinks).values({
        userId: "dev:julius",
        environmentId: state.environmentId,
        environmentPublicKey: "environment-public-key",
        endpointHttpBaseUrl: "https://env.example.test/",
        endpointWsBaseUrl: "wss://env.example.test/ws",
        endpointProviderKind: "manual",
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        createdAt: now,
        updatedAt: now,
      });
      yield* rows.write({
        environmentId: state.environmentId,
        environmentPublicKey: "environment-public-key",
        threadId: state.threadId,
        state,
        proofJti: "publish-1",
      });
      yield* db.insert(relayMobileDevices).values([
        {
          userId: "dev:julius",
          deviceId: "device-1",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
          pushToken: null,
          pushToStartToken: null,
          preferencesJson: enabledPreferences,
          createdAt: now,
          updatedAt: now,
        },
        {
          userId: "dev:julius",
          deviceId: "device-2",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
          pushToken: null,
          pushToStartToken: "start-token",
          preferencesJson: enabledPreferences,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      yield* db.insert(relayLiveActivities).values({
        userId: "dev:julius",
        deviceId: "device-1",
        activityPushToken: "activity-token",
        remoteStartedAt: "1970-01-01T00:00:01.000Z",
        createdAt: now,
        updatedAt: now,
      });

      const publisher = yield* AgentActivityPublisher.AgentActivityPublisher;
      const result = yield* publisher.replayForLiveActivityRegistration({
        userId: "dev:julius",
        deviceId: "device-1",
      });

      expect(result).toMatchObject({
        deviceId: "device-1",
        kind: "live_activity_update",
        ok: true,
        queued: true,
      });
      expect(harness.queuedApnsJobs).toHaveLength(1);
      expect(harness.queuedApnsJobs[0]?.payload).toMatchObject({
        kind: "live_activity_update",
        target: { deviceId: "device-1", token: "activity-token" },
        aggregate: {
          activeCount: 1,
          activities: [
            {
              environmentId: state.environmentId,
              threadId: state.threadId,
              status: "Working",
            },
          ],
        },
      });
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    { phase: "waiting_for_input", pushToStartToken: null, body: "Input: Project" },
    { phase: "waiting_for_approval", pushToStartToken: "start-token", body: "Approval: Project" },
  ] as const)(
    "queues $phase notifications for notification-only links and respects link opt-out",
    ({ phase, pushToStartToken, body }) => {
      const publishedState: RelayAgentActivityState = { ...state, phase };
      let listForUserCalls = 0;
      const harness = makePublisherHarness({
        onListForUser: () => {
          listForUserCalls += 1;
        },
      });

      return Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const now = "1970-01-01T00:00:00.000Z";
        yield* db.insert(relayEnvironmentLinks).values({
          userId: "dev:julius",
          environmentId: state.environmentId,
          environmentPublicKey: "environment-public-key",
          endpointHttpBaseUrl: "https://env.example.test/",
          endpointWsBaseUrl: "wss://env.example.test/ws",
          endpointProviderKind: "manual",
          notificationsEnabled: true,
          liveActivitiesEnabled: false,
          createdAt: now,
          updatedAt: now,
        });
        yield* db.insert(relayMobileDevices).values({
          userId: "dev:julius",
          deviceId: "device-1",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
          pushToken: "apns-device-token",
          pushToStartToken,
          preferencesJson: enabledPreferences,
          createdAt: now,
          updatedAt: now,
        });

        const publisher = yield* AgentActivityPublisher.AgentActivityPublisher;
        const publish = (proofJti: string) =>
          publisher.publish({
            environmentId: state.environmentId,
            environmentPublicKey: "environment-public-key",
            threadId: state.threadId,
            state: publishedState,
            proofJti,
          });
        expect((yield* publish("publish-1")).deliveries).toMatchObject([
          { deviceId: "device-1", kind: "push_notification", queued: true },
        ]);
        expect(listForUserCalls).toBe(0);
        expect(harness.queuedApnsJobs.map((job) => job.payload)).toMatchObject([
          { kind: "push_notification", notification: { body, threadId: state.threadId } },
        ]);

        yield* db
          .update(relayEnvironmentLinks)
          .set({ notificationsEnabled: false, liveActivitiesEnabled: true })
          .where(
            and(
              eq(relayEnvironmentLinks.userId, "dev:julius"),
              eq(relayEnvironmentLinks.environmentId, state.environmentId),
            ),
          );
        expect((yield* publish("publish-2")).deliveries).toEqual([]);
        expect(harness.queuedApnsJobs).toHaveLength(1);
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

const storedThreads = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const rows = yield* db
    .select({
      threadId: relayAgentActivityRows.threadId,
      stateJson: relayAgentActivityRows.stateJson,
    })
    .from(relayAgentActivityRows)
    .orderBy(relayAgentActivityRows.threadId);
  return rows.map((row) => `${row.threadId}:${row.stateJson?.phase ?? "deleted"}`);
});

describe("publish proof replay", () => {
  const publishTo = Effect.fnUntraced(function* (
    threadId: string,
    proofJti: string,
    published: Partial<RelayAgentActivityState> | null,
    environmentPublicKey = "environment-public-key",
  ) {
    const publisher = yield* AgentActivityPublisher.AgentActivityPublisher;
    return yield* publisher.publish({
      environmentId: state.environmentId,
      environmentPublicKey,
      threadId,
      state:
        published === null ? null : { ...state, threadId: ThreadId.make(threadId), ...published },
      proofJti,
    });
  });
  const replayed = (threadId: string) => ({
    _tag: "AgentActivityPublishReplayed",
    environmentId: state.environmentId,
    threadId,
  });

  it.effect(
    "[control:r9-relay-publish-once] applies each proof once and delivers nothing for a replay",
    () => {
      const harness = makePublisherHarness();
      return Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const now = "1970-01-01T00:00:00.000Z";
        yield* db.insert(relayEnvironmentLinks).values({
          userId: "dev:julius",
          environmentId: state.environmentId,
          environmentPublicKey: "environment-public-key",
          endpointHttpBaseUrl: "https://env.example.test/",
          endpointWsBaseUrl: "wss://env.example.test/ws",
          endpointProviderKind: "manual",
          notificationsEnabled: true,
          liveActivitiesEnabled: false,
          createdAt: now,
          updatedAt: now,
        });
        yield* db.insert(relayMobileDevices).values({
          userId: "dev:julius",
          deviceId: "device-1",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
          pushToken: "apns-device-token",
          pushToStartToken: null,
          preferencesJson: enabledPreferences,
          createdAt: now,
          updatedAt: now,
        });

        yield* publishTo("thread", "publish-1", { phase: "waiting_for_input" });
        yield* publishTo("thread", "publish-2", { phase: "waiting_for_approval" });
        expect(harness.queuedApnsJobs).toHaveLength(2);

        for (const proofJti of ["publish-1", "publish-2"]) {
          expect(
            yield* Effect.flip(publishTo("thread", proofJti, { phase: "waiting_for_input" })),
          ).toMatchObject(replayed("thread"));
        }
        expect(harness.queuedApnsJobs).toHaveLength(2);
        expect(yield* storedThreads).toEqual(["thread:waiting_for_approval"]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("scopes a proof to its thread and environment key", () =>
    Effect.gen(function* () {
      yield* publishTo("thread-a", "publish-1", { phase: "running" });
      yield* publishTo("thread-b", "publish-1", { phase: "running" });
      yield* publishTo("thread-a", "publish-1", { phase: "completed" }, "other-public-key");
      expect((yield* storedThreads).toSorted()).toEqual([
        "thread-a:completed",
        "thread-a:running",
        "thread-b:running",
      ]);
    }).pipe(Effect.provide(makePublisherHarness().layer)),
  );

  it.effect("does not recreate a deleted thread from a replayed publish", () =>
    Effect.gen(function* () {
      yield* publishTo("thread", "publish-1", { phase: "running" });
      yield* publishTo("thread", "publish-2", null);
      expect(yield* storedThreads).toEqual(["thread:deleted"]);

      expect(
        yield* Effect.flip(publishTo("thread", "publish-1", { phase: "running" })),
      ).toMatchObject(replayed("thread"));
      expect(yield* storedThreads).toEqual(["thread:deleted"]);
    }).pipe(Effect.provide(makePublisherHarness().layer)),
  );

  it.effect("remembers a proof after the row starts a new proof window", () =>
    Effect.gen(function* () {
      yield* publishTo("thread", "publish-1", { phase: "running" });
      yield* TestClock.adjust("599 seconds");
      yield* publishTo("thread", "publish-2", { phase: "waiting_for_input" });
      yield* TestClock.adjust("1 second");
      yield* publishTo("thread", "publish-3", { phase: "completed" });

      expect(
        yield* Effect.flip(publishTo("thread", "publish-2", { phase: "waiting_for_input" })),
      ).toMatchObject(replayed("thread"));
      expect(yield* storedThreads).toEqual(["thread:completed"]);
    }).pipe(Effect.provide(makePublisherHarness().layer)),
  );

  it.effect("prunes finished, deleted and expired threads after their proof window", () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const rows = yield* AgentActivityRows.AgentActivityRows;
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-12-23T12:00:00.000Z").epochMilliseconds);
      const old = "2020-01-01T00:00:00.000Z";
      yield* publishTo("completed", "publish-1", { phase: "completed", updatedAt: old });
      yield* publishTo("deleted", "publish-2", null);
      yield* publishTo("expired", "publish-3", { phase: "running", updatedAt: old });
      yield* publishTo("running", "publish-4", {
        phase: "running",
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      });
      yield* db.insert(relayAgentActivityRows).values({
        environmentId: state.environmentId,
        environmentPublicKey: "environment-public-key",
        threadId: "before-proof-columns",
        stateJson: {
          ...state,
          threadId: ThreadId.make("before-proof-columns"),
          phase: "failed",
          updatedAt: old,
        },
        createdAt: old,
        updatedAt: old,
      });
      const all = ["completed:completed", "deleted:deleted", "expired:running", "running:running"];

      yield* rows.prune;
      expect(yield* storedThreads).toEqual(all);
      yield* TestClock.adjust("20 minutes");
      yield* rows.prune;
      expect(yield* storedThreads).toEqual(all);
      yield* TestClock.adjust("1 second");
      yield* rows.prune;
      expect(yield* storedThreads).toEqual(["deleted:deleted", "running:running"]);
      yield* TestClock.adjust("10 minutes");
      yield* rows.prune;
      expect(yield* storedThreads).toEqual(["running:running"]);
    }).pipe(Effect.provide(makePublisherHarness().layer)),
  );
});

describe("makeAggregateState", () => {
  const hourMs = 60 * 60 * 1_000;

  it("drops expired rows from the aggregate", () => {
    const fresh: RelayAgentActivityState = {
      ...state,
      threadId: "thread-fresh" as RelayAgentActivityState["threadId"],
      updatedAt: "1970-01-01T03:00:00.000Z",
    };
    const aggregate = makeAggregateState({
      activeStates: [state, fresh],
      terminalState: null,
      nowMs: 3 * hourMs,
    });

    expect(aggregate?.activeCount).toBe(1);
    expect(aggregate?.activities).toMatchObject([{ threadId: "thread-fresh" }]);
  });

  it("still reports the terminal state when active rows have expired", () => {
    const terminalState: RelayAgentActivityState = {
      ...state,
      phase: "completed",
      updatedAt: "1970-01-01T03:00:00.000Z",
    };
    const aggregate = makeAggregateState({
      activeStates: [state],
      terminalState,
      nowMs: 3 * hourMs,
    });

    expect(aggregate?.activeCount).toBe(0);
    expect(aggregate?.activities).toMatchObject([{ phase: "completed" }]);
  });

  it("keeps a recently finished thread visible as Done beside active agents", () => {
    const active: RelayAgentActivityState = {
      ...state,
      threadId: "thread-active" as RelayAgentActivityState["threadId"],
      updatedAt: "1970-01-01T00:58:00.000Z",
    };
    const justCompleted: RelayAgentActivityState = {
      ...state,
      threadId: "thread-done" as RelayAgentActivityState["threadId"],
      phase: "completed",
      updatedAt: "1970-01-01T00:59:00.000Z",
    };
    const aggregate = makeAggregateState({
      activeStates: [active, justCompleted],
      terminalState: null,
      nowMs: hourMs,
    });

    expect(aggregate?.activeCount).toBe(1);
    expect(aggregate?.subtitle).toBe("Agent work in progress");
    expect(aggregate?.activities).toMatchObject([
      { threadId: "thread-active", phase: "running" },
      { threadId: "thread-done", phase: "completed", status: "Done" },
    ]);
    expect(aggregate?.updatedAt).toBe("1970-01-01T00:59:00.000Z");
  });

  it("keeps showing recently finished work when nothing is active", () => {
    const lingeringCompleted: RelayAgentActivityState = {
      ...state,
      phase: "completed",
      updatedAt: "1970-01-01T00:59:00.000Z",
    };
    const aggregate = makeAggregateState({
      activeStates: [lingeringCompleted],
      terminalState: null,
      nowMs: hourMs,
    });

    expect(aggregate).toMatchObject({
      activeCount: 0,
      subtitle: "Agent work completed",
      activities: [{ phase: "completed", status: "Done" }],
    });
    expect(
      makeAggregateState({
        activeStates: [{ ...lingeringCompleted, updatedAt: "1970-01-01T00:44:00.000Z" }],
        terminalState: null,
        nowMs: hourMs,
      }),
    ).toBeNull();
  });
});
