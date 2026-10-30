// @effect-diagnostics anyUnknownInErrorContext:off layerMergeAllWithDependencies:off - Alchemy provider helpers expose framework-owned any requirements.
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Axiom from "@alchemy.run/axiom";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { PublishClientConfig, tokenDigest } from "./src/clientConfig.ts";
import * as RelayDb from "./src/db.ts";
import {
  axiomConfigured,
  MobileSourceMapsUploadCredentials,
  RelayObservability,
} from "./src/observability.ts";
import { isPreviewStage } from "./src/previewStages.ts";
import { PreviewTunnelSweep, PreviewTunnelSweepProvider } from "./src/previewTunnelSweep.ts";
import { ManagedEndpointZone, RelayApiZone, RelayDeploymentConfig } from "./src/zone.ts";
import * as RelayWorker from "./src/worker.ts";
import { applyRelayMigrations } from "./scripts/migrate-postgres.ts";

class RelayMigrationFailed extends Schema.TaggedError<RelayMigrationFailed>()(
  "RelayMigrationFailed",
  { cause: Schema.Defect() },
) {}

const axiomProvidersEnabled = Boolean(
  process.env.AXIOM_TOKEN?.trim() || process.env.AXIOM_API_TOKEN?.trim(),
);

export default Alchemy.Stack(
  "CoCodeRelay",
  {
    providers: axiomProvidersEnabled
      ? Layer.mergeAll(
          Axiom.providers(),
          Cloudflare.providers(),
          Drizzle.providers(),
          PreviewTunnelSweepProvider(),
        )
      : Layer.mergeAll(Cloudflare.providers(), Drizzle.providers(), PreviewTunnelSweepProvider()),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const hyperdrive = yield* RelayDb.RelayHyperdrive;
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (stage === "prod" && databaseUrl) {
      yield* Effect.tryPromise({
        try: () => applyRelayMigrations(databaseUrl),
        catch: (cause) => new RelayMigrationFailed({ cause }),
      }).pipe(Effect.orDie);
    }
    const managedEndpointZone = yield* ManagedEndpointZone.pipe(Effect.orDie);
    const relayApiZone = yield* RelayApiZone.pipe(Effect.orDie);
    const observability = (yield* axiomConfigured) ? yield* RelayObservability : null;
    const mobileSourceMapsUploadCredentials = yield* MobileSourceMapsUploadCredentials;
    const api = yield* RelayWorker.Api;
    if (isPreviewStage(stage)) {
      const { managedEndpointZoneName } = yield* RelayDeploymentConfig;
      yield* PreviewTunnelSweep("PreviewTunnelSweep", {
        stage,
        tunnelZoneName: managedEndpointZoneName,
        workerName: api.workerName,
      });
    }
    const mobileTracingUrl = observability?.traces.otelTracesEndpoint ?? "";
    const mobileTracingDataset = observability?.traces.name ?? "";
    const clientTracingUrl = observability?.traces.otelTracesEndpoint ?? "";
    const clientTracingDataset = observability?.traces.name ?? "";
    const mobileTracingToken = observability
      ? observability.mobileIngestToken.token
      : Redacted.make("");
    const clientTracingToken = observability
      ? observability.clientIngestToken.token
      : Redacted.make("");
    if (observability) {
      const mobileToken = observability.mobileIngestToken.token;
      const clientToken = observability.clientIngestToken.token;
      yield* PublishClientConfig({
        url: api.url,
        mobileTracingUrl,
        mobileTracingDataset,
        mobileTracingToken: mobileToken,
        clientTracingUrl,
        clientTracingDataset,
        clientTracingToken: clientToken,
        tokenDigest: Output.map(Output.all(mobileToken, clientToken), tokenDigest),
      });
    } else {
      const emptyToken = Redacted.make("");
      yield* PublishClientConfig({
        url: api.url,
        mobileTracingUrl,
        mobileTracingDataset,
        mobileTracingToken: emptyToken,
        clientTracingUrl,
        clientTracingDataset,
        clientTracingToken: emptyToken,
        tokenDigest: tokenDigest([emptyToken, emptyToken]),
      });
    }

    return {
      databaseName: "supabase",
      hyperdriveName: hyperdrive.name,
      workerName: api.workerName,
      url: api.url,
      relayApiZoneId: relayApiZone.zoneId,
      managedEndpointZoneId: managedEndpointZone.zoneId,
      mobileTracingUrl,
      mobileTracingDataset,
      mobileTracingToken,
      clientTracingUrl,
      clientTracingDataset,
      clientTracingToken,
      mobileLogsDataset: observability?.mobileLogs.name ?? "",
      mobileMetricsDataset: observability?.mobileMetrics.name ?? "",
      mobileSourceMapsBucket: observability?.mobileSourceMaps.bucketName ?? "",
      // The MOBILE_SOURCEMAPS_R2 secret for GitHub Actions and EAS Build.
      mobileSourceMapsUploadCredentials,
    };
  }).pipe(Effect.provide(RelayWorker.layer)),
);
