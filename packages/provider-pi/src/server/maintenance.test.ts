import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveProviderMaintenanceCapabilitiesEffect } from "@cocode/provider-core/server/maintenanceResolver";
import { PiMaintenanceResolver } from "./maintenance.ts";

const noSpawn = ChildProcessSpawner.make(() =>
  Effect.die("maintenance resolution should not spawn a process here"),
);

const resolveStandalone = Effect.fn("test.resolveStandalone")(function* (
  env: NodeJS.ProcessEnv,
  options?: { readonly quotedWrapper?: boolean; readonly settings?: unknown },
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cocode-pi-maintenance-" });
  const executable = (yield* HostProcess.Platform) === "win32" ? "pi.exe" : "pi";
  const releaseBinary = path.join(root, "pi release", executable);
  yield* fileSystem.makeDirectory(path.join(root, "pi release", "export-html"), {
    recursive: true,
  });
  yield* fileSystem.writeFileString(releaseBinary, "#!/bin/sh\n");
  yield* fileSystem.chmod(releaseBinary, 0o755);
  const binaryPath = options?.quotedWrapper ? path.join(root, "bin", executable) : releaseBinary;
  if (options?.quotedWrapper) {
    yield* fileSystem.makeDirectory(path.dirname(binaryPath));
    yield* fileSystem.writeFileString(binaryPath, `#!/bin/sh\nexec "/opt/pi release/pi" "$@"\n`);
    yield* fileSystem.chmod(binaryPath, 0o755);
  }
  const agentDir = path.join(root, "agent");
  if (options?.settings !== undefined) {
    yield* fileSystem.makeDirectory(agentDir);
    yield* fileSystem.writeFileString(
      path.join(agentDir, "settings.json"),
      JSON.stringify(options.settings),
    );
  }
  return yield* resolveProviderMaintenanceCapabilitiesEffect(PiMaintenanceResolver, {
    binaryPath,
    env: { PATH: "", PI_CODING_AGENT_DIR: agentDir, ...env },
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, {
      ...fileSystem,
      realPath: (file) => fileSystem.realPath(file === "/opt/pi release/pi" ? releaseBinary : file),
    }),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
  );
});

it.layer(NodeServices.layer)("PiMaintenanceResolver", (it) => {
  it.effect(
    "[control:sync-fix-53846-explicit] respects explicit Pi self update commands for a standalone release",
    () =>
      Effect.gen(function* () {
        assert.isNull((yield* resolveStandalone({})).update);
        assert.isNull((yield* resolveStandalone({}, { quotedWrapper: true })).update);
        const configured = yield* resolveStandalone({ PI_SELF_UPDATE_COMMAND: "my-updater" });
        assert.deepEqual(configured.update?.args, ["update", "--self"]);
        const fromSettings = yield* resolveStandalone(
          {},
          { settings: { selfUpdateCommand: ["my-updater"] } },
        );
        assert.deepEqual(fromSettings.update?.args, configured.update?.args);
        const malformed = yield* resolveStandalone({}, { settings: { selfUpdateCommand: true } });
        assert.isNull(malformed.update);
      }).pipe(Effect.scoped),
  );
});
