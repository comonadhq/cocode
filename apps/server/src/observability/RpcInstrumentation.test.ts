import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  WS_METHODS,
  WsRpcGroup,
  type ServerSelfUpdateResult,
} from "@cocode/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as References from "effect/References";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { RpcInstrumentation, rpcInstrumentationLayer } from "./RpcInstrumentation.ts";

const stageMethod = WS_METHODS.serverStageUpdate;
const updateMethod = WS_METHODS.serverUpdateServer;
type UpdateRpc = Extract<
  RpcGroup.Rpcs<typeof WsRpcGroup>,
  { readonly _tag: typeof stageMethod | typeof updateMethod }
>;

const rpcs = RpcGroup.make(
  ...[...WsRpcGroup.requests.values()].filter(
    (rpc): rpc is UpdateRpc => rpc._tag === stageMethod || rpc._tag === updateMethod,
  ),
).middleware(RpcInstrumentation);

it.effect("[control:stage-keeps-grants] keeps the stage grant and omits telemetry", () =>
  Effect.gen(function* () {
    const input = { targetVersion: "1.2.3" };
    const staged = { ...input, method: "boot-service" } satisfies ServerSelfUpdateResult;
    const activated = { ...staged, updateId: "fixture-activation" };
    const stageTracing: boolean[] = [];
    const handlers = rpcs.toLayer({
      [stageMethod]: () =>
        Effect.map(References.TracerEnabled, (enabled) => {
          stageTracing.push(enabled);
          return staged;
        }),
      [updateMethod]: () => Effect.succeed(activated),
    });
    const client = RpcTest.makeClient(rpcs).pipe(
      Effect.provide(Layer.merge(handlers, rpcInstrumentationLayer)),
    );
    const operator = yield* client.pipe(
      Effect.provide(RpcAuthorization.layer([AuthOrchestrationOperateScope])),
    );
    expect(yield* operator[stageMethod](input).pipe(Effect.flip)).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredScope: AuthOrchestrationOperateScope,
      requiredPermission: AuthEnvironmentMaintainScope,
    });
    const maintainer = yield* client.pipe(
      Effect.provide(RpcAuthorization.layer([AuthEnvironmentMaintainScope])),
    );
    expect(yield* maintainer[stageMethod](input)).toEqual(staged);
    expect(yield* maintainer[updateMethod](input)).toEqual(activated);

    const metrics = yield* Metric.snapshot;
    expect(metrics.map(({ attributes }) => attributes?.method)).toEqual([
      updateMethod,
      updateMethod,
    ]);
    expect(stageTracing).toEqual([false]);
  }).pipe(
    Effect.scoped,
    Effect.provideService(Metric.MetricRegistry, new Map()),
    Effect.provideService(References.TracerEnabled, true),
  ),
);
