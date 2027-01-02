import { DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE } from "@cocode/contracts/desktopBootstrap";
import type { ServerSelfUpdateCapability } from "@cocode/contracts/environment";
import {
  ServerSelfUpdateError,
  type ServerSelfUpdateInput,
  type ServerSelfUpdateProgressEvent,
  type ServerSelfUpdateProgressStage,
  type ServerSelfUpdateResult,
  type ServerUpdateRefusal,
} from "@cocode/contracts/server";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import { CLI_RELEASE_BASE_URL_ENV, cliReleaseChannelOf } from "@cocode/shared/cliRelease";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { resolveNewestVersion } from "../cli/update.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as DesktopUpdateMarker from "../desktopUpdate/DesktopUpdateMarker.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import {
  ensurePinnedRuntimeInstalled,
  pinnedRuntimePaths,
  PinnedRuntimePreflightBlockedError,
  prunePinnedRuntimes,
} from "./pinnedRuntime.ts";
import { readAlwaysOn } from "./alwaysOn.ts";
import { bootServiceProgramOf, bootServiceUnitPath } from "./bootService.ts";
import { runStagedServicePreflight } from "./servicePreflight.ts";
import * as ServiceLauncherClient from "./serviceLauncherClient.ts";
import {
  compareExactServiceVersions,
  decodeServiceUnit,
  isExactServiceVersion,
} from "./serviceProtocol.ts";
import { withReleaseFeedAuth } from "./releaseFeedAuth.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateRefusal } from "../policy/managedUpdates.ts";

const isPreflightBlocked = Schema.is(PinnedRuntimePreflightBlockedError);

export function resolveServerSelfUpdateCapability(input: {
  readonly desktopManaged: boolean;
  readonly launcherManaged: boolean;
}): ServerSelfUpdateCapability | null {
  if (input.desktopManaged) return "desktop-managed" as const;
  return input.launcherManaged ? ("boot-service" as const) : null;
}

export class ServerSelfUpdate extends Context.Service<
  ServerSelfUpdate,
  {
    readonly stage: (
      input: ServerSelfUpdateInput,
    ) => Effect.Effect<ServerSelfUpdateResult, ServerSelfUpdateError>;
    readonly update: (
      input: ServerSelfUpdateInput,
      reportProgress?: (
        stage: ServerSelfUpdateProgressStage,
      ) => Effect.Effect<void, ServerSelfUpdateError>,
      onHandoffAccepted?: () => Effect.Effect<void>,
    ) => Effect.Effect<ServerSelfUpdateResult, ServerSelfUpdateError>;
    readonly commitDesktopUpdate: (
      requestId: string,
      onHandoffAccepted?: () => Effect.Effect<void>,
    ) => Effect.Effect<never, ServerSelfUpdateError>;
  }
>()("cocode/cloud/selfUpdate/ServerSelfUpdate") {}

// Nightlies ship several times a day, and every client config carries the list.
const MAX_REFUSED_UPDATES = 20;

/** Releases background staging refused until a restart. Clients can offer an older one than the
 * newest, so each is kept. Client configs carry them. */
export class RefusedUpdates extends Context.Service<
  RefusedUpdates,
  SubscriptionRef.SubscriptionRef<ReadonlyArray<ServerUpdateRefusal>>
>()("cocode/cloud/selfUpdate/RefusedUpdates") {}

export const layerRefusedUpdates = Layer.effect(
  RefusedUpdates,
  SubscriptionRef.make<ReadonlyArray<ServerUpdateRefusal>>([]),
);

/**
 * A server starting from the runtime its launcher settled on means runtimes left by earlier
 * updates can go. The boot service says so through its IPC context. The SSH launcher and the
 * install script's `cocode` start this home's pinned runtime directly, without one.
 */
export const pruneRuntimes = Effect.fn("cloud.server_self_update.prune")(function* (input: {
  readonly baseDir: string;
  readonly managed: boolean;
  readonly staged?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const executablePath = yield* HostProcess.ExecutablePath;
  const { entryPath } = pinnedRuntimePaths(path, input.baseDir, packageJson.version, platform);
  // The executable path is resolved, so it names the real path of a symlinked CoCode home.
  const realEntryPath = yield* fs.realPath(entryPath).pipe(Effect.orElseSucceed(() => entryPath));
  if (!input.managed && executablePath !== entryPath && executablePath !== realEntryPath) {
    return [];
  }
  const unitPath = yield* bootServiceUnitPath();
  // A stopped service's unit still names the launcher runtime it will start.
  const unit =
    unitPath === undefined
      ? Option.none<string>()
      : yield* fs.readFile(unitPath).pipe(Effect.map(decodeServiceUnit), Effect.option);
  const program = Option.flatMapNullishOr(unit, bootServiceProgramOf);
  // The unit may name it through another spelling of a symlinked CoCode home.
  const references = Option.isNone(program)
    ? []
    : [
        program.value,
        yield* fs.realPath(program.value).pipe(Effect.orElseSucceed(() => program.value)),
      ];
  const removed = yield* prunePinnedRuntimes({
    baseDir: input.baseDir,
    keep: input.staged === undefined ? [packageJson.version] : [packageJson.version, input.staged],
    ...(input.managed && input.staged === undefined
      ? { preserveUpdateFor: packageJson.version }
      : {}),
    references,
  });
  if (removed.length > 0) {
    yield* Effect.logInfo("Removed unused cocode runtimes.", { versions: removed });
  }
  return removed;
});

export const make = Effect.fn("cloud.server_self_update.make")(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const desktopAppUpdate = yield* DesktopAppUpdate.DesktopAppUpdate;
  const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const httpClient = yield* HttpClient.HttpClient;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const releaseBaseUrl = Option.getOrUndefined(
    yield* Config.String(CLI_RELEASE_BASE_URL_ENV).pipe(Config.option),
  );
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const installing = yield* Ref.make(false);
  const refusedUpdates = yield* RefusedUpdates;

  yield* pruneRuntimes({ baseDir: serverConfig.baseDir, managed: launcher.managed }).pipe(
    Effect.forkScoped,
  );

  const capability: ServerSelfUpdateCapability | null =
    serverConfig.mode === "desktop" ? "desktop-managed" : launcher.managed ? "boot-service" : null;
  const failWith = (reason: string, cause?: unknown) =>
    cause === undefined
      ? new ServerSelfUpdateError({ reason })
      : new ServerSelfUpdateError({ reason, cause });

  const runUpdate = Effect.fn("cloud.server_self_update.update")(function* (
    input: ServerSelfUpdateInput,
    action: "stage" | "activate",
    reportProgress: (
      stage: ServerSelfUpdateProgressStage,
    ) => Effect.Effect<void, ServerSelfUpdateError> = () => Effect.void,
    onHandoffAccepted: () => Effect.Effect<void> = () => Effect.void,
  ) {
    const policyRefusal = managedUpdateRefusal(policy.document);
    if (policyRefusal !== undefined) {
      return yield* failWith(policyRefusal);
    }
    const stageOnly = action === "stage" || input.stageOnly === true;
    if (capability === "desktop-managed") {
      if (!stageOnly && desktopAppUpdate.available) {
        return yield* desktopAppUpdate.run(reportProgress, {
          targetVersion: input.targetVersion,
        });
      }
      return yield* failWith(
        "This server is managed by the CoCode desktop app on its machine; update the desktop app to update it.",
      );
    }
    const launcherProtocol = launcher.protocol;
    if (capability === null || launcherProtocol === undefined) {
      return yield* failWith(
        "Remote updates require the CoCode background service. Run `cocode service install` on the server machine.",
      );
    }

    const targetVersion = input.targetVersion.trim();
    if (!isExactServiceVersion(targetVersion)) {
      return yield* failWith(`'${targetVersion}' is not an exact cocode version.`);
    }
    // The pinned runtime lock serializes preparation. A click can wait for staging, but only
    // one request may hand off to the launcher.
    const prepareAndActivate = Effect.gen(function* () {
      yield* reportProgress("downloading");
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir: serverConfig.baseDir,
        version: targetVersion,
        fs,
        path,
        runner,
        httpClient: yield* withReleaseFeedAuth(httpClient),
        platform,
        arch,
        releaseBaseUrl,
        validate: (runtime) =>
          runStagedServicePreflight({
            runner,
            runtime,
            targetVersion,
            databasePath: serverConfig.dbPath,
            launcherProtocol,
          }),
      }).pipe(
        Effect.mapError((error) => {
          if (error._tag === "PinnedRuntimePreflightBlockedError") {
            return failWith(error.reason, error);
          }
          const downloadFailure = [
            error.httpStatus === undefined ? undefined : `HTTP ${error.httpStatus}`,
            error.downloadHost === undefined ? undefined : `from ${error.downloadHost}`,
          ]
            .filter((part) => part !== undefined)
            .join(" ");
          return failWith(
            `Could not prepare cocode@${targetVersion} while ${error.step}${downloadFailure ? ` (${downloadFailure})` : ""}.`,
            error,
          );
        }),
      );

      if (stageOnly) {
        return { targetVersion, method: "boot-service" as const };
      }
      yield* reportProgress("installing");
      const updateId = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const clearWaitMarker = yield* DesktopUpdateMarker.publish(
            path.join(serverConfig.baseDir, "runtime", DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE),
          ).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.catch(() =>
              Effect.logWarning("Could not publish the server update wait marker").pipe(
                Effect.as(Effect.void),
              ),
            ),
          );
          return yield* launcher.requestUpdate({ targetVersion, dbPath: serverConfig.dbPath }).pipe(
            Effect.tapError((error) =>
              error._tag === "ServiceLauncherRejectedError" ? clearWaitMarker : Effect.void,
            ),
            Effect.mapError((error) =>
              failWith(
                error._tag === "ServiceLauncherRejectedError"
                  ? error.reason
                  : "Could not ask the service launcher to activate the prepared update.",
                error,
              ),
            ),
            Effect.tap(() => onHandoffAccepted()),
          );
        }),
      );

      yield* Effect.logInfo("Server update prepared; handing off to the service launcher.", {
        updateId,
        targetVersion,
        runtimePath: paths.entryPath,
      });
      return { targetVersion, method: "boot-service" as const, updateId };
    });
    if (stageOnly) {
      if (yield* Ref.get(installing)) {
        return yield* failWith("A server update is already in progress.");
      }
      return yield* prepareAndActivate;
    }
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (yield* Ref.getAndSet(installing, true)) {
          return yield* failWith("A server update is already in progress.");
        }
        return yield* restore(prepareAndActivate).pipe(
          Effect.onError(() => Ref.set(installing, false)),
        );
      }),
    );
  });

  const channel = cliReleaseChannelOf(packageJson.version);
  if (
    capability === "boot-service" &&
    launcher.protocol !== undefined &&
    serverConfig.devUrl === undefined &&
    channel !== "preview" &&
    managedUpdateRefusal(policy.document) === undefined
  ) {
    let staged: string | undefined;
    // A refused runtime is deleted, so staging it again would download it every hour.
    let refused: string | undefined;
    // Releases from before `untilRestart` do not say whether a refusal lasts. They check the
    // launcher the way this build does, so this build's own preflight tells when that is why.
    const launcherRefusesUntilRestart = runStagedServicePreflight({
      runner,
      runtime: pinnedRuntimePaths(path, serverConfig.baseDir, packageJson.version, platform),
      targetVersion: packageJson.version,
      databasePath: serverConfig.dbPath,
      launcherProtocol: launcher.protocol,
    }).pipe(
      Effect.as(false),
      Effect.catch((error) =>
        Effect.succeed(isPreflightBlocked(error) && error.untilRestart === true),
      ),
    );
    const stageLatest = Effect.fn("cloud.server_self_update.stage_latest")(function* () {
      if ((yield* readAlwaysOn(secrets)) !== true) return;
      if (yield* Ref.get(installing)) return;
      const targetVersion = yield* resolveNewestVersion(channel);
      if (
        !isExactServiceVersion(targetVersion) ||
        targetVersion === refused ||
        compareExactServiceVersions(targetVersion, staged ?? packageJson.version) <= 0
      )
        return;
      yield* runUpdate({ targetVersion }, "stage").pipe(
        Effect.tapError((error) =>
          Effect.gen(function* () {
            if (!isPreflightBlocked(error.cause)) return;
            refused = targetVersion;
            if (!(error.cause.untilRestart ?? (yield* launcherRefusesUntilRestart))) return;
            yield* SubscriptionRef.update(refusedUpdates, (refusals) =>
              [...refusals, { targetVersion, reason: error.reason }].slice(-MAX_REFUSED_UPDATES),
            );
          }),
        ),
      );
      staged = targetVersion;
      yield* Effect.logInfo("Server update ready to install.", { targetVersion });
      if (!(yield* Ref.get(installing))) {
        yield* pruneRuntimes({ baseDir: serverConfig.baseDir, managed: true, staged });
      }
    });
    yield* forkParked(
      stageLatest().pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not stage a server update.", { reason: error.message }),
        ),
        Effect.repeat(Schedule.spaced("1 hour")),
        Effect.delay("1 minute"),
      ),
    );
  }

  return ServerSelfUpdate.of({
    // The shared operation owns the span.
    stage: Effect.fnUntraced(function* (input: ServerSelfUpdateInput) {
      return yield* runUpdate(input, "stage");
    }),
    update: Effect.fnUntraced(function* (
      ...[input, reportProgress, onHandoffAccepted]: Parameters<
        ServerSelfUpdate["Service"]["update"]
      >
    ) {
      return yield* runUpdate(input, "activate", reportProgress, onHandoffAccepted);
    }),
    commitDesktopUpdate: Effect.fn("ServerSelfUpdate.commitDesktopUpdate")(
      function (requestId, onHandoffAccepted) {
        return desktopAppUpdate.commit(requestId, onHandoffAccepted);
      },
    ),
  });
});

export const layer = Layer.effect(ServerSelfUpdate, make()).pipe(
  Layer.provide(ProcessRunner.layer),
);

// The update outlives client sockets; progress offers to a closed queue are ignored.
export const updateProgressStream = (
  selfUpdate: ServerSelfUpdate["Service"],
  input: ServerSelfUpdateInput,
) =>
  Stream.callback<ServerSelfUpdateProgressEvent, ServerSelfUpdateError>((queue) => {
    const offer = (event: ServerSelfUpdateProgressEvent) =>
      Queue.offer(queue, event).pipe(Effect.ignore);

    return selfUpdate
      .update(input, (stage) => offer({ type: "progress", stage }))
      .pipe(
        Effect.flatMap((result) => offer({ type: "complete", result })),
        Effect.catchTags({
          ServerSelfUpdateError: (error) => Queue.fail(queue, error).pipe(Effect.ignore),
        }),
        Effect.andThen(Queue.end(queue).pipe(Effect.ignore)),
        Effect.forkDetach,
      );
  });
