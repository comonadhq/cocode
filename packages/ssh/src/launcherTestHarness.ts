// @effect-diagnostics nodeBuiltinImport:off - Executes the generated remote launcher in an isolated shell with fake commands and clock.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import {
  issueRemotePairingToken,
  launchOrReuseRemoteServer,
  type RemoteCoCodeRunnerOptions,
} from "./tunnel.ts";

export const captureLauncherFor = Effect.fn("test.captureLauncher")(function* (
  runner: RemoteCoCodeRunnerOptions,
  request: "launch" | "pairing" = "launch",
) {
  let script = "";
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag === "StandardCommand") {
        const stdin = command.options.stdin;
        if (typeof stdin === "object" && "stream" in stdin && Stream.isStream(stdin.stream)) {
          script = yield* stdin.stream.pipe(Stream.decodeText(), Stream.mkString);
        }
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(123),
        stdout: Stream.make(
          new TextEncoder().encode(
            request === "launch" ? '{"remotePort":3773}\n' : '{"credential":"fixture"}\n',
          ),
        ),
        stderr: Stream.empty,
        all: Stream.empty,
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
  const target = { alias: "test", hostname: "test.invalid", username: null, port: null };
  const provideFixture = Effect.provide(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );
  if (request === "launch")
    yield* launchOrReuseRemoteServer(target, undefined, runner).pipe(provideFixture);
  else yield* issueRemotePairingToken(target, undefined, runner).pipe(provideFixture);
  return script;
});

export const captureLauncher = captureLauncherFor({ nodeScriptPath: "/fake/server.ts" });

export function runLauncher(
  script: string,
  options: {
    readonly marker?: unknown;
    readonly ipv6Runtime?: boolean;
    readonly launchLocks?: {
      readonly lock?: string;
      readonly breakLock?: string;
      readonly releaseAt?: number;
    };
    readonly lockWritesFailUntil?: number;
    readonly allowFailure?: boolean;
    readonly archive?: boolean;
    readonly clearMarkerOnReady?: boolean;
    readonly recordedKind?: "managed" | "external";
    readonly clockJump?: number;
    readonly readyAt?: number;
    readonly initialPort?: number;
    readonly publishAfterFirstRuntimeRead?: boolean;
    readonly ownerUntil?: number;
    readonly runningArchiveVersion?: string;
    readonly staleRuntimeStart?: boolean;
    readonly allowReplacement?: boolean;
    readonly pairingScript?: string;
  },
) {
  const root = NodeURL.fileURLToPath(new URL("../../../", import.meta.url));
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-ssh-launcher-"));
  try {
    const bin = NodePath.join(home, "bin");
    const runtime = NodePath.join(home, ".cocode/runtime");
    const runtimeRecord = NodePath.join(home, ".cocode/userdata/server-runtime.json");
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(runtime, { recursive: true });
    const markerPath = NodePath.join(runtime, "desktop-update-in-progress");
    if (options.marker)
      NodeFS.writeFileSync(
        markerPath,
        typeof options.marker === "string" ? options.marker : JSON.stringify(options.marker),
      );
    NodeFS.writeFileSync(NodePath.join(home, "clock"), "0");
    NodeFS.writeFileSync(NodePath.join(home, "events"), "");
    const executable = (name: string, body: string) =>
      NodeFS.writeFileSync(NodePath.join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, {
        mode: 0o755,
      });
    NodeFS.writeFileSync(
      NodePath.join(home, "clock.cjs"),
      `
const fs = require('node:fs');
Date.now = () => Number(fs.readFileSync(process.env.HOME + '/clock', 'utf8'));
`,
    );
    executable(
      options.archive ? "test-node" : "node",
      `
case "\${2:-}" in
  */.cocode)
    NOW="$(cat "$HOME/clock")"
    [ -n "$TEST_OWNER_UNTIL" ] && [ "$NOW" -lt "$TEST_OWNER_UNTIL" ] ;;
  */server-runtime.json)
    # A started server publishes its runtime record, which the launch waits for.
    # The fake nohup runs in the background, so wait for it instead of racing it.
    if [ -e "$HOME/picked-port" ]; then
      while [ ! -e "$HOME/started-server" ]; do /bin/sleep 0.01; done
    fi
    if [ -e "$HOME/started-server" ]; then
      printf 'record %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"
      printf '%s 5999' "$(cat "$HOME/started-server")"
      exit 0
    fi
    if [ "$TEST_IPV6_RUNTIME" = 1 ]; then
      exec "$TEST_REAL_NODE" "$@"
    fi
    NOW="$(cat "$HOME/clock")"
    printf 'runtime %s\\n' "$NOW" >> "$HOME/events"
    if [ "$NOW" -ge "$TEST_READY_AT" ] || [ -e "$2" ]; then printf '%s %s' "$TEST_SERVER_PID" 4888
    elif [ "$TEST_PUBLISH_AFTER_FIRST_READ" = 1 ]; then
      mkdir -p "\${2%/*}"
      printf '{}' > "$2"
      rm -f "$HOME/.cocode/runtime/desktop-update-in-progress"
      exit 1
    elif [ -n "$TEST_INITIAL_PORT" ]; then printf '%s %s' "$TEST_SERVER_PID" "$TEST_INITIAL_PORT"
    else exit 1; fi ;;
  */port)
    printf 'start %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"
    touch "$HOME/picked-port"
    printf 5999 ;;
  [0-9]*)
    NOW="$(cat "$HOME/clock")"
    printf 'probe %s %s\\n' "$2" "$NOW" >> "$HOME/events"
    if [ "$TEST_IPV6_RUNTIME" = 1 ] && [ "$2" = 4888 ]; then [ "$5" = "::1" ]; exit; fi
    [ "$2" = 5999 ] || { [ "$2" = 4888 ] && { [ "$NOW" -ge "$TEST_READY_AT" ] || [ -e "$HOME/.cocode/userdata/server-runtime.json" ]; }; } ;;
  */desktop-update-in-progress)
    printf 'marker %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"
    exec "$TEST_REAL_NODE" --require "$HOME/clock.cjs" "$@" ;;
  *) exec "$TEST_REAL_NODE" --require "$HOME/clock.cjs" "$@" ;;
esac`,
    );
    executable(
      "sleep",
      `awk -v seconds="$1" '{ printf "%.0f", $1 + seconds * 1000 }' "$HOME/clock" > "$HOME/clock.next"
mv "$HOME/clock.next" "$HOME/clock"
if [ "$TEST_CLEAR_MARKER" = 1 ] && [ "$(cat "$HOME/clock")" -ge "$TEST_READY_AT" ]; then
  rm -f "$HOME/.cocode/runtime/desktop-update-in-progress"
fi
if [ -n "$TEST_CLOCK_JUMP" ] && [ ! -e "$HOME/jumped" ]; then
  printf '%s' "$TEST_CLOCK_JUMP" > "$HOME/clock"
  touch "$HOME/jumped"
fi
if [ -n "$TEST_RELEASE_LOCKS_AT" ] && [ ! -e "$HOME/released-locks" ] && [ "$(cat "$HOME/clock")" -ge "$TEST_RELEASE_LOCKS_AT" ]; then
  rm -f "$HOME/.cocode/ssh-launch/.launch.lock" "$HOME/.cocode/ssh-launch/.launch.lock.break"
  touch "$HOME/released-locks"
fi`,
    );
    executable("nohup", 'printf "%s" "$$" > "$HOME/started-server"');
    executable(
      "ps",
      `if [ "$*" = "-ww -o args= -p $TEST_SERVER_PID" ]; then
  printf '/bin/sh %s/.cocode/ssh-launch/test-target/run-cocode.sh serve --host 127.0.0.1 --port 5999\\n' "$HOME"
  exit 0
fi
if [ "$*" = "-p $TEST_SERVER_PID -o lstart=" ]; then
  printf 'Mon Jan  1 00:00:00 2024\\n'
  exit 0
fi
PATH=/usr/bin:/bin exec ps "$@"`,
    );
    const sshLaunchDir = NodePath.join(home, ".cocode/ssh-launch");
    if (options.launchLocks) {
      NodeFS.mkdirSync(sshLaunchDir, { recursive: true });
      if (options.launchLocks.lock !== undefined)
        NodeFS.writeFileSync(NodePath.join(sshLaunchDir, ".launch.lock"), options.launchLocks.lock);
      if (options.launchLocks.breakLock !== undefined)
        NodeFS.writeFileSync(
          NodePath.join(sshLaunchDir, ".launch.lock.break"),
          options.launchLocks.breakLock,
        );
    }
    if (options.recordedKind) {
      const state = NodePath.join(home, ".cocode/ssh-launch/test-target");
      NodeFS.mkdirSync(state, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(state, "pid"), String(process.pid));
      NodeFS.writeFileSync(NodePath.join(state, "port"), "5999");
      NodeFS.writeFileSync(NodePath.join(state, "managed"), options.recordedKind);
      const runner = script.split("cat >\"$RUNNER_NEXT\" <<'SH'\n")[1]?.split("\nSH\n")[0];
      if (!runner) throw new Error("runner missing");
      const recordedRunner =
        options.runningArchiveVersion === undefined
          ? runner
          : runner.replace(
              "COCODE_ARCHIVE_VERSION='1.2.3'",
              `COCODE_ARCHIVE_VERSION='${options.runningArchiveVersion}'`,
            );
      NodeFS.writeFileSync(NodePath.join(state, "run-cocode.sh"), recordedRunner + "\n", {
        mode: 0o700,
      });
    }
    if (options.runningArchiveVersion !== undefined) {
      NodeFS.mkdirSync(NodePath.dirname(runtimeRecord), { recursive: true });
      NodeFS.writeFileSync(
        runtimeRecord,
        JSON.stringify({
          version: 1,
          pid: process.pid,
          port: 5999,
          origin: "http://127.0.0.1:5999",
          startedAt: options.staleRuntimeStart ? "1970-01-01T00:00:00Z" : "2024-01-01T00:00:00Z",
          serverVersion: options.runningArchiveVersion,
        }),
      );
    }
    if (options.ipv6Runtime) {
      NodeFS.mkdirSync(NodePath.dirname(runtimeRecord), { recursive: true });
      NodeFS.writeFileSync(
        runtimeRecord,
        JSON.stringify({ version: 1, pid: process.pid, port: 4888, origin: "http://[::1]:4888" }),
      );
    }
    if (options.archive) {
      executable("node", 'printf "unexpected host node invocation\\n" >&2; exit 1');
      NodeFS.writeFileSync(
        NodePath.join(home, "helper.ts"),
        `
import * as Effect from ${JSON.stringify(import.meta.resolve("effect/Effect"))};
import * as NodeServices from ${JSON.stringify(import.meta.resolve("@effect/platform-node/NodeServices"))};
import { Command } from ${JSON.stringify(import.meta.resolve("effect/cli"))};
import { sshHelperCommand } from ${JSON.stringify(NodePath.join(root, "apps/server/src/cli/sshHelper.ts"))};
await Effect.runPromise(Command.runWith(sshHelperCommand, { version: "1.2.3" })(process.argv.slice(2)).pipe(Effect.provide(NodeServices.layer)));
`,
      );
      for (const archiveVersion of new Set(["1.2.3", options.runningArchiveVersion ?? "1.2.3"])) {
        const version = NodePath.join(runtime, "versions", archiveVersion);
        NodeFS.mkdirSync(version, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(version, ".install-complete"), archiveVersion);
        NodeFS.writeFileSync(
          NodePath.join(version, "cocode"),
          `#!/bin/sh
set -eu
if [ "$1" = --version ]; then printf %s '${archiveVersion}'; exit; fi
if [ "$1" = auth ]; then
  [ "$2" = pairing ] && [ "$3" = create ] && [ "$4" = --base-dir ] && [ "$5" = "$HOME/.cocode" ] && [ "$6" = --json ]
  printf 'pair %s\\n' '${archiveVersion}' >> "$HOME/events"
  printf '%s\\n' '{"credential":"fixture"}'
  exit 0
fi
[ "$1" = __ssh-helper ]
case "$2" in
  update-remaining) printf 'marker %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"; exec "$TEST_REAL_NODE" --require "$HOME/clock.cjs" "$HOME/helper.ts" "$2" "$3" ;;
  runtime-port)
    if [ "$TEST_ARCHIVE_RECORD" = 1 ] && [ ! -e "$HOME/started-server" ]; then
      exec "$TEST_REAL_NODE" "$HOME/helper.ts" "$2" "$3"
    fi
    exec "$HOME/bin/test-node" - "$3" ;;
  keep-server)
    if [ '${archiveVersion}' = 1.2.3 ]; then exit 1; fi
    shift
    exec "$TEST_REAL_NODE" "$HOME/helper.ts" "$@" ;;
  wait-ready) exec "$HOME/bin/test-node" - "$3" "$4" "$5" "\${6:-}" ;;
  pick-port | home-owned) exec "$HOME/bin/test-node" - "$3" ;;
  *) exit 1 ;;
esac
`,
          { mode: 0o755 },
        );
      }
    }
    const execute = (source: string) =>
      NodeChildProcess.spawnSync("/bin/sh", ["-s", "--", "test-target"], {
        input: `kill() {
  if [ "$1" = -0 ]; then
    if [ "$2" = "$TEST_SERVER_PID" ] && [ -e "$HOME/recorded-server-stopped" ]; then return 1; fi
    command kill "$@"
  else
    printf 'kill %s\\n' "$*" >> "$HOME/events"
    if [ "$TEST_ALLOW_REPLACEMENT" = 1 ] && [ "$1" = "$TEST_SERVER_PID" ]; then
      touch "$HOME/recorded-server-stopped"
      rm -f "$HOME/.cocode/userdata/server-runtime.json"
      return 0
    fi
    return 1
  fi
}
printf() {
  if [ "$#" -eq 2 ] && [ "$1" = '%s\\n' ] && [ "$2" = "$$" ] && [ "$(cat "$HOME/clock")" -lt "$TEST_LOCK_WRITES_FAIL_UNTIL" ]; then
    return 1
  fi
  command printf "$@"
}
${source}`,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          HOME: home,
          PATH: `${bin}:/usr/bin:/bin`,
          TEST_REAL_NODE: process.execPath,
          TEST_CLEAR_MARKER: options.clearMarkerOnReady ? "1" : "0",
          TEST_CLOCK_JUMP: options.clockJump === undefined ? "" : String(options.clockJump),
          TEST_SERVER_PID: String(process.pid),
          TEST_READY_AT: String(options.readyAt ?? 1_000_000),
          TEST_INITIAL_PORT: options.initialPort === undefined ? "" : String(options.initialPort),
          TEST_OWNER_UNTIL: options.ownerUntil === undefined ? "" : String(options.ownerUntil),
          TEST_ARCHIVE_RECORD:
            options.runningArchiveVersion === undefined && !options.ipv6Runtime ? "0" : "1",
          TEST_IPV6_RUNTIME: options.ipv6Runtime ? "1" : "0",
          TEST_RELEASE_LOCKS_AT:
            options.launchLocks?.releaseAt === undefined
              ? ""
              : String(options.launchLocks.releaseAt),
          TEST_LOCK_WRITES_FAIL_UNTIL: String(options.lockWritesFailUntil ?? 0),
          TEST_ALLOW_REPLACEMENT: options.allowReplacement ? "1" : "0",
          TEST_PUBLISH_AFTER_FIRST_READ: options.publishAfterFirstRuntimeRead ? "1" : "0",
        },
      });
    const result = execute(script);
    if (result.error || (result.status !== 0 && !options.allowFailure))
      throw new Error(
        `launcher failed: ${result.error ?? result.status}\n${result.stderr}\n${result.stdout}\n${NodeFS.readFileSync(NodePath.join(home, "events"), "utf8")}`,
      );
    const pairing =
      options.pairingScript === undefined
        ? undefined
        : execute(
            options.pairingScript.replace(
              /^STATE_DIR="\$HOME\/\.cocode\/ssh-launch\/[^"]+"$/m,
              'STATE_DIR="$HOME/.cocode/ssh-launch/test-target"',
            ),
          );
    if (pairing !== undefined && (pairing.error || pairing.status !== 0)) {
      throw new Error(
        `pairing fixture failed: ${pairing.error ?? pairing.status}\n${pairing.stderr}`,
      );
    }
    return {
      output: result.stdout.trim() ? JSON.parse(result.stdout.trim()) : undefined,
      status: result.status,
      stderr: result.stderr,
      events: NodeFS.readFileSync(NodePath.join(home, "events"), "utf8").trim().split("\n"),
      now: Number(NodeFS.readFileSync(NodePath.join(home, "clock"), "utf8")),
      breakLockExists: NodeFS.existsSync(NodePath.join(sshLaunchDir, ".launch.lock.break")),
      markerExists: NodeFS.existsSync(markerPath),
      pairingOutput: pairing?.stdout.trim(),
      runnerSource:
        result.status === 0
          ? NodeFS.readFileSync(
              NodePath.join(home, ".cocode/ssh-launch/test-target/run-cocode.sh"),
              "utf8",
            )
          : undefined,
    };
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
}
