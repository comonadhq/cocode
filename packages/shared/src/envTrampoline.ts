// oxlint-disable-next-line effecttsgo/node-builtin-import -- probes `env -C` support once with execFile, memoized in a plain Promise
import * as NodeChildProcess from "node:child_process";

const ENV = "/usr/bin/env";
let chdirSupport: Promise<boolean> | undefined;

export const supportsEnvChdir = (): Promise<boolean> =>
  (chdirSupport ??= new Promise((resolve) => {
    try {
      NodeChildProcess.execFile(
        ENV,
        ["-C", "/", "--", "/bin/sh", "-c", ":"],
        {
          timeout: 1_000,
        },
        (error) => resolve(error === null),
      );
    } catch {
      resolve(false);
    }
  }));

export function envTrampoline<Arg>(
  command: string,
  args: ReadonlyArray<Arg>,
  cwd: string | undefined,
): { readonly command: string; readonly args: Array<Arg | string> } | undefined {
  // `env` still interprets assignments and a lone `-` after `--`.
  if (command === "" || command === "-" || command.includes("=")) return undefined;
  return {
    command: ENV,
    args: [...(cwd === undefined ? [] : ["-C", cwd]), "--", command, ...args],
  };
}
