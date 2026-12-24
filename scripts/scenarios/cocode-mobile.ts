import { test as base } from "@e2e-dev/mobile";
import * as HostProcess from "@cocode/shared/HostProcess";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { APP_DIR, MOBILE, MOBILE_COCODE_HOME } from "../e2e.config.ts";
import { run, ScenarioError } from "./shell.ts";
import { makeState, runPromise, type CoCodeState } from "./cocode.ts";
import { rememberServer } from "./serverState.ts";

const SCHEME = "cocode-dev";

export interface MobileT3 extends CoCodeState {
  readonly open: () => Promise<void>;
}

const decodePrepared = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ fingerprint: Schema.String })),
);

const devClientPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  const prepared = yield* run(
    yield* HostProcess.ExecutablePath,
    ["scripts/mobile-native-client.ts", "ensure", "ios", "--prepare"],
    { cwd: APP_DIR },
  );
  const { fingerprint } = yield* decodePrepared(prepared.stdout.trim().split("\n").at(-1) ?? "");
  return path.join(
    yield* HostProcess.HomeDirectory,
    ".cache/cocode/native-clients/artifacts/ios/development",
    fingerprint,
    "CoCodeDev.app",
  );
});

/** Installs the client. iOS keeps saved connections in the keychain, so each run resets it. */
const prepareSimulator = Effect.fn("scenario.prepareSimulator")(function* (simulator: string) {
  const node = yield* HostProcess.ExecutablePath;
  yield* run(node, ["scripts/mobile-native-client.ts", "ensure", "ios", simulator], {
    cwd: APP_DIR,
  });
  yield* run("xcrun", ["simctl", "keychain", simulator, "reset"]);
});

// A leased device is wiped when it returns to the pool, so one install and pairing last the run.
let installed = false;
let paired = false;

export const test = base.extend<{ cocode: MobileT3 }>({
  cocode: async ({ app, device, screen }, use) => {
    const { state, cli, cleanup } = makeState(MOBILE_COCODE_HOME, {
      COCODE_PORT: String(MOBILE.serverPort),
    });
    const restore = await runPromise(rememberServer(MOBILE_COCODE_HOME));
    const pairingUrl = Effect.gen(function* () {
      const origin = `http://${MOBILE.host}:${MOBILE.serverPort}`;
      const pairing = ["auth", "pairing", "create", "--ttl", "15m", "--label", "scenario"];
      const created = yield* cli([...pairing, "--base-url", origin]);
      const url = /Pair URL:\s*(\S+)/.exec(`${created.stdout}\n${created.stderr}`)?.[1];
      return url ?? (yield* new ScenarioError({ message: "The server printed no pairing URL." }));
    });
    await use({
      ...state,
      open: async () => {
        if (!installed) {
          if (MOBILE.device === undefined) {
            await device.installApp(await runPromise(devClientPath));
          } else {
            await runPromise(prepareSimulator(MOBILE.device));
          }
          installed = true;
        }
        // Each scenario starts on a clean app. The pairing stays, because it is in the keychain.
        if (MOBILE.device !== undefined) await app.clearState();
        // iOS asks before a link opens another app.
        const openLink = async (url: string) => {
          await device.openLink(url, { app: MOBILE.appId });
          await device.alert("accept").catch(() => {});
        };
        const metro = encodeURIComponent(`http://${MOBILE.host}:${MOBILE.metroPort}`);
        await openLink(
          `${SCHEME}://expo-development-client/?url=${metro}&disableOnboarding=1&disableFab=1&disableAutoLaunch=1`,
        );
        if (paired) return;
        await expect(screen.getByRole("button", "Add environment")).toBeVisible({
          timeout: 240_000,
        });
        const query = new URLSearchParams({
          pairingUrl: await runPromise(pairingUrl),
          autoConnect: "1",
        });
        await openLink(`${SCHEME}://connections/new?${query.toString()}`);
        paired = true;
      },
    }).finally(() => runPromise(cleanup.pipe(Effect.ensuring(restore))));
  },
});

export const IOS = { platforms: ["ios"] } as const;
