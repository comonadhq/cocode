// @effect-diagnostics anyUnknownInErrorContext:off layerMergeAllWithDependencies:off - Alchemy provider helpers expose framework-owned any requirements.
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Effect from "effect/Effect";
import * as Config from "effect/Config";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { PublishClientConfig } from "./src/clientConfig.ts";
import * as RelayDb from "./src/db.ts";
import { isPreviewStage } from "./src/previewStages.ts";
import { PreviewTunnelSweep, PreviewTunnelSweepProvider } from "./src/previewTunnelSweep.ts";
import { ManagedEndpointZone, RelayApiZone, RelayDeploymentConfig } from "./src/zone.ts";
import * as RelayWorker from "./src/worker.ts";
import { applyRelayMigrations } from "./scripts/migrate-postgres.ts";

class RelayMigrationFailed extends Schema.TaggedError<RelayMigrationFailed>()(
  "RelayMigrationFailed",
  { cause: Schema.Defect() },
) {}

export default Alchemy.Stack(
  "CoCodeRelay",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      Drizzle.providers(),
      PreviewTunnelSweepProvider(),
    ),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const hyperdrive = yield* RelayDb.RelayHyperdrive;
    const databaseUrl = yield* Config.String("DATABASE_URL").pipe(
      Config.withDefault(""),
      Config.map((value) => value.trim()),
    );
    if (stage === "prod" && databaseUrl) {
      yield* Effect.tryPromise({
        try: () => applyRelayMigrations(databaseUrl),
        catch: (cause) => new RelayMigrationFailed({ cause }),
      }).pipe(Effect.orDie);
    }
    const managedEndpointZone = yield* ManagedEndpointZone.pipe(Effect.orDie);
    const relayApiZone = yield* RelayApiZone.pipe(Effect.orDie);
    const api = yield* RelayWorker.Api;
    if (isPreviewStage(stage)) {
      const { managedEndpointZoneName } = yield* RelayDeploymentConfig;
      yield* PreviewTunnelSweep("PreviewTunnelSweep", {
        stage,
        tunnelZoneName: managedEndpointZoneName,
        workerName: api.workerName,
      });
    }
    yield* PublishClientConfig({ url: api.url });

    return {
      databaseName: "supabase",
      hyperdriveName: hyperdrive.name,
      workerName: api.workerName,
      url: api.url,
      relayApiZoneId: relayApiZone.zoneId,
      managedEndpointZoneId: managedEndpointZone.zoneId,
    };
  }).pipe(Effect.provide(RelayWorker.layer)),
);
