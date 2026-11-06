import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SharedContextWorkers from "./SharedContextWorkers.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SharedContext from "./SharedContext.ts";
import * as SharedContextStore from "./SharedContextStore.ts";
import * as SharedContextRelayClient from "./SharedContextRelayClient.ts";
import * as SharedContextCapture from "./SharedContextCapture.ts";
import * as DistillRunner from "./DistillRunner.ts";
import * as PiDistillDriver from "./PiDistillDriver.ts";
import * as SharedContextRoutineStore from "./SharedContextRoutineStore.ts";
import * as ProviderArtifactScanner from "./imports/ProviderArtifactScanner.ts";

const layerCapture = SharedContextCapture.layer.pipe(
  Layer.provideMerge(SharedContextStore.layer),
  Layer.provide(ProjectionStore.layer),
);

export const layerDistillRunner = DistillRunner.layerWithDrivers.pipe(
  Layer.provideMerge(PiDistillDriver.layer),
);

export const layer = SharedContext.layer.pipe(
  Layer.provideMerge(layerCapture),
  Layer.provideMerge(SharedContextRelayClient.layer),
  Layer.provideMerge(layerDistillRunner),
  Layer.provideMerge(SharedContextRoutineStore.layer),
  Layer.provide(ProviderArtifactScanner.layer),
  Layer.provide(ProjectionStore.layer),
);

export const layerWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register(
      "shared-context-sync",
      Effect.gen(function* () {
        yield* SharedContextWorkers.syncOnce;
        yield* SharedContextWorkers.captureOnce;
        yield* SharedContextWorkers.uploadOnce;
      }),
    );
    yield* scheduler.register(
      "shared-context-routine",
      SharedContextWorkers.routineOnce.pipe(Effect.asVoid),
    );
  }),
);
