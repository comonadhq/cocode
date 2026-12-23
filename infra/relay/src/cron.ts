import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Unify from "effect/Unify";

import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as Devices from "./agentActivity/Devices.ts";
import * as LiveActivities from "./agentActivity/LiveActivities.ts";
import * as CliLogin from "./auth/CliLogin.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as EnvironmentCredentials from "./environments/EnvironmentCredentials.ts";
import * as EnvironmentLinks from "./environments/EnvironmentLinks.ts";
import * as HostRequests from "./environments/HostRequests.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";
import * as McpClientSnapshots from "./mcpClients/McpClientSnapshots.ts";

export const runRelayMaintenanceCron = Effect.fn("relay.cron.prune_expired_state")(function* () {
  yield* Effect.all(
    [
      Effect.partition(
        [
          DpopProofs.DpopProofReplay.use((proofs) => proofs.pruneExpired),
          AgentActivityRows.AgentActivityRows.use((rows) => rows.prune),
          DeliveryAttempts.DeliveryAttempts.use((attempts) => attempts.pruneExpired),
          McpClientSnapshots.McpClientSnapshots.use((snapshots) => snapshots.prune),
          LiveActivities.LiveActivities.use((activities) => activities.clearExpiredAggregates),
          Devices.Devices.use((devices) => devices.pruneTokenless),
          EnvironmentLinks.EnvironmentLinks.use((links) => links.pruneRevoked),
          EnvironmentCredentials.EnvironmentCredentials.use(
            (credentials) => credentials.pruneRevoked,
          ),
        ],
        (cleanup) => Unify.unify(cleanup),
        { concurrency: 2 },
      ).pipe(
        Effect.flatMap(([, failures]) =>
          failures.length > 0
            ? Effect.logWarning("Failed to prune expired relay state", {
                failures: failures.map((failure) => failure._tag),
              })
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to prune expired relay state", { cause }),
        ),
      ),
      CliLogin.pruneExpiredCliLoginCodes().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to prune expired CLI login codes", { cause }),
        ),
      ),
      HostRequests.HostRequests.pipe(
        Effect.flatMap((requests) => requests.pruneExpired),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to prune expired host requests", { cause }),
        ),
      ),
      ManagedEndpointReaper.ManagedEndpointReaper.pipe(
        Effect.flatMap((reaper) => reaper.sweep.pipe(Effect.timeout("2 minutes"))),
        Effect.tap((result) =>
          result.scanned > 0
            ? Effect.logInfo("Finished managed tunnel cleanup", result)
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to clean up inactive managed tunnels", { cause }),
        ),
      ),
      AgentActivityPublisher.AgentActivityPublisher.pipe(
        Effect.flatMap((publisher) => publisher.endIdleLiveActivities),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to end idle Live Activities", { cause }),
        ),
      ),
    ],
    { concurrency: 4, discard: true },
  );
});
