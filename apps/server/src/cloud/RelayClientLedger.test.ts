import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { isProcessAlive } from "../serverRuntimeState.ts";
import * as RelayClientLedger from "./RelayClientLedger.ts";

const host = HostProcess.Platform.defaultValue();

it.live.skipIf(host !== "linux" && host !== "darwin")(
  "reaps the matching child after a crash and ignores a live owner and a reused PID",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const stopped = path.join(stateDir, "relay-stopped");
      const relayCode = `
      process.once("SIGTERM", () => {
        require("node:fs").writeFileSync(process.argv[1], "stopped");
        process.exit(0);
      });
      process.stdout.write("ready");
      setInterval(() => {}, 60000);
    `;
      const owner = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [
          "-e",
          `
      const child = require("node:child_process").spawn(process.execPath, ["-e", ...process.argv.slice(1)], {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      child.stdout.once("data", () => process.stdout.write(String(child.pid)));
      process.stdin.resume();
    `,
          relayCode,
          stopped,
        ]),
      );
      const pid = Number(
        yield* owner.stdout.pipe(Stream.take(1), Stream.decodeText(), Stream.mkString),
      );
      expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (!isProcessAlive(pid)) return;
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }),
      );

      const writer = yield* RelayClientLedger.make({ stateDir, ownerPid: Number(owner.pid) });
      yield* writer.track(Number(owner.pid)).pipe(Effect.flatten);
      yield* writer.track(pid).pipe(Effect.asVoid);
      const directory = path.join(stateDir, "relay-client-processes");
      const names = yield* fs.readDirectory(directory);
      expect(names).toHaveLength(1);
      const [name] = names;
      if (name === undefined) return yield* Effect.die("Expected a relay process record");
      const recordPath = path.join(directory, name);
      const record = yield* fs.readFileString(recordPath);
      expect(record).not.toContain(stopped);
      expect(record).not.toContain("SIGTERM");

      const reader = yield* RelayClientLedger.make({ stateDir });
      yield* reader.reapOrphans;
      expect(yield* fs.exists(recordPath)).toBe(true);
      expect(yield* fs.exists(stopped)).toBe(false);

      yield* owner.kill({ killSignal: "SIGKILL" });
      const otherState = yield* fs.makeTempDirectoryScoped();
      const otherDirectory = path.join(otherState, "relay-client-processes");
      const copiedRecord = path.join(otherDirectory, name);
      yield* fs.makeDirectory(otherDirectory);
      yield* fs.writeFileString(copiedRecord, record);
      const otherReader = yield* RelayClientLedger.make({ stateDir: otherState });
      yield* otherReader.reapOrphans;
      expect(yield* fs.exists(copiedRecord)).toBe(true);
      expect(yield* fs.exists(stopped)).toBe(false);

      const stale = record.replace(
        /("client":\{"pid":\d+,"startTime":)"[^"]+"/,
        '$1"previous-start"',
      );
      expect(stale).not.toBe(record);
      yield* fs.writeFileString(recordPath, stale);
      yield* reader.reapOrphans;
      expect(yield* fs.exists(recordPath)).toBe(false);
      expect(isProcessAlive(pid)).toBe(true);
      expect(yield* fs.exists(stopped)).toBe(false);

      yield* fs.writeFileString(recordPath, record);
      yield* reader.reapOrphans;
      expect(yield* fs.readFileString(stopped)).toBe("stopped");
      expect(yield* fs.exists(recordPath)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
