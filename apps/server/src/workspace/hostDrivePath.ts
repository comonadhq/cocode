import * as HostProcess from "@cocode/shared/HostProcess";
import { isWindowsDrivePath } from "@cocode/shared/path";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// Git Bash, which runs Claude Code's Bash tool on Windows, prints `C:\x` as `/c/x`.
const GIT_BASH_DRIVE_PATTERN = /^\/([a-zA-Z])(?:\/|$)/;

// Untraced: it runs for every chip path, and only drive paths on Linux spawn anything.
export const toHostDrivePath = Effect.fnUntraced(function* (requestedPath: string) {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") {
    return requestedPath.replace(
      GIT_BASH_DRIVE_PATTERN,
      (_, drive: string) => `${drive.toUpperCase()}:/`,
    );
  }
  // spawn throws on a NUL byte instead of failing.
  if (!isWindowsDrivePath(requestedPath) || requestedPath.includes("\0")) return requestedPath;
  if (platform !== "linux") return requestedPath;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* spawner
    .string(
      ChildProcess.make("wslpath", ["-u", requestedPath], {
        env: yield* HostProcess.Environment,
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.timeout("1 second"),
      Effect.orElseSucceed(() => ""),
    );
  const linuxPath = output.endsWith("\n") ? output.slice(0, -1) : output;
  return linuxPath.startsWith("/") ? linuxPath : requestedPath;
});
