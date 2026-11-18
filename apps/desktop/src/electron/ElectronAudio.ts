// @effect-diagnostics nodeBuiltinImport:off -- Electron exposes the owned utility by PID.
// @effect-diagnostics globalTimers:off -- The shared restart deadline outlives individual IPC callers.
import * as NodeProcess from "node:process";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { app, type Details, type Event } from "electron";

class AudioServiceRestartError extends Schema.TaggedError<AudioServiceRestartError>()(
  "AudioServiceRestartError",
  { cause: Schema.Defect() },
) {}

const AUDIO_SERVICE = "audio.mojom.AudioService";
let pendingRestart: Promise<boolean> | undefined;

export const restart = Effect.fn("ElectronAudio.restart")(function* () {
  if ((yield* HostProcess.Platform) !== "linux") return false;
  return yield* Effect.tryPromise({
    try: () => {
      if (pendingRestart) return pendingRestart;
      const audio = app
        .getAppMetrics()
        .find((process) => process.type === "Utility" && process.serviceName === AUDIO_SERVICE);
      if (!audio || audio.pid <= 0) return Promise.resolve(false);

      pendingRestart = new Promise<boolean>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          app.removeListener("child-process-gone", onGone);
        };
        const onGone = (_event: Event, details: Details) => {
          if (details.type !== "Utility" || details.serviceName !== AUDIO_SERVICE) return;
          cleanup();
          resolve(true);
        };
        const timer = setTimeout(() => {
          cleanup();
          resolve(false);
        }, 5_000);
        app.on("child-process-gone", onGone);
        try {
          const stillOwned = app
            .getAppMetrics()
            .some(
              (process) =>
                process.pid === audio.pid &&
                process.creationTime === audio.creationTime &&
                process.type === "Utility" &&
                process.serviceName === AUDIO_SERVICE,
            );
          if (!stillOwned) {
            cleanup();
            resolve(false);
            return;
          }
          NodeProcess.kill(audio.pid, "SIGTERM");
        } catch (cause) {
          cleanup();
          reject(cause);
        }
      }).finally(() => {
        pendingRestart = undefined;
      });
      return pendingRestart;
    },
    catch: (cause) => new AudioServiceRestartError({ cause }),
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not restart the audio service", cause).pipe(Effect.as(false)),
    ),
  );
});
