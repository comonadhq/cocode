// A second CoCode server for scenarios that need another machine: its own CoCode home, the replay
// agent, and a pairing token for Settings > Connections > Add environment.
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { PeerLinkCreateInput } from "@cocode/contracts/peerLink";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";

import { APP_DIR, COCODE_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise } from "./cocode.ts";
import { ScenarioError } from "./shell.ts";
import { prepareHome, scenarioMachine, start } from "./start-app.ts";

/** Inside the first home, so its Git repositories go when the app stops. */
export const SECOND_HOME = `${COCODE_HOME}/second-environment`;

/** A second server on its own CoCode home, running until interrupted. `--dev-url` admits the web
 * origin through CORS and registers the replay agent; `paired` gets the Add environment input. */
const runSecondServer = Effect.fn("scenario.secondServer")(function* (
  devUrl: string,
  paired: (target: { readonly host: string; readonly token: string }) => void,
) {
  const node = yield* HostProcess.ExecutablePath;
  const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
  yield* prepareHome(SECOND_HOME);
  const token = yield* Deferred.make<string>();
  const server = yield* start({
    cwd: APP_DIR,
    command: node,
    args: [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      SECOND_HOME,
      "--dev-url",
      devUrl,
    ],
    env: yield* scenarioMachine(SECOND_HOME),
    onLine: (line) => {
      const value = /^Token:\s*(\S+)/.exec(line)?.[1];
      return value === undefined ? Effect.void : Deferred.succeed(token, value).pipe(Effect.asVoid);
    },
  });
  // A server that exits before printing its token never will: fail instead of waiting forever.
  const exited = server.exitCode.pipe(
    Effect.flatMap(
      (code) =>
        new ScenarioError({ message: `The second server exited with code ${code} at startup.` }),
    ),
  );
  paired({
    host: `http://127.0.0.1:${port}`,
    token: yield* Effect.raceFirst(Deferred.await(token), exited),
  });
  return yield* Effect.never;
});

const decodePairing = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);

const linkMachines = Effect.fn("scenario.linkMachines")(function* (
  origin: string,
  target: Omit<PeerLinkCreateInput, "pairingCode">,
) {
  const app = yield* rpcClient(COCODE_HOME, origin);
  const pairing = yield* makeState(SECOND_HOME).cli(["auth", "pairing", "create", "--json"]);
  const { credential } = yield* decodePairing(pairing.stdout);
  return yield* app["peerLinks.link"]({ ...target, pairingCode: credential });
}, Effect.scoped);

const unlinkMachine = Effect.fn("scenario.unlinkMachine")(
  function* (origin: string, environmentId: EnvironmentId) {
    const app = yield* rpcClient(COCODE_HOME, origin);
    yield* app["peerLinks.unlink"]({ environmentId });
  },
  Effect.scoped,
  // `stop` runs in a `finally`, so an error here would hide the error of the scenario.
  Effect.catchCause((cause) => Effect.logError("The scenario left its machine link.", cause)),
);

/**
 * Starts the second server for the web app at `devUrl`. `ready` settles with its pairing input.
 * `link` links the app's own server to it, and `stop` removes that link again.
 */
export function startSecondServer(devUrl: string) {
  const pairing = Promise.withResolvers<{ readonly host: string; readonly token: string }>();
  const server = Effect.runFork(
    runSecondServer(devUrl, pairing.resolve).pipe(
      Effect.scoped,
      Effect.provide([NodeServices.layer, NetService.layer]),
    ),
  );
  server.addObserver((exit) =>
    pairing.reject(
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : new Error("The second server stopped."),
    ),
  );
  let linked: EnvironmentId | undefined;
  return {
    ready: pairing.promise,
    link: async (options: Omit<PeerLinkCreateInput, "pairingCode" | "url">) => {
      const { host } = await pairing.promise;
      linked = (await runPromise(linkMachines(devUrl, { ...options, url: host }))).environmentId;
    },
    stop: async () => {
      if (linked !== undefined) await runPromise(unlinkMachine(devUrl, linked));
      await Effect.runPromise(Fiber.interrupt(server));
    },
  };
}
