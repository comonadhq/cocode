import { createCommandPermissions } from "./commandPermissions.ts";
import { RpcPermissionGuard } from "../rpc/client.ts";
import { vi } from "vite-plus/test";
import {
  EnvironmentId,
  AuthSourceControlWriteScope,
  IssueTrackerKind,
  ProjectId,
  PullRequestOperationError,
  SourceControlProviderKind,
  WS_METHODS,
  type AuthSessionState,
  type PullRequestListInput,
  type PullRequestListEntry,
  type PullRequestStack,
  type PullRequestRefreshEvent,
  type PullRequestRefreshSignal,
} from "@cocode/contracts";
import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { createIssueEnvironmentAtoms } from "./issues.ts";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  SshConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { SshConnectionProfile, type ConnectionCatalogEntry } from "../connection/catalog.ts";
import * as ConnectionProfileStore from "../connection/profileStore.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  advanceScopedPullRequestRefreshState,
  appendPullRequestRefreshLog,
  applyPullRequestSummaryEdits,
  createLinkedPullRequestSummaryAtomFamily,
  createPullRequestEnvironmentAtoms,
  createPullRequestStackAtomFamily,
  editHeldPullRequestListEntries,
  EMPTY_PULL_REQUEST_REFRESH_LOG,
  heldPullRequestListEntriesAtom,
  pullRequestPendingEditsAtom,
  pullRequestPendingEditsFor,
  pullRequestRefreshMatchesList,
  pullRequestRefreshMatchesListStats,
  pullRequestRefreshMatchesRef,
  pullRequestRefreshMatchesStack,
} from "./pullRequests.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import { executeAtomQuery, queryPersistenceKey } from "./runtime.ts";
import { EnvironmentQueryStore } from "./queryPersistence.ts";
import { createPullRequestRouter } from "./pullRequestRouting.ts";
import { PullRequestRoutingPermissions } from "../connection/pullRequestRoutingPermissions.ts";

const trustedRouting = {
  get: () => Effect.succeed("read-write" as const),
  changes: Stream.empty,
  set: () => Effect.void,
  forget: () => Effect.void,
};

class MutationRefused extends Schema.TaggedError<MutationRefused>()("MutationRefused", {}) {}

it.effect.each([
  "prefers the local environment with the same github account",
  "falls back before mutation when the local account differs",
  "never retries an ambiguous mutation failure",
  "returns a fast local source read without checking alternate identities",
  "keeps single-environment requests free of identity lookups",
  "keeps a local origin ahead of another local environment",
  "keeps mutations on an old origin server without retrying them",
  "skips an old alternate server before dispatching a mutation",
  "keeps approval on the origin when the alternate cannot verify the reviewer",
  "routes approval with the displayed reviewer and revision to a capable alternate",
  "returns a successful mutation when source invalidation stalls",
  "does not dispatch after routing permission is revoked during the probe",
  "keeps mutations on the origin when the alternate is disabled",
  "does not dispatch after the alternate is disabled during the probe",
  "preserves a local source account rejection when alternate accounts differ",
] as const)("%s", (scenario) =>
  Effect.gen(function* () {
    const stalls = scenario === "returns a successful mutation when source invalidation stalls";
    const invalidationStalled = yield* Deferred.make<void>();
    const calls: string[] = [];
    const inputs: unknown[] = [];
    let trusted = true;
    let disableAlternate = Effect.void;
    const switchedAccount =
      scenario === "preserves a local source account rejection when alternate accounts differ";
    const mismatch =
      scenario === "falls back before mutation when the local account differs" || switchedAccount;
    const ambiguous = scenario === "never retries an ambiguous mutation failure";
    const reading =
      scenario === "returns a fast local source read without checking alternate identities";
    const single = scenario === "keeps single-environment requests free of identity lookups";
    const localOrigin =
      scenario === "keeps a local origin ahead of another local environment" ||
      switchedAccount ||
      reading;
    const oldOrigin = scenario === "keeps mutations on an old origin server without retrying them";
    const oldAlternate = scenario === "skips an old alternate server before dispatching a mutation";
    const oldReviewer =
      scenario === "keeps approval on the origin when the alternate cannot verify the reviewer";
    const approving =
      oldReviewer ||
      scenario ===
        "routes approval with the displayed reviewer and revision to a capable alternate";
    const failure = new PullRequestOperationError({
      operation: switchedAccount ? "routeIdentity" : "runAction",
      detail: "connection lost after dispatch",
    });
    const clientFor = (local: boolean) => {
      const name = local ? "local" : "origin";
      return {
        [WS_METHODS.serverGetConfig]: () =>
          Effect.succeed({
            environment: {
              capabilities: local && oldReviewer ? {} : { pullRequestReviewViewer: true },
            },
          }),
        [WS_METHODS.pullRequestsSubmitReview]: (input: unknown) =>
          Effect.sync(() => {
            calls.push(`${name}:mutation`);
            inputs.push(input);
          }),
        [local ? WS_METHODS.pullRequestsRoutingIdentity : WS_METHODS.pullRequestsRouting]: (
          input: unknown,
        ) =>
          Effect.gen(function* () {
            if (local) expect(input).toEqual({ host: "github.com" });
            calls.push(`${name}:identity`);
            if (
              local &&
              scenario === "does not dispatch after the alternate is disabled during the probe"
            )
              yield* disableAlternate;
            if (
              local &&
              scenario === "does not dispatch after routing permission is revoked during the probe"
            )
              trusted = false;
            if ((!local && oldOrigin) || (local && oldAlternate)) {
              return yield* Effect.die(`Unknown request tag: ${WS_METHODS.pullRequestsRouting}`);
            }
            return {
              host: "github.com",
              provider: "github",
              viewer: "maria-rcks",
              accountId: local && mismatch ? "456" : "123",
            };
          }),
        [WS_METHODS.pullRequestsRunAction]: (input: unknown) =>
          Effect.gen(function* () {
            calls.push(`${name}:mutation`);
            inputs.push(input);
            if (
              !local &&
              switchedAccount &&
              (input as { expectedAccountId?: string }).expectedAccountId === "123"
            )
              return yield* failure;
            if (local && ambiguous) return yield* failure;
          }),
        [WS_METHODS.pullRequestsSummary]: (input: { allowStale?: boolean }) =>
          Effect.gen(function* () {
            calls.push(`${name}:read`);
            expect(input.allowStale).toBe(false);
            if (local) return yield* failure;
            return null;
          }),
        [WS_METHODS.pullRequestsInvalidate]: () =>
          Effect.gen(function* () {
            calls.push(`${name}:invalidate`);
            if (!local && stalls) {
              yield* Deferred.succeed(invalidationStalled, undefined);
              return yield* Effect.never;
            }
          }),
      } as unknown as WsRpcProtocolClient;
    };
    const { environmentRegistry, supervisor } = yield* makeTestRuntime(
      clientFor(false),
      single ? undefined : clientFor(true),
      localOrigin,
    );
    disableAlternate = SubscriptionRef.update(
      environmentRegistry.entries,
      (entries) =>
        new Map(
          [...entries].map(([id, entry]) => [
            id,
            id === TARGET.environmentId ? entry : { ...entry, enabled: false },
          ]),
        ),
    );
    const disabled = scenario === "keeps mutations on the origin when the alternate is disabled";
    const disabledDuringProbe =
      scenario === "does not dispatch after the alternate is disabled during the probe";
    if (disabled) yield* disableAlternate;
    const input = {
      projectId: ProjectId.make("project-1"),
      host: "github.com",
      repository: "acme/web",
      number: 7,
      action: "merge" as const,
    };
    const route = createPullRequestRouter();
    const review = {
      projectId: input.projectId,
      host: input.host,
      repository: input.repository,
      number: input.number,
      expectedViewer: "maria-rcks",
      expectedHeadSha: "0a1b2c3",
      verdict: "approve",
      body: "",
      comments: [],
    } as const;
    const routed = (
      approving
        ? route(WS_METHODS.pullRequestsSubmitReview, review)
        : reading
          ? route(WS_METHODS.pullRequestsSummary, input)
          : route(WS_METHODS.pullRequestsRunAction, input)
    ).pipe(
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
      Effect.provideService(PullRequestRoutingPermissions, {
        ...trustedRouting,
        get: () => Effect.succeed(trusted ? "read-write" : "off"),
      }),
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.result,
    );
    const result = stalls
      ? yield* Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(routed);
          yield* Deferred.await(invalidationStalled);
          yield* TestClock.adjust("1 second");
          return yield* Fiber.join(fiber);
        })
      : yield* routed;

    if (approving) {
      expect(result._tag).toBe("Success");
      expect(calls.filter((call) => call.endsWith(":mutation"))).toEqual([
        oldReviewer ? "origin:mutation" : "local:mutation",
      ]);
      expect(inputs).toEqual([oldReviewer ? review : { ...review, expectedAccountId: "123" }]);
    } else if (switchedAccount) {
      expect(result).toMatchObject({ _tag: "Failure", failure });
      expect(calls.filter((call) => call.endsWith(":mutation"))).toEqual(["origin:mutation"]);
      expect(inputs).toEqual([{ ...input, expectedAccountId: "123" }]);
    } else if (ambiguous) {
      expect(result).toMatchObject({ _tag: "Failure", failure });
      expect(calls.filter((call) => call.endsWith(":mutation"))).toEqual(["local:mutation"]);
    } else {
      expect(result._tag).toBe("Success");
      if (single || disabled) {
        expect(calls.filter((call) => !call.endsWith(":invalidate"))).toEqual(["origin:mutation"]);
      } else if (reading) expect(calls).toEqual(["origin:read"]);
      else if (
        mismatch ||
        localOrigin ||
        oldOrigin ||
        oldAlternate ||
        !trusted ||
        disabledDuringProbe
      )
        expect(calls.filter((call) => call.endsWith(":mutation"))).toEqual(["origin:mutation"]);
      else {
        expect(calls.filter((call) => call.endsWith(":mutation"))).toEqual(["local:mutation"]);
        expect(calls).toContain("origin:invalidate");
        expect(inputs).toEqual([{ ...input, expectedAccountId: "123" }]);
      }
    }
  }),
);

it.effect.each([
  { probe: "origin", cancelled: "first" },
  { probe: "origin", cancelled: "waiter" },
  { probe: "alternate", cancelled: "first" },
  { probe: "alternate", cancelled: "waiter" },
] as const)(
  "preserves a shared $probe probe's other reader when the $cancelled cancels",
  ({ probe, cancelled }) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let probes = 0;
      const clientFor = (local: boolean) =>
        ({
          [local ? WS_METHODS.pullRequestsRoutingIdentity : WS_METHODS.pullRequestsRouting]: () =>
            Effect.gen(function* () {
              if (local === (probe === "alternate")) {
                probes++;
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
              }
              return {
                host: "github.com",
                provider: "github",
                viewer: "maria",
                accountId: "123",
              };
            }),
          [WS_METHODS.pullRequestsSummary]: () => Effect.succeed(null),
        }) as unknown as WsRpcProtocolClient;
      const { environmentRegistry, supervisor } = yield* makeTestRuntime(
        clientFor(false),
        clientFor(true),
      );
      const read = () =>
        createPullRequestRouter()(WS_METHODS.pullRequestsSummary, {
          projectId: ProjectId.make("project-1"),
          repository: "acme/web",
          number: 7,
        }).pipe(
          Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.provideService(PullRequestRoutingPermissions, trustedRouting),
        );
      const first = yield* read().pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const waiter = yield* read().pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(cancelled === "first" ? first : waiter);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(cancelled === "first" ? waiter : first)).toBeNull();
      expect(probes).toBe(cancelled === "first" ? 2 : 1);
      yield* read();
      expect(probes).toBe(cancelled === "first" ? 3 : 2);
    }),
);

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client: {
      ...client,
      [WS_METHODS.pullRequestsInvalidate]:
        client[WS_METHODS.pullRequestsInvalidate] ?? (() => Effect.void),
    },
    initialConfig: client[WS_METHODS.serverGetConfig]?.({}).pipe(Effect.orDie) ?? Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeTestRuntime = Effect.fn("makeTestRuntime")(function* (
  client: WsRpcProtocolClient,
  localClient?: WsRpcProtocolClient,
  localOrigin = false,
  onAnswer: Parameters<typeof createPullRequestEnvironmentAtoms>[1] = {},
  queryStore: typeof EnvironmentQueryStore.Service = null,
  routingPermissions?: typeof PullRequestRoutingPermissions.Service,
) {
  const originTarget = localOrigin
    ? new PrimaryConnectionTarget({
        ...TARGET,
        httpBaseUrl: "http://localhost:3774",
        wsBaseUrl: "ws://localhost:3774",
      })
    : TARGET;
  const connectionState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: originTarget,
    state: yield* SubscriptionRef.make(connectionState),
    session: yield* SubscriptionRef.make(Option.some(session(client))),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const localTarget = new PrimaryConnectionTarget({
    environmentId: EnvironmentId.make("local-environment"),
    label: "Local environment",
    httpBaseUrl: "http://localhost:3773",
    wsBaseUrl: "ws://localhost:3773",
  });
  const localSupervisor = {
    ...supervisor,
    target: localTarget,
    session: yield* SubscriptionRef.make(Option.some(session(localClient ?? client))),
  };
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
      new Map([
        [
          originTarget.environmentId,
          { target: originTarget, profile: Option.none(), enabled: true },
        ],
        ...(localClient === undefined
          ? []
          : [
              [
                localTarget.environmentId,
                { target: localTarget, profile: Option.none(), enabled: true },
              ] as const,
            ]),
      ]),
    ),
    run: (environmentId, effect) =>
      Effect.provideService(
        effect,
        EnvironmentSupervisor.EnvironmentSupervisor,
        environmentId === localTarget.environmentId ? localSupervisor : supervisor,
      ),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(
        PullRequestDiffLoader.PullRequestDiffLoader,
        PullRequestDiffLoader.PullRequestDiffLoader.of({ load: () => Effect.die("unused") }),
      ),
      Layer.succeed(EnvironmentQueryStore, queryStore),
      ...(routingPermissions === undefined
        ? []
        : [Layer.succeed(PullRequestRoutingPermissions, routingPermissions)]),
    ),
  );
  const atoms = createPullRequestEnvironmentAtoms(runtime, onAnswer);
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  return { runtime, atoms, registry, environmentRegistry, supervisor, localSupervisor };
});

it.effect.each([
  "default",
  "origin-off",
  "destination-off",
  "read-only",
  "destination-disabled",
  "destination-unsupported",
] as const)(
  "preserves source requests when routing to another environment is blocked by %s",
  (permission) =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const failure = new PullRequestOperationError({
        operation: "summary",
        detail: "source failed",
      });
      const client = {
        [WS_METHODS.pullRequestsSummary]: (input: { allowStale?: boolean }) =>
          Effect.suspend(() => {
            calls.push("source-read");
            expect(input.allowStale).toBeUndefined();
            return Effect.fail(failure);
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.sync(() => {
            calls.push("source-write");
          }),
      } as unknown as WsRpcProtocolClient;
      const alternate = {
        [WS_METHODS.pullRequestsRoutingIdentity]: () =>
          Effect.die("untrusted environment was contacted"),
      } as unknown as WsRpcProtocolClient;
      const { environmentRegistry, supervisor, localSupervisor } = yield* makeTestRuntime(
        client,
        alternate,
      );
      if (permission === "destination-disabled" || permission === "destination-unsupported") {
        yield* SubscriptionRef.update(
          environmentRegistry.entries,
          (entries) =>
            new Map(
              [...entries].map(([id, entry]) => [
                id,
                id === TARGET.environmentId
                  ? entry
                  : {
                      ...entry,
                      enabled: permission !== "destination-disabled",
                      ...(permission === "destination-unsupported"
                        ? { unsupportedReason: "Protocol version mismatch" }
                        : {}),
                    },
              ]),
            ),
        );
        yield* SubscriptionRef.set(localSupervisor.session, Option.none());
      }
      const ref = {
        projectId: ProjectId.make("project-1"),
        repository: "private/repo",
        number: 7,
      };
      const request = Effect.gen(function* () {
        const route = createPullRequestRouter();
        if (permission !== "read-only")
          yield* route(WS_METHODS.pullRequestsSummary, ref).pipe(Effect.flip);
        yield* route(WS_METHODS.pullRequestsRunAction, { ...ref, action: "merge" });
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
      );
      yield* permission === "default"
        ? request
        : request.pipe(
            Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
            Effect.provideService(PullRequestRoutingPermissions, {
              ...trustedRouting,
              get: (entry) =>
                Effect.succeed(
                  permission === "read-only"
                    ? "read"
                    : permission === "destination-disabled" ||
                        permission === "destination-unsupported"
                      ? "read-write"
                      : (entry.target.environmentId === TARGET.environmentId) ===
                          (permission === "origin-off")
                        ? "off"
                        : "read-write",
                ),
            }),
          );
      expect(calls).toEqual(
        permission === "read-only" ? ["source-write"] : ["source-read", "source-write"],
      );
    }),
);

it.effect.each(
  (["origin", "destination"] as const).flatMap((side) =>
    (["matching", "changed", "missing", "unavailable", "failed"] as const).map((stored) => ({
      side,
      stored,
    })),
  ),
)("checks the current $side SSH profile before routing with $stored storage", ({ side, stored }) =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const identity = {
      host: "github.com",
      provider: "github",
      viewer: "maria",
      accountId: "123",
    };
    const client = {
      [WS_METHODS.pullRequestsRouting]: () =>
        Effect.sync(() => {
          calls.push("source-probe");
          return identity;
        }),
      [WS_METHODS.pullRequestsRunAction]: (input: { expectedAccountId?: string }) =>
        Effect.gen(function* () {
          if (input.expectedAccountId !== undefined) {
            return yield* new PullRequestOperationError({
              operation: "routeIdentity",
              detail: "Source guard refused.",
            });
          }
          calls.push("source-write");
        }),
      [WS_METHODS.pullRequestsInvalidate]: () => Effect.void,
    } as unknown as WsRpcProtocolClient;
    const alternate = {
      [WS_METHODS.pullRequestsRoutingIdentity]: () =>
        Effect.sync(() => {
          calls.push("alternate-probe");
          return identity;
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.sync(() => {
          calls.push("alternate-write");
        }),
      [WS_METHODS.pullRequestsInvalidate]: () => Effect.void,
    } as unknown as WsRpcProtocolClient;
    const { environmentRegistry, supervisor } = yield* makeTestRuntime(client, alternate);
    const environmentId =
      side === "origin" ? TARGET.environmentId : EnvironmentId.make("local-environment");
    const profile = new SshConnectionProfile({
      connectionId: "ssh-1",
      environmentId,
      label: "SSH",
      target: { alias: "work", hostname: "work.example.test", username: "maria", port: 22 },
    });
    yield* SubscriptionRef.update(environmentRegistry.entries, (entries) =>
      new Map(entries).set(environmentId, {
        target: new SshConnectionTarget({
          environmentId,
          connectionId: profile.connectionId,
          label: "SSH",
        }),
        profile: Option.some(profile),
        enabled: true,
      }),
    );
    const read = Effect.suspend(() =>
      stored === "failed"
        ? Effect.fail(
            new ConnectionTransientError({
              reason: "remote-unavailable",
              detail: "Profile storage unavailable.",
            }),
          )
        : Effect.succeed(
            stored === "missing"
              ? Option.none()
              : Option.some(
                  stored === "changed"
                    ? new SshConnectionProfile({
                        ...profile,
                        target: { ...profile.target, hostname: "replacement.example.test" },
                      })
                    : profile,
                ),
          ),
    );
    const route = createPullRequestRouter()(WS_METHODS.pullRequestsRunAction, {
      projectId: ProjectId.make("project-1"),
      repository: "private/repo",
      number: 7,
      action: "merge",
    }).pipe(
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.provideService(PullRequestRoutingPermissions, trustedRouting),
      Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
    );
    yield* stored === "unavailable"
      ? route
      : route.pipe(
          Effect.provideService(ConnectionProfileStore.ConnectionProfileStore, {
            get: () => read,
            put: () => Effect.die("unused"),
            remove: () => Effect.die("unused"),
          }),
        );
    expect(calls).toEqual(
      stored === "matching"
        ? ["source-probe", "alternate-probe", "alternate-write"]
        : ["source-write"],
    );
  }),
);

it.effect.each([undefined, true, false])(
  "keeps source workspace metadata and reports draft %s when an alternate answers a detail read",
  (isDraft) =>
    Effect.gen(function* () {
      const noted = yield* Deferred.make<unknown>();
      const clientFor = (local: boolean) =>
        ({
          [local ? WS_METHODS.pullRequestsRoutingIdentity : WS_METHODS.pullRequestsRouting]: () =>
            Effect.succeed({
              host: "github.com",
              provider: "github",
              viewer: "maria-rcks",
              accountId: "123",
              projectTitle: local ? "local project" : "source project",
              workspaceRoot: local ? "/Users/local/repo" : "/srv/source/repo",
            }),
          [WS_METHODS.pullRequestsDetail]: () =>
            local
              ? Effect.succeed({
                  projectId: "local-project",
                  projectTitle: "local project",
                  workspaceRoot: "/Users/local/repo",
                  title: "github title",
                  state: "closed",
                  ...(isDraft === undefined ? {} : { isDraft }),
                  updatedAt: "2026-10-10T01:52:36Z",
                })
              : Effect.never,
          [WS_METHODS.pullRequestsReportState]: (input: unknown) =>
            Deferred.succeed(noted, input).pipe(Effect.asVoid),
        }) as unknown as WsRpcProtocolClient;
      const { environmentRegistry, supervisor } = yield* makeTestRuntime(
        clientFor(false),
        clientFor(true),
      );
      const result = yield* createPullRequestRouter()(WS_METHODS.pullRequestsDetail, {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 7,
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        Effect.provideService(PullRequestRoutingPermissions, trustedRouting),
        Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(result).toEqual({
        projectId: "project-1",
        projectTitle: "source project",
        workspaceRoot: "/srv/source/repo",
        title: "github title",
        state: "closed",
        ...(isDraft === undefined ? {} : { isDraft }),
        updatedAt: "2026-10-10T01:52:36Z",
      });
      expect(yield* Deferred.await(noted)).toEqual({
        reference: { projectId: "project-1", repository: "acme/web", number: 7 },
        state: "closed",
        ...(isDraft === undefined ? {} : { isDraft }),
      });
    }),
);

it.effect(
  "refreshes identity before writes and invalidates prior readers across router instances",
  () =>
    Effect.gen(function* () {
      let originAccountId = "123";
      const mutations: { environment: string; expectedAccountId: string }[] = [];
      const invalidations: { environment: string; input: unknown }[] = [];
      const identities: string[] = [];
      const clientFor = (local: boolean) => {
        const environment = local ? "local" : "origin";
        return {
          [local ? WS_METHODS.pullRequestsRoutingIdentity : WS_METHODS.pullRequestsRouting]: () =>
            Effect.sync(() => {
              identities.push(environment);
              return {
                host: "github.com",
                provider: "github",
                viewer: "maria-rcks",
                accountId: local ? "123" : originAccountId,
              };
            }),
          [WS_METHODS.pullRequestsSummary]: () => (local ? Effect.succeed(null) : Effect.never),
          [WS_METHODS.pullRequestsRunAction]: (input: { expectedAccountId: string }) =>
            Effect.sync(() => {
              mutations.push({ environment, expectedAccountId: input.expectedAccountId });
            }),
          [WS_METHODS.pullRequestsInvalidate]: (input: unknown) =>
            Effect.sync(() => {
              invalidations.push({ environment, input });
            }),
        } as unknown as WsRpcProtocolClient;
      };
      const { environmentRegistry, supervisor } = yield* makeTestRuntime(
        clientFor(false),
        clientFor(true),
      );
      const reference = {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 7,
      };
      const hostedReference = { ...reference, host: "github.com", allowStale: false };
      const route = createPullRequestRouter();
      yield* Effect.gen(function* () {
        yield* route(WS_METHODS.pullRequestsSummary, reference);
        originAccountId = "456";
        yield* route(WS_METHODS.pullRequestsRunAction, { ...reference, action: "merge" });

        expect(identities.filter((environment) => environment === "origin")).toHaveLength(2);
        expect(mutations).toEqual([{ environment: "origin", expectedAccountId: "456" }]);
        expect(invalidations).toEqual(
          expect.arrayContaining([
            { environment: "origin", input: { reference: expect.objectContaining(reference) } },
            { environment: "origin", input: { reference: hostedReference } },
            { environment: "local", input: { reference: hostedReference } },
            { environment: "origin", input: {} },
            { environment: "local", input: {} },
          ]),
        );

        invalidations.length = 0;
        const refresh = createPullRequestRouter();
        yield* refresh(WS_METHODS.pullRequestsInvalidate, { reference });
        expect(invalidations).toContainEqual({
          environment: "local",
          input: { reference: hostedReference },
        });

        invalidations.length = 0;
        yield* refresh(WS_METHODS.pullRequestsInvalidate, {});
        expect(invalidations).toContainEqual({ environment: "local", input: {} });
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        Effect.provideService(PullRequestRoutingPermissions, trustedRouting),
        Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
    }),
);

it.effect.each(["closed", "draft", "permission", "stack", "method", "queued"] as const)(
  "rejects an unsafe quick merge with %s and keeps later actions running",
  (reason) =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const client = {
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.succeed({
            state: reason === "closed" ? "closed" : "open",
            isDraft: reason === "draft",
            ...(reason === "queued"
              ? { mergeQueue: { id: "Q", state: "queued", position: 1 } }
              : {}),
            capabilities: { actions: ["merge"], stackActions: true },
            viewerPermissions: { actions: reason === "permission" ? [] : ["merge"] },
          }),
        [WS_METHODS.pullRequestsStack]: () => Effect.succeed(reason === "stack" ? {} : null),
        [WS_METHODS.pullRequestsRunAction]: (input: { action: string }) =>
          Effect.sync(() => calls.push(input.action)),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
      };
      const merge = yield* Effect.forkChild(
        Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: {
              ...target.input,
              action: "merge",
              resolveMergeMethod: () => {
                if (reason === "method") throw new Error("No merge method is available.");
                return "squash";
              },
            },
          }),
        ),
        { startImmediately: true },
      );
      const close = yield* Effect.forkChild(
        Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...target.input, action: "close" },
          }),
        ),
        { startImmediately: true },
      );
      const results = yield* Fiber.joinAll([merge, close]);
      expect(results.map((result) => result._tag)).toEqual(["Failure", "Success"]);
      expect(calls).toEqual(["close"]);
    }),
);

it.effect("pins a quick merge to the head it judged mergeable unless the caller showed one", () =>
  Effect.gen(function* () {
    const pinned: Array<string | undefined> = [];
    const client = {
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.succeed({
          state: "open",
          isDraft: false,
          headSha: "checked-head",
          capabilities: { actions: ["merge"] },
          viewerPermissions: { actions: ["merge"] },
        }),
      [WS_METHODS.pullRequestsRunAction]: (input: { expectedHeadSha?: string }) =>
        Effect.sync(() => void pinned.push(input.expectedHeadSha)),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const input = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/web",
      number: 1,
      action: "merge" as const,
      resolveMergeMethod: () => "squash" as const,
    };
    for (const shown of [{}, { expectedHeadSha: "shown-head" }]) {
      yield* atoms.runAction.run(registry, {
        environmentId: TARGET.environmentId,
        input: { ...input, ...shown },
      });
    }
    expect(pinned).toEqual(["checked-head", "shown-head"]);
  }),
);

const actionReference = {
  projectId: ProjectId.make("project-1"),
  host: "github.example.com",
  repository: "acme/web",
  number: 1,
};
const actionReply = {
  ...actionReference,
  provider: "github",
  title: "Ship it",
  url: "https://github.example.com/acme/web/pull/1",
  headBranch: "feature",
  baseBranch: "main",
  state: "merged" as const,
  isDraft: false,
  updatedAt: "2026-10-27T10:00:00Z",
  observedAt: 200,
};

const actionListEntry: PullRequestListEntry = {
  ...actionReply,
  provider: SourceControlProviderKind.make("github"),
  projectTitle: "Web",
  state: "open",
  author: null,
  mergeability: "unknown",
  additions: 0,
  deletions: 0,
  createdAt: actionReply.updatedAt,
  viewerReviewRequested: false,
  labels: [],
};

function actionReplyClient(overrides: Record<string, unknown> = {}) {
  return {
    [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
    [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed(actionReply),
    ...overrides,
  } as unknown as WsRpcProtocolClient;
}

it.effect("[control:sync-fix-53046-list] patches readers and filtered lists without reads", () =>
  Effect.gen(function* () {
    const reads: string[] = [];
    const open = { ...actionReference, state: "open", isDraft: true, observedAt: 100 };
    const read = (name: string) => () =>
      Effect.sync(() => {
        reads.push(name);
        return open;
      });
    const replies: unknown[] = [];
    const listAnswers: unknown[] = [];
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: read("detail"),
      [WS_METHODS.pullRequestsPreview]: read("preview"),
      [WS_METHODS.pullRequestsSummary]: read("summary"),
      [WS_METHODS.pullRequestsList]: (input: { readonly state: string }) =>
        Effect.sync(() => {
          reads.push(`list:${input.state}`);
          return {
            entries: input.state === "merged" ? [] : [open],
            viewers: {},
            providers: [],
            errors: [],
            truncated: false,
            nextCursors: {},
          };
        }),
    });
    const saved = new Map<string, string>();
    const { atoms, registry, runtime } = yield* makeTestRuntime(
      client,
      undefined,
      false,
      {
        actionReply: (target, reply) => Effect.sync(() => replies.push({ target, reply })),
        list: (_target, value) => Effect.sync(() => listAnswers.push(value.entries)),
      },
      {
        load: (_environmentId, key) => Effect.sync(() => Option.fromUndefinedOr(saved.get(key))),
        save: (_environmentId, key, payload) => Effect.sync(() => void saved.set(key, payload)),
      },
    );
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const list = (input: PullRequestListInput) =>
      atoms.list({ environmentId: target.environmentId, input });
    const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
      atoms.detail(target),
      atoms.preview(target),
      createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target),
    ];
    const all = list({ state: "all" });
    const openDrafts = list({ state: "open", filters: { draft: "only" } });
    const merged = list({ state: "merged" });
    const literal = list({ state: "all", query: "draft:true" });
    for (const atom of [...readers, all, openDrafts, merged, literal]) {
      registry.mount(atom);
      yield* Effect.promise(() => executeAtomQuery(registry, atom));
    }
    reads.length = 0;

    const answer = yield* Effect.exit(
      atoms.runAction.run(registry, { ...target, input: { ...target.input, action: "merge" } }),
    );

    expect(answer).toMatchObject({ _tag: "Success", value: actionReply });
    for (const atom of readers) {
      expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject({
        state: "merged",
        isDraft: false,
        title: "Ship it",
      });
    }
    expect(Option.getOrThrow(AsyncResult.value(registry.get(all))).entries).toMatchObject([
      { state: "merged", isDraft: false, observedAt: 100 },
    ]);
    expect(Option.getOrThrow(AsyncResult.value(registry.get(openDrafts))).entries).toEqual([]);
    expect(Option.getOrThrow(AsyncResult.value(registry.get(literal))).entries).toMatchObject([
      { state: "merged", isDraft: false },
    ]);
    expect(replies).toEqual([{ target, reply: actionReply }]);
    const summaryKey = queryPersistenceKey(
      "environment-data:pull-requests:linked-summary",
      actionReference,
    );
    expect(JSON.parse(saved.get(summaryKey) ?? "null")).toMatchObject({ state: "merged" });
    expect(listAnswers).toContainEqual([expect.objectContaining({ state: "merged" })]);
    yield* AtomRegistry.getResult(registry, merged, { suspendOnWaiting: true });
    expect(reads).toEqual(["list:merged"]);
  }),
);

it.effect("keeps an action's reply when a refresh started before the action answers late", () =>
  Effect.gen(function* () {
    let state: "open" | "merged" = "open";
    let reads = 0;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const settled = yield* Deferred.make<void>();
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.gen(function* () {
          reads++;
          const snapshot = { ...actionReference, state, isDraft: false, observedAt: 100 };
          if (reads === 2) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release).pipe(
              Effect.onExit(() => Deferred.succeed(settled, undefined)),
            );
          }
          return snapshot;
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.sync(() => {
          state = "merged";
          return actionReply;
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const detail = atoms.detail(target);
    registry.mount(detail);
    yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
    registry.refresh(detail);
    yield* Deferred.await(started);

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "merge" },
      }),
    );
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(settled);

    expect(
      (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).state,
    ).toBe("merged");
    expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("merged");
  }),
);

it.effect("shares one refresh stream between independently created pull request readers", () =>
  Effect.gen(function* () {
    const revision = yield* SubscriptionRef.make(0);
    let subscriptions = 0;
    let title = "Original title";
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
        Stream.unwrap(
          Effect.sync(() => {
            subscriptions++;
            return SubscriptionRef.changes(revision);
          }),
        ),
      [WS_METHODS.pullRequestsSummary]: () => Effect.sync(() => ({ title, state: "open" })),
      [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => ({ title, state: "open" })),
    } as unknown as WsRpcProtocolClient;
    const { runtime, atoms, registry } = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
    };
    const summary = createLinkedPullRequestSummaryAtomFamily(runtime)(target);
    const detail = atoms.detail(target);
    for (const atom of [summary, detail]) {
      const unmount = registry.mount(atom);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      expect((yield* AtomRegistry.getResult(registry, atom)).title).toBe(title);
    }
    yield* AtomRegistry.getResult(
      registry,
      atoms.refreshes({ environmentId: target.environmentId, input: {} }),
    );
    expect(subscriptions).toBe(1);

    const changed = [summary, detail].map((atom) => {
      const ready = Latch.makeUnsafe();
      const stop = registry.subscribe(atom, (result) => {
        if (AsyncResult.isSuccess(result) && result.value.title === "Updated title") {
          ready.openUnsafe();
        }
      });
      return { ready, stop };
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => changed.forEach(({ stop }) => stop())));
    title = "Updated title";
    yield* SubscriptionRef.update(revision, (value) => value + 1);
    for (const { ready } of changed) yield* ready.await;
    expect(subscriptions).toBe(1);
  }),
);

it.effect("shares close, reopen, and merge with an untouched client's mounted PR readers", () =>
  Effect.gen(function* () {
    const revision = yield* SubscriptionRef.make(0);
    let state: "open" | "closed" | "merged" = "open";
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => SubscriptionRef.changes(revision),
      [WS_METHODS.pullRequestsSummary]: () => Effect.sync(() => ({ state })),
      [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => ({ state })),
      [WS_METHODS.pullRequestsList]: () => Effect.sync(() => ({ entries: [{ number: 1, state }] })),
      [WS_METHODS.pullRequestsRunAction]: (input: {
        readonly action: "close" | "reopen" | "merge";
      }) =>
        Effect.gen(function* () {
          state =
            input.action === "close" ? "closed" : input.action === "merge" ? "merged" : "open";
          yield* SubscriptionRef.update(revision, (value) => value + 1);
        }),
    } as unknown as WsRpcProtocolClient;
    const writer = yield* makeTestRuntime(client);
    const reader = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: {
        projectId: ProjectId.make("project-1"),
        host: "github.example.com",
        repository: "acme/web",
        number: 1,
      },
    };
    const detail = reader.atoms.detail(target);
    const summary = createLinkedPullRequestSummaryAtomFamily(
      reader.runtime,
      reader.atoms.refreshes,
    )(target);
    const list = reader.atoms.list({
      environmentId: TARGET.environmentId,
      input: { state: "all" },
    });
    const unmountDetail = reader.registry.mount(detail);
    const unmountSummary = reader.registry.mount(summary);
    const unmountList = reader.registry.mount(list);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unmountDetail();
        unmountSummary();
        unmountList();
      }),
    );
    expect((yield* AtomRegistry.getResult(reader.registry, detail)).state).toBe("open");
    expect((yield* AtomRegistry.getResult(reader.registry, summary)).state).toBe("open");
    expect((yield* AtomRegistry.getResult(reader.registry, list)).entries[0]?.state).toBe("open");

    for (const [action, expected] of [
      ["close", "closed"],
      ["reopen", "open"],
      ["merge", "merged"],
    ] as const) {
      const detailChanged = Latch.makeUnsafe();
      const summaryChanged = Latch.makeUnsafe();
      const listChanged = Latch.makeUnsafe();
      const stops = [
        reader.registry.subscribe(detail, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.state === expected) {
            detailChanged.openUnsafe();
          }
        }),
        reader.registry.subscribe(summary, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.state === expected) {
            summaryChanged.openUnsafe();
          }
        }),
        reader.registry.subscribe(list, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.entries[0]?.state === expected) {
            listChanged.openUnsafe();
          }
        }),
      ];
      yield* Effect.addFinalizer(() => Effect.sync(() => stops.forEach((stop) => stop())));
      const result = yield* Effect.exit(
        writer.atoms.runAction.run(writer.registry, {
          ...target,
          input: { ...target.input, action },
        }),
      );
      expect(Exit.isSuccess(result)).toBe(true);
      yield* detailChanged.await;
      yield* summaryChanged.await;
      yield* listChanged.await;
      expect((yield* AtomRegistry.getResult(reader.registry, detail)).state).toBe(expected);
      expect((yield* AtomRegistry.getResult(reader.registry, summary)).state).toBe(expected);
      expect((yield* AtomRegistry.getResult(reader.registry, list)).entries[0]?.state).toBe(
        expected,
      );
      stops.forEach((stop) => stop());
    }
  }),
);

it.effect("updates cached labels after successful edits without rereading the host", () =>
  Effect.gen(function* () {
    let detailReads = 0;
    let candidateReads = 0;
    let refuse = false;
    let failDetail = false;
    const existing = { name: "existing", color: "111111" };
    const addedLabel = { name: "new", color: "abcdef" };
    const detailRefreshStarted = yield* Latch.make();
    const releaseDetailRefresh = yield* Latch.make();
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.gen(function* () {
          detailReads++;
          if (failDetail) {
            yield* detailRefreshStarted.open;
            yield* releaseDetailRefresh.await;
            return yield* new MutationRefused();
          }
          return { title: "keep this title", labels: [existing] };
        }),
      [WS_METHODS.pullRequestsLabelCandidates]: () =>
        Effect.sync(() => {
          candidateReads++;
          return {
            candidates: [
              { ...existing, description: null, isApplied: true },
              { ...addedLabel, description: "description", isApplied: false },
            ],
            truncated: false,
          };
        }),
      [WS_METHODS.pullRequestsSetLabels]: () =>
        refuse ? Effect.fail(new MutationRefused()) : Effect.void,
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 1,
        host: "github.example.com",
      },
    };
    const detail = atoms.detail({ ...target, input: { ...target.input, allowStale: false } });
    const candidates = atoms.labelCandidates(target);
    registry.mount(detail);
    const unmountCandidates = registry.mount(candidates);
    yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
    yield* AtomRegistry.getResult(registry, candidates, { suspendOnWaiting: true });

    const added = yield* Effect.exit(
      atoms.setLabels.run(registry, {
        ...target,
        input: {
          host: target.input.host,
          projectId: target.input.projectId,
          repository: target.input.repository,
          number: target.input.number,
          labels: ["new"],
          applied: true,
        },
      }),
    );
    expect(Exit.isSuccess(added)).toBe(true);
    expect(yield* AtomRegistry.getResult(registry, detail)).toEqual({
      title: "keep this title",
      labels: [existing, addedLabel],
    });
    unmountCandidates();
    registry.mount(atoms.labelCandidates(target));
    expect((yield* AtomRegistry.getResult(registry, candidates)).candidates[1]).toEqual({
      ...addedLabel,
      description: "description",
      isApplied: true,
    });

    for (const name of ["existing", "new"]) {
      refuse = name === "new";
      const result = yield* Effect.exit(
        atoms.setLabels.run(registry, {
          ...target,
          input: { ...target.input, labels: [name], applied: false },
        }),
      );
      expect(result._tag).toBe(refuse ? "Failure" : "Success");
      expect((yield* AtomRegistry.getResult(registry, detail)).labels).toEqual([addedLabel]);
      expect((yield* AtomRegistry.getResult(registry, candidates)).candidates).toMatchObject([
        { name: "existing", isApplied: false },
        { name: "new", isApplied: true },
      ]);
    }
    expect(detailReads).toBe(1);
    expect(candidateReads).toBe(1);

    failDetail = true;
    registry.refresh(detail);
    yield* detailRefreshStarted.await;
    expect(registry.get(detail).waiting).toBe(true);
    expect(AsyncResult.getOrThrow(registry.get(detail)).labels).toEqual([addedLabel]);
    yield* releaseDetailRefresh.open;
    yield* Effect.exit(AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true }));
    expect(AsyncResult.isFailure(registry.get(detail))).toBe(true);
    expect(AsyncResult.getOrThrow(registry.get(detail)).labels).toEqual([addedLabel]);
    failDetail = false;
    registry.refresh(detail);
    expect(
      (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).labels,
    ).toEqual([existing]);
    expect(detailReads).toBe(3);
  }),
);

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({
    sessionStateAtom: grantedSessions,
    initialConfigValueAtom: initialConfigs,
  }),
}));
const initialConfigs = Atom.family((_id: EnvironmentId) => Atom.make<unknown>(null));
const grantedSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthSourceControlWriteScope],
    }),
  ),
);

it.effect("denies a routed write when only the origin has source-control permission", () =>
  Effect.gen(function* () {
    let writes = 0;
    const identity = { host: "github.com", provider: "github", viewer: "test", accountId: "123" };
    const client = {
      [WS_METHODS.pullRequestsRouting]: () => Effect.succeed(identity),
      [WS_METHODS.pullRequestsRoutingIdentity]: () => Effect.succeed(identity),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.sync(() => {
          writes++;
        }),
    } as unknown as WsRpcProtocolClient;
    const fixture = yield* makeTestRuntime(client, client);
    const local = EnvironmentId.make("local-environment");
    const stop = fixture.registry.mount(grantedSessions(local));
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    fixture.registry.set(
      grantedSessions(local),
      AsyncResult.success({
        authenticated: true,
        scopes: [],
        auth: {
          policy: "remote-reachable" as const,
          bootstrapMethods: [],
          sessionMethods: [],
          sessionCookieName: "test",
        },
      }),
    );
    const error = yield* createPullRequestRouter()(WS_METHODS.pullRequestsRunAction, {
      projectId: ProjectId.make("project"),
      repository: "acme/repo",
      number: 1,
      action: "merge",
    }).pipe(
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, fixture.environmentRegistry),
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, fixture.supervisor),
      Effect.provideService(PullRequestRoutingPermissions, trustedRouting),
      Effect.provideService(RpcPermissionGuard, {
        authorize: (id, method, input) =>
          createCommandPermissions(fixture.runtime, method).authorize(fixture.registry, id, input),
      }),
      Effect.flip,
    );
    expect(error._tag).toBe("EnvironmentAuthorizationError");
    expect(writes).toBe(0);
  }),
);

const listResult = (entries: ReadonlyArray<object>) => ({
  entries,
  viewers: {},
  providers: [],
  errors: [],
  truncated: false,
  nextCursors: {},
});

it.effect.each([
  ["close", { state: "closed" }, "open"],
  ["reopen", { state: "open" }, "closed"],
  ["ready", { isDraft: false }, "open"],
  ["draft", { isDraft: true }, "open"],
  ["enable-auto-merge", { autoMergeEnabled: true }, "open"],
  ["disable-auto-merge", { autoMergeEnabled: false }, "open"],
] as const)("shows %s in loaded readers before the host replies", ([action, shown, from]) =>
  Effect.scoped(
    Effect.gen(function* () {
      let reads = 0;
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const before = {
        ...actionReference,
        provider: "github",
        title: "Ship it",
        url: actionReply.url,
        author: null,
        headBranch: "feature",
        baseBranch: "main",
        state: from,
        isDraft: action === "ready",
        autoMergeEnabled: action === "disable-auto-merge",
        createdAt: "2026-10-27T08:00:00Z",
        updatedAt: "2026-10-27T09:00:00Z",
        observedAt: 100,
      };
      const read = () =>
        Effect.sync(() => {
          reads++;
          return action === "disable-auto-merge"
            ? {
                ...before,
                mergeQueue: { id: "Q", position: 2, state: "queued" },
                autoMergeMethod: "squash",
              }
            : before;
        });
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: read,
        [WS_METHODS.pullRequestsPreview]: read,
        [WS_METHODS.pullRequestsSummary]: read,
        [WS_METHODS.pullRequestsList]: () =>
          Effect.sync(() => {
            reads++;
            return listResult([before]);
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);
            return { ...before, ...shown, updatedAt: "2026-10-27T10:00:00Z", observedAt: 200 };
          }),
      });
      const { atoms, registry, runtime } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const summary = createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target);
      const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
        atoms.detail(target),
        atoms.preview(target),
        summary,
      ];
      const list = atoms.list({ environmentId: target.environmentId, input: { state: from } });
      for (const atom of [...readers, list]) {
        registry.mount(atom);
        yield* Effect.promise(() => executeAtomQuery(registry, atom));
      }
      reads = 0;

      const acting = yield* Effect.exit(
        atoms.runAction.run(registry, { ...target, input: { ...actionReference, action } }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(sent);

      for (const atom of readers.slice(0, action.includes("auto-merge") ? 1 : readers.length)) {
        expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject(shown);
      }
      if (action === "disable-auto-merge") {
        expect(
          Option.getOrThrow(AsyncResult.value(registry.get(atoms.detail(target)))),
        ).not.toHaveProperty("mergeQueue");
      }
      const rows = Option.getOrThrow(AsyncResult.value(registry.get(list))).entries;
      if ("state" in shown) expect(rows).toEqual([]);
      else if ("isDraft" in shown) expect(rows).toMatchObject([shown]);
      else expect(rows).toHaveLength(1);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(acting);
      const firstReader = Option.getOrThrow(Option.fromUndefinedOr(readers[0]));
      expect(Option.getOrThrow(AsyncResult.value(registry.get(firstReader)))).toMatchObject({
        ...shown,
        updatedAt: "2026-10-27T10:00:00Z",
      });
      if (action === "disable-auto-merge") {
        for (const reader of [firstReader, summary]) {
          const value = Option.getOrThrow(AsyncResult.value(registry.get(reader)));
          expect(value).not.toHaveProperty("mergeQueue");
          expect(value).not.toHaveProperty("autoMergeMethod");
        }
      }
      expect(reads).toBe(action === "reopen" ? 1 : 0);
    }),
  ),
);

it.effect(
  "[control:int-pull-request-rejected-overlay] puts readers back when the host refuses an action, and saves nothing it guessed",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const open = { ...actionReference, state: "open", isDraft: false, observedAt: 100 };
        const saved = new Map<string, string>();
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: () => Effect.succeed(open),
          [WS_METHODS.pullRequestsList]: () => Effect.succeed(listResult([open])),
          [WS_METHODS.pullRequestsRunAction]: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              return yield* new PullRequestOperationError({
                operation: "runAction",
                detail: "You cannot close this pull request.",
              });
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(
          client,
          undefined,
          false,
          {},
          {
            load: (_environmentId, key) =>
              Effect.sync(() => Option.fromUndefinedOr(saved.get(key))),
            save: (_environmentId, key, payload) => Effect.sync(() => void saved.set(key, payload)),
          },
        );
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const detail = atoms.detail(target);
        const list = atoms.list({ environmentId: target.environmentId, input: { state: "open" } });
        const loaded: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          detail,
          list,
        ];
        for (const atom of loaded) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }

        const acting = yield* Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...actionReference, action: "close" },
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("closed");
        const held = Option.getOrThrow(
          AsyncResult.value(
            registry.get(
              atoms.list.hostAnswer({
                environmentId: target.environmentId,
                input: { state: "open" },
              }),
            ),
          ),
        ).entries;
        const shownHeld = () =>
          editHeldPullRequestListEntries({ state: "open" }, held, () =>
            registry.get(pullRequestPendingEditsFor(target.environmentId, actionReference)),
          );
        expect(shownHeld()).toEqual([]);
        yield* Deferred.succeed(release, undefined);
        expect((yield* Fiber.join(acting))._tag).toBe("Failure");

        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
        expect(Option.getOrThrow(AsyncResult.value(registry.get(list))).entries).toMatchObject([
          { state: "open" },
        ]);
        expect(shownHeld()).toMatchObject([{ state: "open" }]);
        expect([...saved.values()].some((payload) => payload.includes('"closed"'))).toBe(false);
      }),
    ),
);

it.effect(
  "keeps an accepted change on screen until the re-read when the reply has no summary",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        let state = "open";
        let reads = 0;
        const rereadStarted = yield* Deferred.make<void>();
        const releaseReread = yield* Deferred.make<void>();
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.gen(function* () {
              reads++;
              const answer = { ...actionReference, state, observedAt: reads };
              if (reads === 2) {
                yield* Deferred.succeed(rereadStarted, undefined);
                yield* Deferred.await(releaseReread);
              }
              return answer;
            }),
          [WS_METHODS.pullRequestsRunAction]: () =>
            Effect.sync(() => {
              state = "closed";
              return undefined;
            }),
        });
        let held: ReadonlyArray<PullRequestListEntry> = [actionListEntry];
        const { atoms, registry } = yield* makeTestRuntime(client, undefined, false, {
          acceptedEdit: (_target, edit) =>
            Effect.sync(() => {
              held = editHeldPullRequestListEntries({ state: "all" }, held, () => [edit]);
            }),
        });
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const retained = heldPullRequestListEntriesAtom(
          target.environmentId,
          { state: "all" },
          held,
        );
        registry.mount(retained);
        const detail = atoms.detail(target);
        registry.mount(detail);
        yield* Effect.promise(() => executeAtomQuery(registry, detail));

        yield* Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...actionReference, action: "close" },
          }),
        );
        yield* Deferred.await(rereadStarted);

        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("closed");
        expect(held[0]?.state).toBe("closed");
        expect(Option.getOrThrow(AsyncResult.value(registry.get(retained)))[0]?.state).toBe(
          "closed",
        );
        yield* Deferred.succeed(releaseReread, undefined);
        expect(
          (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).observedAt,
        ).toBe(2);
      }),
    ),
);

it.effect.each(["accepted", "refused"] as const)(
  "shows a title edit at once and keeps it only when the host takes it (%s)",
  (outcome) =>
    Effect.scoped(
      Effect.gen(function* () {
        let title = "Original";
        let reads = 0;
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const read = () =>
          Effect.sync(() => {
            reads++;
            return { ...actionReference, state: "open", title, observedAt: reads };
          });
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: read,
          [WS_METHODS.pullRequestsPreview]: read,
          [WS_METHODS.pullRequestsList]: () =>
            Effect.sync(() => {
              reads++;
              return listResult([
                { ...actionReference, state: "open", title, updatedAt: actionReply.updatedAt },
              ]);
            }),
          [WS_METHODS.pullRequestsUpdate]: (input: { readonly title: string }) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              if (outcome === "refused") return yield* new MutationRefused();
              title = input.title;
            }),
        });
        let held: ReadonlyArray<PullRequestListEntry> = [];
        let observedTitle = "Original";
        const handlers = {
          detail: (_target: unknown, detail: { readonly title: string }) =>
            Effect.sync(() => {
              observedTitle = detail.title;
            }),
          acceptedEdit: (
            _target: unknown,
            edit: Parameters<typeof applyPullRequestSummaryEdits>[2][number],
          ) =>
            Effect.sync(() => {
              observedTitle = edit.title ?? observedTitle;
              held = editHeldPullRequestListEntries({ state: "open" }, held, () => [edit]);
            }),
        };
        const { atoms, registry } = yield* makeTestRuntime(client, undefined, false, handlers);
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const detail = atoms.detail(target);
        const preview = atoms.preview(target);
        const list = atoms.list({ environmentId: target.environmentId, input: { state: "open" } });
        const loaded: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          detail,
          preview,
          list,
        ];
        for (const atom of loaded) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }
        held = Option.getOrThrow(
          AsyncResult.value(
            registry.get(
              atoms.list.hostAnswer({
                environmentId: target.environmentId,
                input: { state: "open" },
              }),
            ),
          ),
        ).entries;
        const retained = heldPullRequestListEntriesAtom(
          target.environmentId,
          { state: "open" },
          held,
        );
        registry.mount(retained);
        const titles = () => [
          Option.getOrThrow(AsyncResult.value(registry.get(detail))).title,
          Option.getOrThrow(AsyncResult.value(registry.get(preview))).title,
          Option.getOrThrow(AsyncResult.value(registry.get(list))).entries[0]?.title,
          applyPullRequestSummaryEdits(
            actionReference,
            {
              ...actionReply,
              provider: SourceControlProviderKind.make("github"),
              title: observedTitle,
            },
            registry.get(pullRequestPendingEditsAtom(target.environmentId)),
          )?.title,
        ];

        const editing = yield* Effect.exit(
          atoms.update.run(registry, { ...target, input: { ...actionReference, title: "Edited" } }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(titles()).toEqual(["Edited", "Edited", "Edited", "Edited"]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(editing);

        expect(titles()).toEqual(
          outcome === "refused"
            ? ["Original", "Original", "Original", "Original"]
            : ["Edited", "Edited", "Edited", "Edited"],
        );
        expect(observedTitle).toBe(outcome === "refused" ? "Original" : "Edited");
        expect(held[0]?.title).toBe(outcome === "refused" ? "Original" : "Edited");
        expect(Option.getOrThrow(AsyncResult.value(registry.get(retained)))[0]?.title).toBe(
          outcome === "refused" ? "Original" : "Edited",
        );
        expect(reads).toBe(3);
      }),
    ),
);

it.effect.each(["accepted", "refused"] as const)(
  "keeps a label change on retained rows only when the host takes it (%s)",
  (outcome) =>
    Effect.scoped(
      Effect.gen(function* () {
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const existing = { name: "existing", color: "111111" };
        const added = { name: "new", color: "abcdef" };
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.succeed({ ...actionReference, state: "open", labels: [existing] }),
          [WS_METHODS.pullRequestsLabelCandidates]: () =>
            Effect.succeed({
              candidates: [
                { ...existing, description: null, isApplied: true },
                { ...added, description: null, isApplied: false },
              ],
              truncated: false,
            }),
          [WS_METHODS.pullRequestsSetLabels]: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              if (outcome === "refused") return yield* new MutationRefused();
            }),
        });
        let held: ReadonlyArray<PullRequestListEntry> = [
          { ...actionListEntry, labels: [existing] },
        ];
        const { atoms, registry } = yield* makeTestRuntime(client, undefined, false, {
          acceptedEdit: (_target, edit) =>
            Effect.sync(() => {
              held = editHeldPullRequestListEntries({ state: "open" }, held, () => [edit]);
            }),
        });
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const retained = heldPullRequestListEntriesAtom(
          target.environmentId,
          { state: "open" },
          held,
        );
        registry.mount(retained);
        const detail = atoms.detail(target);
        const candidates = atoms.labelCandidates(target);
        const loaded: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          detail,
          candidates,
        ];
        for (const atom of loaded) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }

        const labelling = yield* Effect.exit(
          atoms.setLabels.run(registry, {
            ...target,
            input: { ...actionReference, labels: ["new"], applied: true },
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).labels).toEqual([
          existing,
          added,
        ]);
        expect(
          Option.getOrThrow(AsyncResult.value(registry.get(candidates))).candidates.map(
            (candidate) => candidate.isApplied,
          ),
        ).toEqual([true, true]);
        yield* Deferred.succeed(release, undefined);
        expect((yield* Fiber.join(labelling))._tag).toBe(
          outcome === "refused" ? "Failure" : "Success",
        );
        expect(held[0]?.labels).toEqual(outcome === "refused" ? [existing] : [existing, added]);
        expect(Option.getOrThrow(AsyncResult.value(registry.get(retained)))[0]?.labels).toEqual(
          outcome === "refused" ? [existing] : [existing, added],
        );

        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).labels).toEqual(
          outcome === "refused" ? [existing] : [existing, added],
        );
        expect(
          Option.getOrThrow(AsyncResult.value(registry.get(candidates))).candidates.map(
            (candidate) => candidate.isApplied,
          ),
        ).toEqual(outcome === "refused" ? [true, false] : [true, true]);
      }),
    ),
);

it.effect.each(["accepted", "refused"] as const)(
  "shows a close in the checks read the panel takes its state from (%s)",
  (outcome) =>
    Effect.scoped(
      Effect.gen(function* () {
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsChecks]: () =>
            reads++ === 0
              ? Effect.succeed({ state: "open", checks: [], observedAt: 100 })
              : Effect.never,
          [WS_METHODS.pullRequestsRunAction]: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              if (outcome === "accepted") return { ...actionReply, state: "closed" as const };
              return yield* new PullRequestOperationError({
                operation: "runAction",
                detail: "You cannot close this pull request.",
              });
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const checks = atoms.checks(target);
        registry.mount(checks);
        yield* Effect.promise(() => executeAtomQuery(registry, checks));
        const state = () => Option.getOrThrow(AsyncResult.value(registry.get(checks)))?.state;

        const acting = yield* Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...actionReference, action: "close" },
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(state()).toBe("closed");
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(acting);
        expect(state()).toBe(outcome === "accepted" ? "closed" : "open");
      }),
    ),
);

it.effect("shows a saved stack while the current environment answers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const saved = new Map<string, string>();
      const store = {
        load: (environmentId: EnvironmentId, key: string) =>
          Effect.sync(() =>
            Option.fromUndefinedOr(saved.get(JSON.stringify([environmentId, key]))),
          ),
        save: (environmentId: EnvironmentId, key: string, payload: string) =>
          Effect.sync(() => void saved.set(JSON.stringify([environmentId, key]), payload)),
      };
      const previous = {
        id: "stack",
        number: 1,
        url: actionReply.url,
        base: "main",
        layers: [{ number: 1, headBranch: "feature", headSha: "first-head", state: "open" }],
      } satisfies PullRequestStack;
      const fresh = {
        ...previous,
        layers: previous.layers.map((layer) => ({ ...layer, headSha: "second-head" })),
      };
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let reads = 0;
      const initial = yield* makeTestRuntime(
        actionReplyClient({
          [WS_METHODS.pullRequestsStack]: () =>
            Effect.sync(() => {
              reads += 1;
              return previous;
            }),
        }),
        undefined,
        false,
        {},
        store,
      );
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const initialStacks = createPullRequestStackAtomFamily(initial.runtime);
      const saving = initialStacks(target);
      initial.registry.mount(saving);
      yield* Effect.promise(() => executeAtomQuery(initial.registry, saving));
      expect(reads).toBe(1);
      expect(AsyncResult.value(initial.registry.get(saving))).toEqual(Option.some(previous));

      const reopened = yield* makeTestRuntime(
        actionReplyClient({
          [WS_METHODS.pullRequestsStack]: () =>
            Effect.gen(function* () {
              reads += 1;
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              return fresh;
            }),
        }),
        undefined,
        false,
        {},
        store,
      );
      const stacks = createPullRequestStackAtomFamily(reopened.runtime);
      const reading = stacks(target);
      reopened.registry.mount(reading);
      yield* Deferred.await(sent);
      expect(reads).toBe(2);
      expect(AsyncResult.value(reopened.registry.get(reading))).toEqual(Option.some(previous));
      expect(reopened.registry.get(stacks.answered(target))).toBe(false);

      yield* Deferred.succeed(release, undefined);
      yield* Effect.promise(() => executeAtomQuery(reopened.registry, reading));
      expect(AsyncResult.value(reopened.registry.get(reading))).toEqual(Option.some(fresh));
      expect(reads).toBe(2);
      expect(reopened.registry.get(stacks.answered(target))).toBe(true);
    }),
  ),
);

it.effect("shares warmed review reads only within the same environment and host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const reads: Array<{ connection: string; host: string | undefined; kind: string }> = [];
      const host = (connection: string) =>
        actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: (reference: { host?: string }) =>
            Effect.sync(() => {
              reads.push({ connection, host: reference.host, kind: "detail" });
              return actionReply;
            }),
          [WS_METHODS.pullRequestsActivity]: (reference: { host?: string }) =>
            Effect.sync(() => {
              reads.push({ connection, host: reference.host, kind: "activity" });
              return {
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              };
            }),
        });
      const { atoms, registry, localSupervisor } = yield* makeTestRuntime(
        host("paired"),
        host("local"),
      );
      const first = { environmentId: TARGET.environmentId, input: actionReference };
      const warm = [
        atoms.detail({ ...first, input: { ...first.input, allowStale: false } }),
        atoms.activity(first),
      ];
      const read = (readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>>) =>
        Effect.forEach(readers, (reader) =>
          Effect.promise(() => executeAtomQuery(registry, reader)).pipe(Effect.asVoid),
        );
      yield* read(warm);
      expect(reads).toEqual([
        { connection: "paired", host: "github.example.com", kind: "detail" },
        { connection: "paired", host: "github.example.com", kind: "activity" },
      ]);
      const open = {
        environmentId: first.environmentId,
        input: {
          host: first.input.host,
          number: first.input.number,
          repository: first.input.repository,
          projectId: first.input.projectId,
        },
      };
      yield* read([
        atoms.detail({ ...open, input: { ...open.input, allowStale: false } }),
        atoms.activity(open),
      ]);
      expect(reads).toHaveLength(2);

      yield* Effect.promise(() =>
        executeAtomQuery(
          registry,
          atoms.activity({
            ...first,
            input: { ...first.input, host: "gitlab.example.test" },
          }),
        ),
      );
      yield* Effect.promise(() =>
        executeAtomQuery(
          registry,
          atoms.activity({
            ...first,
            environmentId: localSupervisor.target.environmentId,
          }),
        ),
      );
      expect(reads.slice(2)).toEqual([
        { connection: "paired", host: "gitlab.example.test", kind: "activity" },
        { connection: "local", host: "github.example.com", kind: "activity" },
      ]);
    }),
  ),
);

it("filters scoped pull request refresh events, handles reconnect gaps, and survives ring wraparound", () => {
  const p1 = ProjectId.make("project-1");
  const p2 = ProjectId.make("project-2");
  const pr1 = { projectId: p1, host: "github.com", repository: "acme/web", number: 1 };
  const pr1WithoutHost = { projectId: p1, repository: "acme/web", number: 1 };
  const pr2 = { projectId: p1, host: "github.com", repository: "acme/web", number: 2 };
  const otherProjectPr = { projectId: p2, host: "github.com", repository: "acme/api", number: 1 };

  const p2Turn: PullRequestRefreshEvent = {
    revision: 1,
    scope: { projectId: p2 },
    reason: "turn",
  };
  const p2TurnPushed: PullRequestRefreshEvent = {
    revision: 1,
    scope: { projectId: p2 },
    reason: "turn-pushed",
  };
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1, p1)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1WithoutHost)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2Turn, otherProjectPr)).toBe(true);
  expect(pullRequestRefreshMatchesList(p2Turn, { projectId: p1 })).toBe(false);
  expect(pullRequestRefreshMatchesList(p2Turn, { projectId: p2 })).toBe(false);
  expect(pullRequestRefreshMatchesList(p2Turn, {})).toBe(false);
  expect(pullRequestRefreshMatchesList(p2TurnPushed, { projectId: p1 })).toBe(false);
  expect(pullRequestRefreshMatchesList(p2TurnPushed, { projectId: p2 })).toBe(true);
  expect(pullRequestRefreshMatchesList(p2TurnPushed, {})).toBe(true);
  expect(pullRequestRefreshMatchesListStats(p2Turn, { refs: [pr1] })).toBe(false);
  expect(pullRequestRefreshMatchesListStats(p2Turn, { refs: [pr1, otherProjectPr] })).toBe(true);

  const pr1Mutation: PullRequestRefreshEvent = {
    revision: 2,
    scope: {
      projectId: p1,
      projectIds: [p1],
      repositories: [{ host: "github.com", repository: "acme/web" }],
      reference: pr1,
    },
    reason: "mutation",
  };
  expect(pullRequestRefreshMatchesRef(pr1Mutation, pr1WithoutHost)).toBe(true);
  expect(pullRequestRefreshMatchesRef(pr1Mutation, pr2)).toBe(false);
  expect(pullRequestRefreshMatchesStack(pr1Mutation, pr2)).toBe(true);
  expect(pullRequestRefreshMatchesStack(pr1Mutation, otherProjectPr)).toBe(false);
  expect(pullRequestRefreshMatchesList(pr1Mutation, { projectId: p1 })).toBe(true);
  expect(pullRequestRefreshMatchesList(pr1Mutation, { projectId: p2 })).toBe(false);

  const p3 = ProjectId.make("project-3");
  const sharedCheckoutMutation: PullRequestRefreshEvent = {
    revision: 2,
    scope: {
      projectId: p1,
      projectIds: [p1, p2],
      repositories: [{ host: "github.com", repository: "acme/web" }],
      reference: pr1,
    },
    reason: "mutation",
  };
  expect(pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectId: p2 })).toBe(true);
  expect(pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectIds: [p2, p3] })).toBe(
    true,
  );
  expect(pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectId: p3 })).toBe(false);
  expect(
    pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectId: p2, host: "gitlab.com" }),
  ).toBe(false);

  const minimalRefMutation: PullRequestRefreshEvent = {
    revision: 2,
    scope: { projectId: p1, reference: pr1 },
    reason: "mutation",
  };
  expect(pullRequestRefreshMatchesList(minimalRefMutation, { projectId: p2 })).toBe(true);
  expect(
    pullRequestRefreshMatchesList(minimalRefMutation, { projectId: p2, host: "gitlab.com" }),
  ).toBe(false);

  const crossProjectRef = {
    projectId: p1,
    host: "github.com",
    repository: "acme/api",
    number: 7,
  };
  const p2RepoTurn: PullRequestRefreshEvent = {
    revision: 3,
    scope: {
      projectId: p2,
      projectIds: [p2],
      repositories: [{ host: "github.com", repository: "acme/api" }],
    },
    reason: "turn",
  };
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, crossProjectRef)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, pr1, p1)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2Turn, crossProjectRef, p2)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1, p1)).toBe(false);

  const externalStackRef = {
    projectId: p1,
    host: "github.com",
    repository: "external/oss",
    number: 9,
  };
  const gitlabP3Turn: PullRequestRefreshEvent = {
    revision: 4,
    scope: {
      projectId: p3,
      projectIds: [p3],
      repositories: [{ host: "gitlab.com", repository: "acme/ops" }],
    },
    reason: "turn",
  };
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, externalStackRef)).toBe(true);
  expect(pullRequestRefreshMatchesRef(gitlabP3Turn, externalStackRef)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, externalStackRef, p1)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, externalStackRef, p2)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, pr1WithoutHost)).toBe(false);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, externalStackRef)).toBe(true);
  expect(pullRequestRefreshMatchesStack(gitlabP3Turn, externalStackRef)).toBe(false);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, externalStackRef, p1)).toBe(false);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, externalStackRef, p2)).toBe(true);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, pr1WithoutHost)).toBe(false);

  let log = EMPTY_PULL_REQUEST_REFRESH_LOG;
  let mountedState = advanceScopedPullRequestRefreshState(undefined, log, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  for (let revision = 1; revision <= 70; revision += 1) {
    log = appendPullRequestRefreshLog(log, {
      revision,
      scope: { projectId: p2 },
      reason: "turn",
    });
    mountedState = advanceScopedPullRequestRefreshState(mountedState, log, (event) =>
      pullRequestRefreshMatchesRef(event, pr1, p1),
    );
  }
  expect(mountedState.matchingRevision).toBe(0);
  expect(log.evictedRevision).toBeGreaterThan(0);

  const replayed = appendPullRequestRefreshLog(log, {
    revision: 70,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(replayed).toBe(log);

  const idleState = advanceScopedPullRequestRefreshState(
    { scannedRevision: 1, matchingRevision: 0 },
    log,
    (event) => pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(idleState.matchingRevision).toBe(70);

  const gapped = appendPullRequestRefreshLog(log, {
    revision: 75,
    scope: { projectId: p2 },
    reason: "turn",
  });
  const afterGap = advanceScopedPullRequestRefreshState(mountedState, gapped, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(afterGap.matchingRevision).toBe(75);

  const restarted = appendPullRequestRefreshLog(gapped, {
    revision: 1,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(restarted.latestRevision).toBe(76);
  const afterRestart = advanceScopedPullRequestRefreshState(afterGap, restarted, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(afterRestart.matchingRevision).toBe(76);

  const replayedAfterRestart = appendPullRequestRefreshLog(restarted, {
    revision: 1,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(replayedAfterRestart).toBe(restarted);

  const nextAfterRestart = appendPullRequestRefreshLog(restarted, {
    revision: 2,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(nextAfterRestart.latestRevision).toBe(77);
  const afterNext = advanceScopedPullRequestRefreshState(afterRestart, nextAfterRestart, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(afterNext.matchingRevision).toBe(76);

  let listLog = appendPullRequestRefreshLog(EMPTY_PULL_REQUEST_REFRESH_LOG, {
    revision: 1,
    scope: { projectId: p1 },
    reason: "turn",
  });
  let listState = advanceScopedPullRequestRefreshState(undefined, listLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(listState.matchingRevision).toBe(0);

  listLog = appendPullRequestRefreshLog(listLog, {
    revision: 3,
    reason: "turn",
  });
  listState = advanceScopedPullRequestRefreshState(listState, listLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(listState.matchingRevision).toBe(3);

  listLog = appendPullRequestRefreshLog(listLog, {
    revision: 4,
    reason: "turn",
  });
  listState = advanceScopedPullRequestRefreshState(listState, listLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(listState.matchingRevision).toBe(3);

  let genLog = appendPullRequestRefreshLog(EMPTY_PULL_REQUEST_REFRESH_LOG, {
    revision: 1,
    streamId: "stream-a",
    scope: { projectId: p1 },
    reason: "turn",
  });
  expect(
    appendPullRequestRefreshLog(genLog, {
      revision: 1,
      streamId: "stream-a",
      scope: { projectId: p1 },
      reason: "turn",
    }),
  ).toBe(genLog);
  let genListState = advanceScopedPullRequestRefreshState(undefined, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(0);

  genLog = appendPullRequestRefreshLog(genLog, {
    revision: 2,
    streamId: "stream-b",
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(genLog.latestRevision).toBe(2);
  genListState = advanceScopedPullRequestRefreshState(genListState, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(2);

  expect(
    appendPullRequestRefreshLog(genLog, {
      revision: 2,
      streamId: "stream-b",
      scope: { projectId: p2 },
      reason: "turn",
    }),
  ).toBe(genLog);

  genLog = appendPullRequestRefreshLog(genLog, {
    revision: 3,
    streamId: "stream-b",
    scope: { projectId: p2 },
    reason: "turn",
  });
  genListState = advanceScopedPullRequestRefreshState(genListState, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(2);

  genLog = appendPullRequestRefreshLog(genLog, {
    revision: 3,
    streamId: "stream-c",
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(genLog.latestRevision).toBe(4);
  genListState = advanceScopedPullRequestRefreshState(genListState, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(4);

  let initialGapLog = EMPTY_PULL_REQUEST_REFRESH_LOG;
  let initialGapRefState = advanceScopedPullRequestRefreshState(undefined, initialGapLog, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  let initialGapListState = advanceScopedPullRequestRefreshState(
    undefined,
    initialGapLog,
    (event) => pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  initialGapLog = appendPullRequestRefreshLog(initialGapLog, {
    revision: 2,
    streamId: "stream-d",
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(initialGapLog.latestRevision).toBe(2);
  initialGapRefState = advanceScopedPullRequestRefreshState(
    initialGapRefState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  initialGapListState = advanceScopedPullRequestRefreshState(
    initialGapListState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(initialGapRefState.matchingRevision).toBe(2);
  expect(initialGapListState.matchingRevision).toBe(2);
  expect(
    appendPullRequestRefreshLog(initialGapLog, {
      revision: 2,
      streamId: "stream-d",
      scope: { projectId: p2 },
      reason: "turn",
    }),
  ).toBe(initialGapLog);

  initialGapLog = appendPullRequestRefreshLog(initialGapLog, {
    revision: 3,
    streamId: "stream-d",
    scope: { projectId: p2 },
    reason: "turn",
  });
  initialGapRefState = advanceScopedPullRequestRefreshState(
    initialGapRefState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  initialGapListState = advanceScopedPullRequestRefreshState(
    initialGapListState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(initialGapRefState.matchingRevision).toBe(2);
  expect(initialGapListState.matchingRevision).toBe(2);
});

const makeRefreshStreamDriver = (
  signals: PubSub.PubSub<PullRequestRefreshSignal>,
  registry: AtomRegistry.AtomRegistry,
  refreshesAtom: Atom.Atom<AsyncResult.AsyncResult<number, unknown>>,
) => {
  const awaitRefreshRevision = (expectedRevision: number) =>
    Effect.callback<void>((resume) => {
      if (AsyncResult.getOrElse(registry.get(refreshesAtom), () => 0) >= expectedRevision) {
        resume(Effect.void);
        return;
      }
      const cancel = registry.subscribe(refreshesAtom, (result) => {
        if (AsyncResult.getOrElse(result, () => 0) >= expectedRevision) {
          cancel();
          resume(Effect.void);
        }
      });
      return Effect.sync(cancel);
    });
  const flushRegistry = Effect.callback<void>((resume) => {
    registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
  });
  const awaitAtomSettled = (atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>) =>
    Effect.callback<void>((resume) => {
      const current = registry.get(atom);
      if (current._tag !== "Initial" && !current.waiting) {
        resume(Effect.void);
        return;
      }
      const cancel = registry.subscribe(atom, (result) => {
        if (result._tag !== "Initial" && !result.waiting) {
          cancel();
          resume(Effect.void);
        }
      });
      return Effect.sync(cancel);
    });
  return (
    signal: PullRequestRefreshSignal,
    expectedRevision: number,
    mountedAtoms: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>>,
  ) =>
    Effect.gen(function* () {
      yield* PubSub.publish(signals, signal);
      yield* awaitRefreshRevision(expectedRevision);
      yield* flushRegistry;
      for (const atom of mountedAtoms) {
        yield* awaitAtomSettled(atom);
      }
    });
};

it.effect(
  "refetches only matching scoped PR queries while preserving legacy unscoped signals",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signals = yield* PubSub.unbounded<PullRequestRefreshSignal>();
        const subscribed = yield* Deferred.make<void>();
        const subscribedInputs: unknown[] = [];
        const counts = {
          detail1: 0,
          detail2: 0,
          activity1: 0,
          listP1: 0,
          listP2: 0,
          listStats: 0,
        };
        const p1 = ProjectId.make("project-1");
        const p2 = ProjectId.make("project-2");
        const ref1 = {
          projectId: p1,
          host: "github.example.com",
          repository: "acme/web",
          number: 1,
        };
        const ref2 = {
          projectId: p1,
          host: "github.example.com",
          repository: "acme/web",
          number: 2,
        };
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsSubscribeRefreshes]: (input: unknown) => {
            subscribedInputs.push(input);
            return Stream.unwrap(
              PubSub.subscribe(signals).pipe(
                Effect.tap(() => Deferred.succeed(subscribed, undefined)),
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            );
          },
          [WS_METHODS.pullRequestsDetail]: (input: { number: number }) =>
            Effect.sync(() => {
              if (input.number === 1) counts.detail1 += 1;
              else counts.detail2 += 1;
              return { ...actionReference, number: input.number, state: "open", observedAt: 100 };
            }),
          [WS_METHODS.pullRequestsActivity]: () =>
            Effect.sync(() => {
              counts.activity1 += 1;
              return {
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
                reactions: [],
              };
            }),
          [WS_METHODS.pullRequestsList]: (input: { projectId?: ProjectId }) =>
            Effect.sync(() => {
              if (input.projectId === p1) counts.listP1 += 1;
              else counts.listP2 += 1;
              return {
                entries: [],
                viewers: {},
                providers: [],
                errors: [],
                truncated: false,
                nextCursors: {},
              };
            }),
          [WS_METHODS.pullRequestsListStats]: () =>
            Effect.sync(() => {
              counts.listStats += 1;
              return { stats: [] };
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const detail1 = atoms.detail({ environmentId: TARGET.environmentId, input: ref1 });
        const detail2 = atoms.detail({ environmentId: TARGET.environmentId, input: ref2 });
        const activity1 = atoms.activity({ environmentId: TARGET.environmentId, input: ref1 });
        const listP1 = atoms.list({
          environmentId: TARGET.environmentId,
          input: { state: "open", projectId: p1 },
        });
        const listP2 = atoms.list({
          environmentId: TARGET.environmentId,
          input: { state: "open", projectId: p2 },
        });
        const listStats = atoms.listStats({
          environmentId: TARGET.environmentId,
          input: { refs: [ref1] },
        });
        const mounted: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          detail1,
          detail2,
          activity1,
          listP1,
          listP2,
          listStats,
        ];
        for (const atom of mounted) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }
        yield* Deferred.await(subscribed);
        const publishRefresh = makeRefreshStreamDriver(
          signals,
          registry,
          atoms.refreshes({ environmentId: TARGET.environmentId, input: {} }),
        );
        expect(subscribedInputs).toEqual([{ scoped: true }]);
        expect(counts).toEqual({
          detail1: 1,
          detail2: 1,
          activity1: 1,
          listP1: 1,
          listP2: 1,
          listStats: 1,
        });

        yield* publishRefresh(
          { revision: 1, scope: { projectId: p1 }, reason: "turn" },
          1,
          mounted,
        );
        expect(counts).toEqual({
          detail1: 2,
          detail2: 2,
          activity1: 2,
          listP1: 1,
          listP2: 1,
          listStats: 2,
        });

        yield* publishRefresh(
          {
            revision: 2,
            scope: { projectId: p2 },
            reason: "turn-pushed",
          },
          2,
          mounted,
        );
        expect(counts).toEqual({
          detail1: 2,
          detail2: 2,
          activity1: 2,
          listP1: 1,
          listP2: 2,
          listStats: 2,
        });

        yield* publishRefresh(
          {
            revision: 3,
            scope: {
              projectId: p1,
              projectIds: [p1],
              repositories: [{ host: "github.example.com", repository: "acme/web" }],
              reference: ref1,
            },
            reason: "mutation",
          },
          3,
          mounted,
        );
        expect(counts).toEqual({
          detail1: 3,
          detail2: 2,
          activity1: 3,
          listP1: 2,
          listP2: 2,
          listStats: 3,
        });

        yield* publishRefresh(4, 4, mounted);
        expect(counts).toEqual({
          detail1: 4,
          detail2: 3,
          activity1: 4,
          listP1: 3,
          listP2: 3,
          listStats: 4,
        });
      }),
    ),
);

it.effect(
  "refreshes sibling checkout PR lists and cross-project references routed to another serving project",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signals = yield* PubSub.unbounded<PullRequestRefreshSignal>();
        const subscribed = yield* Deferred.make<void>();
        const p1 = ProjectId.make("project-1");
        const p2 = ProjectId.make("project-2");
        const p3 = ProjectId.make("project-3");
        const counts = {
          listP1: 0,
          listP2: 0,
          listP3: 0,
          crossDetail: 0,
          crossActivity: 0,
        };
        const crossRef = {
          projectId: p1,
          host: "github.example.com",
          repository: "external/oss",
          number: 9,
        };
        const sharedRef = {
          projectId: p1,
          host: "github.example.com",
          repository: "acme/web",
          number: 1,
        };
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
            Stream.unwrap(
              PubSub.subscribe(signals).pipe(
                Effect.tap(() => Deferred.succeed(subscribed, undefined)),
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            ),
          [WS_METHODS.pullRequestsList]: (input: { projectId?: ProjectId }) =>
            Effect.sync(() => {
              if (input.projectId === p1) counts.listP1 += 1;
              else if (input.projectId === p2) counts.listP2 += 1;
              else counts.listP3 += 1;
              return {
                entries: [],
                viewers: {},
                providers: [],
                errors: [],
                truncated: false,
                nextCursors: {},
              };
            }),
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.sync(() => {
              counts.crossDetail += 1;
              return {
                ...actionReference,
                projectId: p3,
                repository: crossRef.repository,
                number: crossRef.number,
                state: "open",
                observedAt: 100,
              };
            }),
          [WS_METHODS.pullRequestsActivity]: () =>
            Effect.sync(() => {
              counts.crossActivity += 1;
              return {
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
                reactions: [],
              };
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const listP1 = atoms.list({
          environmentId: TARGET.environmentId,
          input: { state: "open", projectId: p1 },
        });
        const listP2 = atoms.list({
          environmentId: TARGET.environmentId,
          input: { state: "open", projectId: p2 },
        });
        const listP3 = atoms.list({
          environmentId: TARGET.environmentId,
          input: { state: "open", projectId: p3 },
        });
        const crossDetail = atoms.detail({
          environmentId: TARGET.environmentId,
          input: crossRef,
        });
        const crossActivity = atoms.activity({
          environmentId: TARGET.environmentId,
          input: crossRef,
        });
        const mounted: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          listP1,
          listP2,
          listP3,
          crossDetail,
          crossActivity,
        ];
        for (const atom of mounted) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }
        yield* Deferred.await(subscribed);
        const publishRefresh = makeRefreshStreamDriver(
          signals,
          registry,
          atoms.refreshes({ environmentId: TARGET.environmentId, input: {} }),
        );
        expect(counts).toEqual({
          listP1: 1,
          listP2: 1,
          listP3: 1,
          crossDetail: 1,
          crossActivity: 1,
        });

        yield* publishRefresh(
          {
            revision: 1,
            scope: {
              projectId: p1,
              projectIds: [p1, p2],
              repositories: [{ host: "github.example.com", repository: "acme/web" }],
              reference: sharedRef,
            },
            reason: "mutation",
          },
          1,
          mounted,
        );
        expect(counts).toEqual({
          listP1: 2,
          listP2: 2,
          listP3: 1,
          crossDetail: 1,
          crossActivity: 1,
        });

        yield* publishRefresh(
          {
            revision: 2,
            scope: {
              projectId: p3,
              projectIds: [p3],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          2,
          mounted,
        );
        expect(counts).toEqual({
          listP1: 2,
          listP2: 2,
          listP3: 1,
          crossDetail: 2,
          crossActivity: 2,
        });
      }),
    ),
);

it.effect(
  "refreshes standalone cross-project stack readers before detail answers and narrows once serving project is known",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signals = yield* PubSub.unbounded<PullRequestRefreshSignal>();
        const subscribed = yield* Deferred.make<void>();
        const p1 = ProjectId.make("project-1");
        const p2 = ProjectId.make("project-2");
        const p3 = ProjectId.make("project-3");
        const p4 = ProjectId.make("project-4");
        const crossRef = {
          projectId: p1,
          host: "github.example.com",
          repository: "external/oss",
          number: 9,
        };
        let stackReads = 0;
        let detailReads = 0;
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
            Stream.unwrap(
              PubSub.subscribe(signals).pipe(
                Effect.tap(() => Deferred.succeed(subscribed, undefined)),
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            ),
          [WS_METHODS.pullRequestsStack]: () =>
            Effect.sync(() => {
              stackReads += 1;
              return null;
            }),
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.sync(() => {
              detailReads += 1;
              return {
                ...actionReference,
                projectId: p2,
                repository: crossRef.repository,
                number: crossRef.number,
                state: "open",
                observedAt: 100,
              };
            }),
        });
        const { atoms, registry, runtime } = yield* makeTestRuntime(client);
        const stacks = createPullRequestStackAtomFamily(runtime, atoms.refreshes);
        const stackAtom = stacks({ environmentId: TARGET.environmentId, input: crossRef });
        const unmountStack = registry.mount(stackAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountStack));
        yield* Effect.promise(() => executeAtomQuery(registry, stackAtom));
        yield* Deferred.await(subscribed);
        const publishRefresh = makeRefreshStreamDriver(
          signals,
          registry,
          atoms.refreshes({ environmentId: TARGET.environmentId, input: {} }),
        );
        expect(stackReads).toBe(1);

        yield* publishRefresh(
          {
            revision: 1,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          1,
          [stackAtom],
        );
        expect(stackReads).toBe(2);

        yield* publishRefresh(
          {
            revision: 2,
            scope: {
              projectId: p4,
              projectIds: [p4],
              repositories: [{ host: "gitlab.example.com", repository: "acme/ops" }],
            },
            reason: "turn",
          },
          2,
          [stackAtom],
        );
        expect(stackReads).toBe(2);

        const detailAtom = atoms.detail({ environmentId: TARGET.environmentId, input: crossRef });
        const unmountDetail = registry.mount(detailAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountDetail));
        yield* Effect.promise(() => executeAtomQuery(registry, detailAtom));
        expect(detailReads).toBe(1);

        yield* publishRefresh(
          {
            revision: 3,
            scope: {
              projectId: p3,
              projectIds: [p3],
              repositories: [{ host: "github.example.com", repository: "acme/other" }],
            },
            reason: "turn",
          },
          3,
          [stackAtom, detailAtom],
        );
        expect(stackReads).toBe(2);

        yield* publishRefresh(
          {
            revision: 4,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          4,
          [stackAtom, detailAtom],
        );
        expect(stackReads).toBe(3);
        expect(detailReads).toBe(2);
      }),
    ),
);

it("matches Azure DevOps URL, legacy, shorthand, and selector panels against canonical mutation notifications", () => {
  const orgA = ProjectId.make("org-a");
  const orgB = ProjectId.make("org-b");
  const orgBLegacy = ProjectId.make("org-b-legacy");

  const azureMutation: PullRequestRefreshEvent = {
    revision: 2,
    scope: {
      projectId: orgB,
      projectIds: [orgB, orgBLegacy],
      repositories: [
        { host: "dev.azure.com", repository: "org-b/project/_git/web" },
        { host: "dev.azure.com", repository: "web" },
        { host: "org-b.visualstudio.com", repository: "web" },
      ],
      reference: {
        projectId: orgB,
        host: "dev.azure.com",
        repository: "org-b/project/_git/web",
        number: 7,
      },
    },
    reason: "mutation",
  };

  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      host: "dev.azure.com",
      repository: "org-b/project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-b/project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "org-b.visualstudio.com",
      repository: "project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "org-b.visualstudio.com",
      repository: "DefaultCollection/project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      host: "dev.azure.com",
      repository: "web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      repository: "web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgBLegacy,
      host: "org-b.visualstudio.com",
      repository: "web",
      number: 7,
    }),
  ).toBe(true);

  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      host: "dev.azure.com",
      repository: "org-b/project/_git/web",
      number: 8,
    }),
  ).toBe(false);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-a/project/_git/web",
      number: 7,
    }),
  ).toBe(false);

  expect(
    pullRequestRefreshMatchesStack(azureMutation, {
      projectId: orgA,
      host: "org-b.visualstudio.com",
      repository: "project/_git/web",
      number: 8,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesStack(azureMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-a/project/_git/web",
      number: 8,
    }),
  ).toBe(false);
  expect(pullRequestRefreshMatchesList(azureMutation, { projectId: orgB })).toBe(true);
  expect(
    pullRequestRefreshMatchesList(azureMutation, {
      projectId: orgBLegacy,
      host: "org-b.visualstudio.com",
    }),
  ).toBe(true);
  expect(pullRequestRefreshMatchesList(azureMutation, { projectId: orgA })).toBe(false);

  const shorthandMutation: PullRequestRefreshEvent = {
    revision: 3,
    scope: {
      projectId: orgB,
      projectIds: [orgB],
      repositories: [
        { host: "dev.azure.com", repository: "org-b/web/_git/web" },
        { host: "dev.azure.com", repository: "web" },
      ],
      reference: {
        projectId: orgB,
        host: "dev.azure.com",
        repository: "org-b/web/_git/web",
        number: 11,
      },
    },
    reason: "checks-rerun",
  };
  expect(
    pullRequestRefreshMatchesRef(shorthandMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-b/_git/web",
      number: 11,
    }),
  ).toBe(true);

  const otherOrgLegacy = ProjectId.make("other-org-legacy");
  const coldAzureMutation: PullRequestRefreshEvent = {
    revision: 4,
    scope: {
      projectId: orgB,
      repositories: [
        { host: "dev.azure.com", repository: "org-b/project/_git/web" },
        { host: "dev.azure.com", repository: "web" },
        { host: "org-b.visualstudio.com", repository: "web" },
      ],
      reference: {
        projectId: orgB,
        host: "dev.azure.com",
        repository: "org-b/project/_git/web",
        number: 7,
      },
    },
    reason: "mutation",
  };
  const orgBLegacyRef = {
    projectId: orgBLegacy,
    host: "org-b.visualstudio.com",
    repository: "web",
    number: 7,
  };
  const otherOrgLegacyRef = {
    projectId: otherOrgLegacy,
    host: "otherorg.visualstudio.com",
    repository: "web",
    number: 7,
  };
  expect(pullRequestRefreshMatchesRef(coldAzureMutation, orgBLegacyRef)).toBe(true);
  expect(pullRequestRefreshMatchesRef(coldAzureMutation, otherOrgLegacyRef)).toBe(false);
  expect(
    pullRequestRefreshMatchesRef(coldAzureMutation, {
      ...orgBLegacyRef,
      number: 8,
    }),
  ).toBe(false);
  expect(
    pullRequestRefreshMatchesStack(coldAzureMutation, {
      ...orgBLegacyRef,
      number: 8,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesStack(coldAzureMutation, {
      ...otherOrgLegacyRef,
      number: 8,
    }),
  ).toBe(false);
  expect(
    pullRequestRefreshMatchesList(coldAzureMutation, {
      projectId: orgBLegacy,
      host: "org-b.visualstudio.com",
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesList(coldAzureMutation, {
      projectId: otherOrgLegacy,
      host: "otherorg.visualstudio.com",
    }),
  ).toBe(false);
  expect(pullRequestRefreshMatchesListStats(coldAzureMutation, { refs: [orgBLegacyRef] })).toBe(
    true,
  );
  expect(pullRequestRefreshMatchesListStats(coldAzureMutation, { refs: [otherOrgLegacyRef] })).toBe(
    false,
  );
});

it.effect(
  "refreshes standalone preview and activity readers on same-host turns before serving project is known and narrows once preview answers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signals = yield* PubSub.unbounded<PullRequestRefreshSignal>();
        const subscribed = yield* Deferred.make<void>();
        const p1 = ProjectId.make("project-1");
        const p2 = ProjectId.make("project-2");
        const p3 = ProjectId.make("project-3");
        const p4 = ProjectId.make("project-4");
        const crossRef = {
          projectId: p1,
          host: "github.example.com",
          repository: "external/oss",
          number: 9,
        };
        let activityReads = 0;
        let previewCardReads = 0;
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
            Stream.unwrap(
              PubSub.subscribe(signals).pipe(
                Effect.tap(() => Deferred.succeed(subscribed, undefined)),
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            ),
          [WS_METHODS.pullRequestsActivity]: () =>
            Effect.sync(() => {
              activityReads += 1;
              return {
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
                reactions: [],
              };
            }),
          [WS_METHODS.pullRequestsPreview]: () =>
            Effect.sync(() => {
              previewCardReads += 1;
              return {
                projectId: p2,
                repository: crossRef.repository,
                number: crossRef.number,
                title: "External OSS PR",
                url: "https://github.example.com/external/oss/pull/9",
                author: null,
                state: "open",
                isDraft: false,
                createdAt: "2026-10-27T08:00:00Z",
                updatedAt: "2026-10-27T08:00:00Z",
                observedAt: 100,
              };
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const activityAtom = atoms.activity({
          environmentId: TARGET.environmentId,
          input: crossRef,
        });
        const unmountActivity = registry.mount(activityAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountActivity));
        yield* Effect.promise(() => executeAtomQuery(registry, activityAtom));
        yield* Deferred.await(subscribed);
        const publishRefresh = makeRefreshStreamDriver(
          signals,
          registry,
          atoms.refreshes({ environmentId: TARGET.environmentId, input: {} }),
        );
        expect(activityReads).toBe(1);

        yield* publishRefresh(
          {
            revision: 1,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          1,
          [activityAtom],
        );
        expect(activityReads).toBe(2);

        yield* publishRefresh(
          {
            revision: 2,
            scope: {
              projectId: p4,
              projectIds: [p4],
              repositories: [{ host: "gitlab.example.com", repository: "acme/ops" }],
            },
            reason: "turn",
          },
          2,
          [activityAtom],
        );
        expect(activityReads).toBe(2);

        const previewCardAtom = atoms.previewCard({
          environmentId: TARGET.environmentId,
          input: crossRef,
        });
        const unmountPreview = registry.mount(previewCardAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountPreview));
        yield* Effect.promise(() => executeAtomQuery(registry, previewCardAtom));
        expect(previewCardReads).toBe(1);

        yield* publishRefresh(
          {
            revision: 3,
            scope: {
              projectId: p3,
              projectIds: [p3],
              repositories: [{ host: "github.example.com", repository: "acme/other" }],
            },
            reason: "turn",
          },
          3,
          [activityAtom, previewCardAtom],
        );
        expect(activityReads).toBe(2);
        expect(previewCardReads).toBe(1);

        yield* publishRefresh(
          {
            revision: 4,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          4,
          [activityAtom, previewCardAtom],
        );
        expect(activityReads).toBe(3);
        expect(previewCardReads).toBe(2);
      }),
    ),
);

it.effect(
  "keeps cross-project linked summaries refreshable after alternate-routed rewrites and narrows on origin fallback",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signals = yield* PubSub.unbounded<PullRequestRefreshSignal>();
        const subscribed = yield* Deferred.make<void>();
        const p1 = ProjectId.make("project-1");
        const p2 = ProjectId.make("project-2");
        const p3 = ProjectId.make("project-3");
        const p4 = ProjectId.make("project-4");
        const crossRef = {
          projectId: p1,
          host: "github.example.com",
          repository: "external/oss",
          number: 9,
        };
        let alternateAvailable = true;
        let alternateReads = 0;
        let originReads = 0;
        const originClient = actionReplyClient({
          [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
            Stream.unwrap(
              PubSub.subscribe(signals).pipe(
                Effect.tap(() => Deferred.succeed(subscribed, undefined)),
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            ),
          [WS_METHODS.pullRequestsRouting]: () =>
            Effect.succeed({
              host: "github.example.com",
              provider: "github",
              viewer: "maria",
              accountId: "123",
              projectTitle: "Origin checkout P2",
              workspaceRoot: "/srv/p2",
            }),
          [WS_METHODS.pullRequestsSummary]: () =>
            Effect.sync(() => {
              originReads += 1;
              return {
                ...actionReference,
                projectId: p2,
                repository: crossRef.repository,
                number: crossRef.number,
                state: "open",
                observedAt: 200 + originReads,
              };
            }),
          [WS_METHODS.pullRequestsReportState]: () => Effect.void,
        });
        const localClient = actionReplyClient({
          [WS_METHODS.pullRequestsRoutingIdentity]: () =>
            Effect.succeed({
              host: "github.example.com",
              provider: "github",
              viewer: "maria",
              accountId: "123",
            }),
          [WS_METHODS.pullRequestsSummary]: () =>
            alternateAvailable
              ? Effect.sync(() => {
                  alternateReads += 1;
                  return {
                    ...actionReference,
                    projectId: ProjectId.make("local-project"),
                    repository: crossRef.repository,
                    number: crossRef.number,
                    state: "open",
                    observedAt: 100 + alternateReads,
                  };
                })
              : Effect.fail(
                  new PullRequestOperationError({
                    operation: "summary",
                    detail: "alternate unavailable",
                  }),
                ),
        });
        const { atoms, registry, runtime } = yield* makeTestRuntime(
          originClient,
          localClient,
          false,
          {},
          null,
          trustedRouting,
        );
        const linkedSummaries = createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes);
        const summaryAtom = linkedSummaries({
          environmentId: TARGET.environmentId,
          input: crossRef,
        });
        const unmountSummary = registry.mount(summaryAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountSummary));
        const routedSummary = yield* Effect.promise(() => executeAtomQuery(registry, summaryAtom));
        expect(routedSummary._tag).toBe("Success");
        if (routedSummary._tag === "Success") {
          expect(routedSummary.value.projectId).toBe(p1);
        }
        yield* Deferred.await(subscribed);
        const publishRefresh = makeRefreshStreamDriver(
          signals,
          registry,
          atoms.refreshes({ environmentId: TARGET.environmentId, input: {} }),
        );
        expect(alternateReads).toBe(1);
        expect(originReads).toBe(0);

        yield* publishRefresh(
          {
            revision: 1,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          1,
          [summaryAtom],
        );
        expect(alternateReads).toBe(2);
        expect(originReads).toBe(0);

        yield* publishRefresh(
          {
            revision: 2,
            scope: {
              projectId: p4,
              projectIds: [p4],
              repositories: [{ host: "gitlab.example.com", repository: "acme/ops" }],
            },
            reason: "turn",
          },
          2,
          [summaryAtom],
        );
        expect(alternateReads).toBe(2);
        expect(originReads).toBe(0);

        alternateAvailable = false;
        yield* publishRefresh(
          {
            revision: 3,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          3,
          [summaryAtom],
        );
        expect(originReads).toBe(1);
        const fallbackResult = registry.get(summaryAtom);
        expect(fallbackResult._tag).toBe("Success");
        if (fallbackResult._tag === "Success") {
          expect(fallbackResult.value.projectId).toBe(p2);
        }

        yield* publishRefresh(
          {
            revision: 4,
            scope: {
              projectId: p3,
              projectIds: [p3],
              repositories: [{ host: "github.example.com", repository: "acme/other" }],
            },
            reason: "turn",
          },
          4,
          [summaryAtom],
        );
        expect(originReads).toBe(1);

        yield* publishRefresh(
          {
            revision: 5,
            scope: {
              projectId: p2,
              projectIds: [p2],
              repositories: [{ host: "github.example.com", repository: "acme/api" }],
            },
            reason: "turn",
          },
          5,
          [summaryAtom],
        );
        expect(originReads).toBe(2);
      }),
    ),
);
it.effect(
  "shares one linked-thread refresh stream across pull request and issue atoms and skips identical emissions",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        let refreshSubscriptions = 0;
        const prReads = yield* Queue.unbounded<void>();
        const issueReads = yield* Queue.unbounded<void>();
        const linkSignals = yield* Queue.unbounded<number>();
        const linkSignalsConsumed = yield* Queue.unbounded<number>();
        const prSignals = yield* PubSub.unbounded<PullRequestRefreshSignal>();
        const client = actionReplyClient({
          [WS_METHODS.serverGetConfig]: () =>
            Effect.succeed({
              environment: { capabilities: { linkedThreadRefreshes: true } },
            }),
          [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(prSignals),
          [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: () => {
            refreshSubscriptions += 1;
            return Stream.fromQueue(linkSignals).pipe(
              Stream.rechunk(1),
              Stream.tap((value) => Queue.offer(linkSignalsConsumed, value)),
            );
          },
          [WS_METHODS.pullRequestsLinkedThreads]: () =>
            Effect.sync(() => {
              Queue.offerUnsafe(prReads, undefined);
              return { threads: [] };
            }),
          [WS_METHODS.issuesLinkedThreads]: () =>
            Effect.sync(() => {
              Queue.offerUnsafe(issueReads, undefined);
              return { threads: [] };
            }),
        });
        const { runtime, registry, supervisor } = yield* makeTestRuntime(client);
        registry.set(initialConfigs(TARGET.environmentId), {
          environment: { capabilities: { linkedThreadRefreshes: true } },
        });
        const pullRequests = createPullRequestEnvironmentAtoms(runtime);
        const issues = createIssueEnvironmentAtoms(runtime);
        const prLinkedAtom = pullRequests.linkedThreads({
          environmentId: TARGET.environmentId,
          input: actionReference,
        });
        const issueLinkedAtom = issues.linkedThreads({
          environmentId: TARGET.environmentId,
          input: {
            tracker: IssueTrackerKind.make("github"),
            host: "github.com",
            scope: "acme/web",
            key: "42",
          },
        });
        const unsubPr = registry.mount(prLinkedAtom);
        const unsubIssue = registry.mount(issueLinkedAtom);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unsubPr();
            unsubIssue();
          }),
        );

        yield* Queue.take(prReads);
        yield* Queue.take(issueReads);
        expect(refreshSubscriptions).toBe(1);

        yield* Queue.offer(linkSignals, 1);
        expect(yield* Queue.take(linkSignalsConsumed)).toBe(1);
        yield* Queue.take(prReads);
        yield* Queue.take(issueReads);
        expect(refreshSubscriptions).toBe(1);

        registry.set(initialConfigs(TARGET.environmentId), {
          environment: { capabilities: { linkedThreadRefreshes: true } },
        });
        yield* Queue.offer(linkSignals, 1);
        expect(yield* Queue.take(linkSignalsConsumed)).toBe(1);
        expect(yield* Queue.size(prReads)).toBe(0);
        expect(yield* Queue.size(issueReads)).toBe(0);

        yield* SubscriptionRef.set(supervisor.session, Option.some(session(client)));
        yield* Queue.take(prReads);
        yield* Queue.take(issueReads);
        expect(refreshSubscriptions).toBe(2);

        yield* Queue.offer(linkSignals, 1);
        expect(yield* Queue.take(linkSignalsConsumed)).toBe(1);
        yield* Queue.take(prReads);
        yield* Queue.take(issueReads);
        expect(yield* Queue.size(prReads)).toBe(0);
        expect(yield* Queue.size(issueReads)).toBe(0);
        expect(refreshSubscriptions).toBe(2);

        const publishRefresh = makeRefreshStreamDriver(
          prSignals,
          registry,
          pullRequests.refreshes({ environmentId: TARGET.environmentId, input: {} }),
        );
        const mounted = [prLinkedAtom, issueLinkedAtom];
        yield* publishRefresh(
          {
            revision: 1,
            scope: {
              projectId: actionReference.projectId,
              reference: { ...actionReference, number: 2 },
            },
            reason: "mutation",
          },
          1,
          mounted,
        );
        expect(yield* Queue.size(prReads)).toBe(0);
        expect(yield* Queue.size(issueReads)).toBe(0);

        yield* publishRefresh(
          {
            revision: 2,
            scope: { projectId: actionReference.projectId, reference: actionReference },
            reason: "mutation",
          },
          2,
          mounted,
        );
        yield* Queue.take(prReads);
        expect(yield* Queue.size(prReads)).toBe(0);
        expect(yield* Queue.size(issueReads)).toBe(0);
      }),
    ),
);
