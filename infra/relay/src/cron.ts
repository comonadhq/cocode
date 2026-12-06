import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as CliLogin from "./auth/CliLogin.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as HostRequests from "./environments/HostRequests.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";
import * as McpClientSnapshots from "./mcpClients/McpClientSnapshots.ts";

export const runRelayMaintenanceCron = Effect.fn("relay.cron.prune_expired_state")(function* () {
  yield* Effect.all(
    [
      DpopProofs.DpopProofReplay.pipe(
        Effect.flatMap((dpopProofs) => dpopProofs.pruneExpired),
        Effect.andThen(
          Effect.all([AgentActivityRows.AgentActivityRows, DateTime.now]).pipe(
            Effect.flatMap(([activityRows, now]) =>
              activityRows.pruneTerminal({
                updatedBefore: DateTime.formatIso(DateTime.subtract(now, { minutes: 30 })),
              }),
            ),
          ),
        ),
        Effect.andThen(
          DeliveryAttempts.DeliveryAttempts.pipe(
            Effect.flatMap((attempts) => attempts.pruneExpired),
          ),
        ),
        Effect.andThen(
          McpClientSnapshots.McpClientSnapshots.pipe(
            Effect.flatMap((snapshots) => snapshots.prune),
          ),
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
