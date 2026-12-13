// @effect-diagnostics nodeBuiltinImport:off -- The service launcher starts before the CLI runtime.
import * as NodeFS from "node:fs";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeModule from "node:module";
import * as NodeSea from "node:sea";
import * as NodeURL from "node:url";
import { prepareProcessLegacyIdentity } from "@cocode/shared/legacyIdentity";
import { isEntrypoint } from "./entrypoint.ts";

prepareProcessLegacyIdentity();

async function runCliMain() {
  if (!NodeSea.isSea()) {
    const { runCliCommand } = await import("./binMain.ts");
    await runCliCommand();
    return;
  }

  const require = NodeModule.createRequire(import.meta.url);
  const cliUrl = NodeURL.pathToFileURL(require.resolve(process.execPath)).href;
  const hook = NodeModule.registerHooks({
    load(url, context, next) {
      if (url !== cliUrl) return next(url, context);
      return {
        format: "module",
        source: new Uint8Array(NodeSea.getRawAsset("binMain.mjs")),
        shortCircuit: true,
      };
    },
  });
  let cli: unknown;
  try {
    cli = require(process.execPath);
  } finally {
    hook.deregister();
  }
  if (
    typeof cli !== "object" ||
    cli === null ||
    !("runCliCommand" in cli) ||
    typeof cli.runCliCommand !== "function"
  ) {
    throw new TypeError("The embedded CLI must export runCliCommand.");
  }
  await cli.runCliCommand();
}

function ignoreOutputError(): void {}

if (
  isEntrypoint({
    moduleUrl: import.meta.url,
    entryPath: process.argv[1],
    runtimeMain: import.meta.main,
  })
) {
  process.stdout.on("error", ignoreOutputError);
  process.stderr.on("error", ignoreOutputError);
  if (HostProcess.Platform.defaultValue() === "linux") {
    try {
      NodeFS.writeFileSync("/proc/self/comm", "cocode");
    } catch (cause) {
      if (!(cause instanceof Error && "code" in cause)) throw cause;
    }
  }
  if (process.argv[2] === "__service-launcher" && process.argv.length === 3) {
    const { runServiceLauncherCli } = await import("./cli/serviceLauncher.ts");
    await runServiceLauncherCli();
  } else if (process.argv[2] === "__process-launcher") {
    // Single executables host the launcher here; other builds run it with `node -e`.
    const { run } = await import("@effect/platform-node-shared/NodeChildProcessProxy");
    run();
  } else {
    await runCliMain();
  }
}
