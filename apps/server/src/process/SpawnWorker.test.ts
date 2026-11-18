import * as NodeEvents from "node:events";
import { expect, it, onTestFinished } from "vite-plus/test";

import { spawnPiped } from "./SpawnWorker.ts";

it("forwards an abort to the running SDK child and reports its cause once", async () => {
  const abort = new AbortController();
  const before = process.getActiveResourcesInfo().filter((name) => name === "ProcessWrap").length;
  const child = spawnPiped(
    process.execPath,
    ["-e", "process.stdout.write('ready');process.stdin.resume()"],
    {
      signal: abort.signal,
    },
  );
  const errors: Error[] = [];
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.on("error", (error: Error) => {
      errors.push(error);
      if (!child.spawned) resolve();
    });
  });
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await exited;
  });

  child.stdout.setEncoding("utf8");
  expect(
    await Promise.race([
      NodeEvents.EventEmitter.once(child.stdout, "data"),
      exited.then(() => ["exited before readiness"]),
    ]),
  ).toEqual(["ready"]);
  expect(process.getActiveResourcesInfo().filter((name) => name === "ProcessWrap")).toHaveLength(
    before,
  );
  const cause = new Error("fixture stop");
  abort.abort(cause);
  await exited;
  expect(child.killed).toBe(true);
  expect(errors).toEqual([
    expect.objectContaining({ name: "AbortError", code: "ABORT_ERR", cause }),
  ]);
});
