// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- the packaged app also runs this file, with no Effect runtime.
import * as NodeChildProcess from "node:child_process";

const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const TIME_LIMIT_MS = 15_000;

interface PackagedServer {
  readonly executable: string;
  readonly nodeEntry?: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

export function previewFailureOf(server: PackagedServer): Promise<string | null> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(
      server.executable,
      [...(server.nodeEntry === undefined ? [] : [server.nodeEntry]), "__attachment-preview"],
      {
        cwd: server.cwd,
        env: { ...server.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        serialization: "advanced",
      },
    );
    let stderr = "";
    const finish = (failure: string | null) => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(failure);
    };
    const timer = setTimeout(
      () => finish(`no reply in ${TIME_LIMIT_MS} ms\n${stderr}`),
      TIME_LIMIT_MS,
    );
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => finish(error.message));
    child.on("exit", (code, signal) => finish(`exit ${signal ?? code}\n${stderr}`));
    child.on("message", (reply: unknown) => {
      const isPreview =
        typeof reply === "object" &&
        reply !== null &&
        "_tag" in reply &&
        reply._tag === "Preview" &&
        "bytes" in reply &&
        reply.bytes instanceof Uint8Array &&
        reply.bytes.length > 0;
      finish(isPreview ? null : JSON.stringify(reply));
    });
    child.send(PICTURE, (error) => {
      if (error !== null) finish(error.message);
    });
  });
}

const [executable, nodeEntry] = process.argv.slice(2);
if (import.meta.main && executable !== undefined && nodeEntry !== undefined) {
  const failure = await previewFailureOf({
    executable,
    nodeEntry,
    cwd: process.cwd(),
    env: process.env,
  });
  if (failure !== null) throw new Error(failure);
}
