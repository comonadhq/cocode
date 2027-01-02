#!/usr/bin/env node
import * as NodeZlib from "node:zlib";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { writeFakeCli } from "@cocode/provider-testing/fakeCli";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import { readUserLoginShell } from "@cocode/shared/shell";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ScenarioError } from "./shell.ts";

const BASE_WEB_PORT = 5733;
const REPLAY = { instanceId: "devReplay", model: "showcase" };
const REAL_PROVIDERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "githubCopilot",
  "grok",
  "muse",
  "pi",
  "opencode",
  "antigravity",
];

/**
 * Where a scenario serves a fake Linear API; nothing listens there unless one does. Each checkout
 * has its own port, so runs in two checkouts do not collide.
 */
export const SCENARIO_LINEAR_PORT =
  14_000 + (NodeZlib.crc32(new URL(import.meta.url).pathname) % 1_000);

/** Captures must not depend on, or show, the machine that made them. */
export const SCENARIO_MACHINE_ENV = {
  COCODE_ENVIRONMENT_LABEL: "Scenario",
  COCODE_ENVIRONMENT_MACHINE_KIND: "laptop",
  COCODE_LINEAR_API_URL: `http://127.0.0.1:${SCENARIO_LINEAR_PORT}/graphql`,
};

const encodeSettings = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const prepareHome = Effect.fn("startApp.prepareHome")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.remove(home, { recursive: true, force: true });
  yield* fs.makeDirectory(path.join(home, "userdata"), { recursive: true });
  yield* fs.makeDirectory(path.join(home, "bin"));
  // Editor discovery is cached, so the recording shim must exist before the server starts.
  writeFakeCli({
    directory: path.join(home, "bin"),
    name: "cursor",
    source: [
      'import { renameSync, writeFileSync } from "node:fs";',
      "const lines = process.argv.slice(2).map((arg) => `${arg}\\n`);",
      'const temp = new URL("../editor-args.txt.tmp", import.meta.url);',
      'writeFileSync(temp, lines.join(""));',
      'renameSync(temp, new URL("../editor-args.txt", import.meta.url));',
    ].join("\n"),
  });
  const noModel = writeFakeCli({
    directory: path.join(home, "bin"),
    name: "no-model",
    source: 'process.stderr.write("scenarios run no model\\n");\nprocess.exit(1);',
  });
  yield* fs.writeFileString(
    path.join(home, "userdata/settings.json"),
    yield* encodeSettings({
      defaultModelSelection: REPLAY,
      providerInstances: Object.fromEntries(
        REAL_PROVIDERS.map((driver) => [
          driver,
          {
            driver,
            enabled: false,
            ...(driver === "codex" ? { config: { binaryPath: noModel } } : {}),
          },
        ]),
      ),
    }),
  );
});

const POSIX_SHELLS = ["bash", "dash", "ksh", "sh", "zsh"];

/**
 * The machine that a scenario's server sees: its own user folder, so no account of this machine is
 * in reach, and a login shell that reports this PATH, because the server puts that PATH first.
 */
export const scenarioMachine = Effect.fn("startApp.scenarioMachine")(function* (
  home: string,
  accountShell = readUserLoginShell() ?? "/bin/sh",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isWindows = (yield* HostProcess.Platform) === "win32";
  const { PATH = "" } = yield* HostProcess.Environment;
  const user = path.join(home, "user");
  yield* fs.makeDirectory(user, { recursive: true });
  yield* fs.writeFileString(
    path.join(user, ".gitconfig"),
    "[user]\n\tname = Scenario\n\temail = scenario@example.invalid\n",
  );
  const shell = POSIX_SHELLS.includes(path.basename(accountShell)) ? accountShell : "/bin/sh";
  const loginShell = path.join(home, "login-shell", path.basename(shell));
  if (!isWindows) {
    yield* fs.makeDirectory(path.dirname(loginShell), { recursive: true });
    yield* fs.writeFileString(
      loginShell,
      `#!/bin/sh\nif [ "$1" = "-ilc" ]; then exec /bin/sh -c "$2"; fi\nexec "${shell}" "$@"\n`,
      { mode: 0o755 },
    );
  }
  return {
    PATH: [path.join(home, "bin"), PATH].join(isWindows ? ";" : ":"),
    HOME: user,
    USERPROFILE: isWindows ? user : undefined,
    SHELL: isWindows ? undefined : loginShell,
    COCODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    ...SCENARIO_MACHINE_ENV,
  };
});

/**
 * Removes all but `userdata`, kept for looking into a failed run. Scenarios put Git repositories
 * anywhere in the home, and CoCode's storage cleanup never deletes a worktree that holds one.
 */
const removeDemoProjects = Effect.fn("startApp.removeDemoProjects")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const name of yield* fs.readDirectory(home)) {
    if (name === "userdata") continue;
    yield* fs
      .remove(path.join(home, name), { recursive: true, force: true })
      .pipe(Effect.ignore({ log: true }));
  }
});

/** Starts a process in the caller's scope and hands each line it prints to `onLine`. */
export const start = Effect.fn("startApp.start")(function* (input: {
  readonly cwd: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly onLine: (line: string) => Effect.Effect<void, never, FileSystem.FileSystem>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // An interrupted e2e worker exits without waiting for this scope. The child has its own process
  // group, so it would outlive the worker and still run while the app removes its home.
  let pid: number | undefined;
  const killOnExit = () => {
    if (pid === undefined) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  // Registered before the spawn, so it is only lifted once the child has ended.
  yield* Effect.acquireRelease(
    Effect.sync(() => process.on("exit", killOnExit)),
    () => Effect.sync(() => process.off("exit", killOnExit)),
  );
  const child = yield* spawner.spawn(
    ChildProcess.make(input.command, [...input.args], {
      cwd: input.cwd,
      env: input.env,
      extendEnv: false,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
      forceKillAfter: "5 seconds",
    }),
  );
  pid = child.pid;
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(input.onLine),
    Effect.ignore,
    Effect.forkScoped,
  );
  return child;
});

export const startApp = Effect.fn("startApp")(function* (input: {
  readonly surface: "web" | "mobile";
  readonly home: string;
  readonly ports: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const net = yield* NetService.NetService;
  const node = yield* HostProcess.ExecutablePath;
  const checkout = yield* HostProcess.WorkingDirectory;
  const hostEnvironment = yield* HostProcess.Environment;
  yield* prepareHome(input.home);
  // Registered before the processes start, so it runs once they have ended.
  yield* Effect.addFinalizer(() =>
    removeDemoProjects(input.home).pipe(Effect.ignore({ log: true })),
  );
  const env = { ...hostEnvironment, ...(yield* scenarioMachine(input.home)) };
  const devRunner = (mode: string, args: ReadonlyArray<string>) => [
    "scripts/dev-runner.ts",
    mode,
    "--home-dir",
    input.home,
    "--no-seed",
    ...args,
  ];

  if (input.surface === "web") {
    // e2e opens the app at this host, so the web server is told to bind exactly it. Left to its
    // default, `localhost`, it binds ::1 alone on machines that resolve the name to IPv6 first.
    const [host = "", webPort = ""] = input.ports;
    const origin = `http://${host}:${webPort}`;
    const serverPort = String(yield* net.reserveLoopbackPort());
    const token = yield* (yield* SecureRandom.SecureRandom).uuidV4();
    const credential = `${token}${token}`.replaceAll("-", "");
    // The fixture can retry this credential even if a session response was lost.
    yield* fs.writeFileString(path.join(input.home, "browser-dev-token"), credential, {
      mode: 0o600,
    });
    const ports = ["--port", serverPort, "--dev-url", origin];
    const webEnv = { ...env, COCODE_PORT_OFFSET: String(Number(webPort) - BASE_WEB_PORT) };
    const server = yield* start({
      cwd: checkout,
      command: node,
      args: devRunner("dev:server", ports),
      env: {
        ...webEnv,
        COCODE_DEV_ALLOWED_ORIGINS: origin,
        COCODE_DEV_AUTH_TOKEN: credential,
      },
      onLine: (line) => (line.includes("pairingUrl:") ? Effect.void : Console.log(line)),
    });
    const web = yield* start({
      cwd: checkout,
      command: node,
      args: devRunner("dev:web", [...ports, "--", "--host", host]),
      env: webEnv,
      onLine: Console.log,
    });
    const boundElsewhere = Effect.gen(function* () {
      const elsewhere = host === "::1" ? "127.0.0.1" : "::1";
      if (yield* net.hasListenerOnHost(Number(webPort), host)) return yield* Effect.never;
      if (!(yield* net.hasListenerOnHost(Number(webPort), elsewhere))) {
        return yield* new ScenarioError({ message: "The web server is not listening yet." });
      }
      yield* Console.error(
        `The web server listens on ${elsewhere}:${webPort}, not on ${host}: it ignored --host.`,
      );
      return 1;
    }).pipe(
      // oxlint-disable-next-line cocode/no-unbounded-retry -- polls until the web server binds somewhere; raced against the server and web exit codes below
      Effect.retry({
        schedule: Schedule.spaced("1 second"),
        while: (error) => error._tag === "ScenarioError",
      }),
    );
    return yield* Effect.raceAll([server.exitCode, web.exitCode, boundElsewhere]);
  }

  // The device is another machine: the server listens on every interface, and Metro serves the
  // dev client its JavaScript. Tests mint their own pairing links, so the startup one is dropped.
  const [serverPort = "", metroPort = "", host = ""] = input.ports;
  const server = yield* start({
    cwd: checkout,
    command: node,
    args: devRunner("dev:server", ["--host", "0.0.0.0", "--port", serverPort]),
    env,
    onLine: (line) => (line.includes("pairingUrl:") ? Effect.void : Console.log(line)),
  });
  const listening = net.hasListenerOnHost(Number(serverPort), "127.0.0.1").pipe(
    Effect.filterOrFail(
      (listening) => listening,
      () => new ScenarioError({ message: "The server is not listening yet." }),
    ),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 600 }),
  );
  const exited = server.exitCode.pipe(
    Effect.flatMap(
      (code) =>
        new ScenarioError({
          message: `The mobile scenario server exited with code ${code} before listening.`,
        }),
    ),
  );
  yield* Effect.raceFirst(listening, exited);
  const metro = yield* start({
    cwd: path.join(checkout, "apps/mobile"),
    command: "npx",
    args: ["expo", "start", "--dev-client", "--scheme", "cocode-dev", "--lan", "--port", metroPort],
    env: {
      ...env,
      HOME: hostEnvironment.HOME,
      APP_VARIANT: "development",
      CI: "1",
      EXPO_NO_METRO_LAZY: "1",
      REACT_NATIVE_PACKAGER_HOSTNAME: host,
    },
    onLine: Console.log,
  });
  return yield* Effect.raceFirst(server.exitCode, metro.exitCode);
});

const command = Command.make(
  "start-app",
  {
    surface: Argument.Literals("surface", ["web", "mobile"]).pipe(
      Argument.withDescription(
        "web: server and Vite. mobile: server on every interface and Metro.",
      ),
    ),
    home: Argument.String("cocode-home").pipe(Argument.withDescription("CoCode home to recreate.")),
    ports: Argument.String("port").pipe(
      Argument.withDescription(
        "web: <host> <web-port>. mobile: <server-port> <metro-port> <host>.",
      ),
      Argument.variadic(),
    ),
  },
  (input) =>
    startApp(input).pipe(
      Effect.flatMap((exitCode) =>
        Effect.sync(() => {
          process.exitCode = Number(exitCode) || 1;
        }),
      ),
    ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide([NodeServices.layer, NodeCrypto.layer, NetService.layer]),
    NodeRuntime.runMain,
  );
}
