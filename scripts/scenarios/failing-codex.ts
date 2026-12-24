import {
  type ProviderInstanceConfig,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@cocode/contracts/providerInstance";
import { writeFakeCli } from "@cocode/provider-testing/fakeCli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { COCODE_HOME } from "../e2e.config.ts";
import { rpcClient } from "./cocode.ts";
import { ScenarioError } from "./shell.ts";

const CODEX = ProviderInstanceId.make("codex");

/**
 * Turns on Codex, the default title model, with a command that fails each request with `error`.
 * Returns the restore.
 */
export const enableFailingCodex = Effect.fn("scenario.enableFailingCodex")(function* (
  origin: string,
  error: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(COCODE_HOME, "failing-codex");
  const binaryPath = writeFakeCli({
    directory,
    name: "codex",
    env: { TITLE_ERROR: error },
    source: `if (process.argv.slice(-3).join(" ") === "mcp list --json") {
  process.stdout.write("[]");
} else {
  process.stderr.write(process.env.TITLE_ERROR);
  process.exitCode = 1;
}`,
  });
  const client = yield* rpcClient(COCODE_HOME, origin);
  const { providerInstances } = yield* client["server.getSettings"]({});
  const previous = providerInstances[CODEX];
  if (previous === undefined) {
    return yield* new ScenarioError({ message: "The scenario home has no Codex provider." });
  }
  const save = (instance: ProviderInstanceConfig) => ({
    patch: {},
    providerInstanceMutation: { operation: "upsert" as const, instanceId: CODEX, instance },
  });
  yield* client["server.updateSettings"](
    save({ driver: ProviderDriverKind.make("codex"), enabled: true, config: { binaryPath } }),
  );
  yield* client.subscribeServerConfig({}).pipe(
    Stream.filter((event) =>
      (event.type === "snapshot"
        ? event.config.providers
        : event.type === "providerStatuses"
          ? event.payload.providers
          : []
      ).some((provider) => provider.instanceId === CODEX && provider.enabled),
    ),
    Stream.runHead,
  );
  return Effect.gen(function* () {
    const client = yield* rpcClient(COCODE_HOME, origin);
    yield* client["server.updateSettings"](save(previous));
    yield* fs.remove(directory, { recursive: true });
  }).pipe(
    Effect.scoped,
    // The restore runs in a `finally`, so an error here would hide the error of the scenario.
    Effect.catchCause((cause) => Effect.logError("The scenario left Codex failing.", cause)),
  );
}, Effect.scoped);
