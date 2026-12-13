import { ProviderDriverKind } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  readWrapperScript,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolutionContext,
} from "@cocode/provider-core/server/maintenanceResolver";
import { expandHomePath } from "@cocode/provider-core/server/pathExpansion";
import * as HostProcess from "@cocode/shared/HostProcess";

import { piHome } from "./usage.ts";

const DRIVER_KIND = ProviderDriverKind.make("pi");
const NPM_PACKAGE_NAME = "@earendil-works/pi-coding-agent";

const packageManaged = makePackageManagedProviderMaintenanceResolver({
  provider: DRIVER_KIND,
  npmPackageName: NPM_PACKAGE_NAME,
  mise: { tool: "pi" },
  nativeUpdate: { args: ["update", "--self"] },
});

const decodePiGlobalSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ selfUpdateCommand: Schema.optional(Schema.Array(Schema.String)) }),
  ),
);

const hasConfiguredSelfUpdateCommand = Effect.fn("PiMaintenance.hasConfiguredSelfUpdateCommand")(
  function* (context: ProviderMaintenanceResolutionContext) {
    if (context.env.PI_SELF_UPDATE_COMMAND?.trim()) return true;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = piHome(context.env, yield* HostProcess.HomeDirectory, context.platform);
    const agentDir = context.env.PI_CODING_AGENT_DIR
      ? expandHomePath(context.env.PI_CODING_AGENT_DIR, home)
      : path.join(home, ".pi", "agent");
    const settings = yield* fileSystem
      .readFileString(path.join(agentDir, "settings.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    const command = Option.getOrUndefined(decodePiGlobalSettings(settings))?.selfUpdateCommand;
    return Boolean(command?.[0]?.trim());
  },
);

const isBunBinaryRelease = Effect.fn("PiMaintenance.isBunBinaryRelease")(function* (
  commandPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hasExportHtml = (binary: string) =>
    fileSystem.realPath(binary).pipe(
      Effect.flatMap((real) => fileSystem.exists(path.join(path.dirname(real), "export-html"))),
      Effect.orElseSucceed(() => false),
    );
  if (yield* hasExportHtml(commandPath)) return true;
  const script = yield* readWrapperScript(commandPath);
  if (!script.startsWith("#!")) return false;
  const match = /^[ \t]*exec[ \t]+(?:"(\/[^"\n]+)"|'(\/[^'\n]+)'|(\/\S+))/m.exec(script);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  return target !== undefined && (yield* hasExportHtml(target));
});

const resolvePiProviderMaintenance = Effect.fn("resolvePiProviderMaintenance")(function* (
  context: ProviderMaintenanceResolutionContext | null,
) {
  const capabilities = yield* packageManaged.resolve(context);
  const update = capabilities.update;
  if (
    !context ||
    update?.lockKey !== `${DRIVER_KIND}-native` ||
    !(yield* isBunBinaryRelease(update.executable)) ||
    (yield* hasConfiguredSelfUpdateCommand(context))
  ) {
    return capabilities;
  }
  return makeManualOnlyProviderMaintenanceCapabilities({
    provider: DRIVER_KIND,
    packageName: NPM_PACKAGE_NAME,
    installPath: context.realCommandPath,
  });
});

export const PiMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: resolvePiProviderMaintenance,
};
