import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import {
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@cocode/contracts/orchestrationV2";
import * as IdAllocator from "@cocode/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@cocode/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

it.effect.each(["expired", "resolved"] as const)(
  "responds only to resolved requests and preserves feedback (%s)",
  (status) => {
    const threadId = ThreadId.make("thread-runtime-request-expired");
    const providerSessionId = ProviderSessionId.make("provider-session-runtime-request-expired");
    const requestId = RuntimeRequestId.make("request-expired");
    const respondToRuntimeRequest = vi.fn(
      (_input: ProviderAdapter.ProviderAdapterRuntimeRequestResponseInput) => Effect.void,
    );
    const getSession = vi.fn(() =>
      Effect.succeedSome({
        respondToRuntimeRequest,
      } as never),
    );
    const projection = {
      runtimeRequests: [
        {
          id: requestId,
          nodeId: NodeId.make("node-runtime-request-expired"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "command",
          status,
          responseCapability: {
            type: "live",
            providerSessionId,
          },
          createdAt: DateTime.makeUnsafe("2026-07-29T00:00:00.000Z"),
          resolvedAt: DateTime.makeUnsafe("2026-07-29T00:00:01.000Z"),
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const layerConfig = ServerConfig.layerTest(process.cwd(), {
      prefix: "cocode-runtime-request-",
    }).pipe(Layer.provideMerge(layerNode));
    const layerDb = SqlitePersistence.layerMemory.pipe(Layer.provideMerge(layerConfig));
    const layerStores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
      Layer.provideMerge(layerDb),
    );
    const layerEventSink = EventSink.layer.pipe(Layer.provideMerge(layerStores));
    const layerSessionBase = Layer.mergeAll(
      CommandOutputHub.layer,
      IdAllocator.layer,
      McpProviderSessions.layer,
      McpSessionRegistryTestkit.layer,
      ProviderAdapterRegistry.layerFromAdapters([]),
      ProviderInstanceRegistry.layerEmpty,
      ProviderInstallationGate.layer,
      ThreadViewers.layer,
      AgentPullRequestEnds.layer,
      GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer), Layer.provide(ProcessRunner.layer)),
      ThreadCommandExecutor.layer,
    ).pipe(Layer.provideMerge(layerEventSink));
    const layerSessionDeps = ProviderEventIngestor.layer.pipe(Layer.provideMerge(layerSessionBase));
    const layerProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.map(ProjectionStore.ProjectionStoreV2, (base) =>
        ProjectionStore.ProjectionStoreV2.of({
          ...base,
          getRuntimeRequest: (_threadId, id) =>
            Effect.succeed(projection.runtimeRequests.find((request) => request.id === id)),
        }),
      ),
    ).pipe(Layer.provide(layerStores));
    const layerSessionManager = Layer.effect(
      ProviderSessionManager.ProviderSessionManagerV2,
      Effect.map(ProviderSessionManager.ProviderSessionManagerV2, (base) =>
        ProviderSessionManager.ProviderSessionManagerV2.of({
          ...base,
          get: getSession,
        }),
      ),
    ).pipe(Layer.provide(ProviderSessionManager.layer.pipe(Layer.provide(layerSessionDeps))));
    const layerTest = RuntimeRequestService.layer.pipe(
      Layer.provide(Layer.mergeAll(layerProjectionStore, layerSessionManager)),
    );

    return Effect.gen(function* () {
      const service = yield* RuntimeRequestService.RuntimeRequestServiceV2;
      const response = service.respond({
        threadId,
        providerSessionId,
        requestId,
        decision: "decline",
        feedback: "Use an explicit path.",
      });
      if (status === "resolved") {
        yield* response;
        assert.deepEqual(respondToRuntimeRequest.mock.calls, [
          [
            {
              requestId,
              decision: "decline",
              feedback: "Use an explicit path.",
            },
          ],
        ]);
        return;
      }
      const error = yield* response.pipe(Effect.flip);

      assert.equal(error.reason, "request-not-ready");
      assert.equal(
        error.message,
        `Runtime request ${requestId} on thread ${threadId} is not ready for response execution.`,
      );
      assert.isUndefined(error.cause);
      assert.equal(getSession.mock.calls.length, 0);
      assert.equal(respondToRuntimeRequest.mock.calls.length, 0);
    }).pipe(Effect.provide(layerTest));
  },
);
