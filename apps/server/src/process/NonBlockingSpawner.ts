// @effect-diagnostics nodeBuiltinImport:off -- these primitives prepare the Node process boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import { envTrampoline, supportsEnvChdir } from "@cocode/shared/envTrampoline";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as ChildProcess from "effect/process/ChildProcess";
import * as CommandLine from "effect/process/CommandLine";

import { SpawnWorkerPool } from "./SpawnWorker.ts";

const MAX_ACCESS_CHECKS = 2;

const activeDirectories = new Set<string>();
const pendingChecks = new Set<{ readonly directory: string; readonly start: () => void }>();

const drainChecks = () => {
  for (const check of pendingChecks) {
    if (activeDirectories.size >= MAX_ACCESS_CHECKS) return;
    if (activeDirectories.has(check.directory)) continue;
    pendingChecks.delete(check);
    activeDirectories.add(check.directory);
    check.start();
  }
};

const checkAccess = <A>(directory: string, access: () => Promise<A>) =>
  Effect.callback<A>((resume) => {
    const check = {
      directory,
      start: () => {
        void access()
          .then(
            (value) => resume(Effect.succeed(value)),
            (cause) => resume(Effect.die(cause)),
          )
          .finally(() => {
            activeDirectories.delete(directory);
            drainChecks();
          });
      },
    };
    pendingChecks.add(check);
    drainChecks();
    // Cancel waiters without giving away a slot while the OS still holds its I/O thread.
    return Effect.sync(() => pendingChecks.delete(check));
  }).pipe(Effect.interruptible);

const errno = (cause: unknown): string | undefined =>
  cause instanceof Error && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined;

const accessCwd = (cwd: string) =>
  checkAccess(cwd, async () => {
    try {
      await NodeFSP.access(cwd, NodeFS.constants.F_OK);
      return undefined;
    } catch (cause) {
      return PlatformError.systemError({
        _tag: (() => {
          switch (errno(cause)) {
            case "ENOENT":
              return "NotFound";
            case "EACCES":
            case "EPERM":
              return "PermissionDenied";
            case "ENOTDIR":
            case "ELOOP":
              return "BadResource";
            default:
              return "Unknown";
          }
        })(),
        module: "FileSystem",
        method: "access",
        pathOrDescriptor: cwd,
        syscall: "access",
        cause,
      });
    }
  }).pipe(Effect.flatMap((error) => (error === undefined ? Effect.void : Effect.fail(error))));

const spawnFailure = (command: ChildProcess.StandardCommand, code: "ENOENT" | "EACCES") => {
  const syscall = `spawn ${command.command}`;
  return PlatformError.systemError({
    _tag: code === "ENOENT" ? "NotFound" : "PermissionDenied",
    module: "ChildProcess",
    method: "spawn",
    pathOrDescriptor: CommandLine.display([command.command, ...command.args], { format: "posix" }),
    syscall,
    cause: Object.assign(new Error(`${syscall} ${code}`), {
      code,
      syscall,
      path: command.command,
      spawnargs: command.args.map((arg) => (Redacted.isRedacted(arg) ? "<redacted>" : arg)),
    }),
  });
};

const canExec = Effect.fn("NonBlockingSpawner.canExec")(function* (
  original: ChildProcess.StandardCommand,
  executable: string,
  cwd: string | undefined,
  path: string | undefined,
) {
  const fromCwd = (entry: string) =>
    cwd === undefined || entry.startsWith("/") ? entry : `${cwd}/${entry}`;
  // The kernel resolves `..` after symbolic links in PATH.
  const candidates = executable.includes("/")
    ? [fromCwd(executable)]
    : path?.split(":").map((entry) => `${fromCwd(entry || ".")}/${executable}`);
  if (candidates === undefined) return false;
  let denied = false;
  for (const candidate of candidates) {
    const code = yield* checkAccess(
      candidate.slice(0, candidate.lastIndexOf("/")) || "/",
      async () => {
        try {
          await NodeFSP.access(candidate, NodeFS.constants.X_OK);
          return (await NodeFSP.stat(candidate)).isDirectory() ? "EACCES" : undefined;
        } catch (cause) {
          return errno(cause) ?? "UNKNOWN";
        }
      },
    );
    if (code === undefined) return true;
    if (code !== "ENOENT" && code !== "EACCES") return false;
    denied ||= code === "EACCES";
  }
  return yield* spawnFailure(original, denied ? "EACCES" : "ENOENT");
});

const usableCwd = (cwd: string) =>
  checkAccess(cwd, async () => {
    try {
      await NodeFSP.access(cwd, NodeFS.constants.X_OK);
      return (await NodeFSP.stat(cwd)).isDirectory();
    } catch {
      return false;
    }
  });

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "linux" && platform !== "win32") return NodeChildProcessSpawner.layer;
    const hasTrampoline = platform === "linux" && (yield* Effect.promise(supportsEnvChdir));
    const hostEnvironment = yield* HostProcess.Environment;
    const workers = yield* Effect.acquireRelease(
      Effect.sync(() => new SpawnWorkerPool(platform)),
      (pool) => Effect.sync(() => pool.close()),
    );
    return NodeChildProcessSpawner.layerWithLaunch({
      accessCwd,
      ...(platform === "win32" ? { killWindowsTree: workers.killWindowsTree } : {}),
      prepare: Effect.fn("NonBlockingSpawner.prepare")(function* (command, options) {
        const args = command.args.map((arg) =>
          Redacted.isRedacted(arg) ? Redacted.value(arg) : arg,
        );
        const { cwd, shell, ...rest } = options;
        if (hasTrampoline && (cwd === undefined || typeof cwd === "string")) {
          const executable = shell
            ? typeof shell === "string"
              ? shell
              : "/bin/sh"
            : command.command;
          const argv = shell ? ["-c", command.command] : args;
          const launch = envTrampoline(executable, argv, cwd);
          if (
            launch !== undefined &&
            (cwd === undefined || (yield* usableCwd(cwd))) &&
            (yield* canExec(command, executable, cwd, (options.env ?? hostEnvironment).PATH))
          ) {
            return {
              start: () => NodeChildProcess.spawn(launch.command, launch.args, rest),
              interruptible: false,
            };
          }
        }
        return {
          start: () => workers.spawn(command.command, args, options),
          interruptible: true,
        };
      }),
    });
  }),
);
