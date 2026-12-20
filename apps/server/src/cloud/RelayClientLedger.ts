// oxlint-disable-next-line effecttsgo/node-builtin-import -- record names must stay unique across server processes.
import * as NodeCrypto from "node:crypto";

import {
  makePosixProcessTreeController,
  posixProcessIsZombie,
} from "@cocode/provider-acp/server/AcpSessionRuntime";
import * as HostProcess from "@cocode/shared/HostProcess";
import { writeFileStringAtomically } from "@cocode/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { isProcessAlive } from "../serverRuntimeState.ts";

export class RelayClientLedger extends Context.Service<
  RelayClientLedger,
  { readonly track: (pid: number) => Effect.Effect<Effect.Effect<void>> }
>()("cocode/cloud/RelayClientLedger") {}

const ProcessIdentity = Schema.Struct({
  pid: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 2_147_483_647 })),
  startTime: Schema.NonEmptyString,
});
type ProcessIdentity = typeof ProcessIdentity.Type;

const Entry = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    stateDir: Schema.String,
    bootId: Schema.NonEmptyString,
    owner: ProcessIdentity,
    client: ProcessIdentity,
  }),
);
const decodeEntry = Schema.decodeUnknownOption(Entry);
const encodeEntry = Schema.encodeEffect(Entry);

interface ObservedProcess {
  readonly startTime: string;
  readonly ppid: number;
  readonly zombie: boolean;
}

const DARWIN_PROCESS_ROW =
  /^\s*(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/;
const ENTRY_FILE = /^relay-[0-9a-f-]+\.json$/;
const STOP_CHECKS = 20;

const inactive = {
  track: () => Effect.succeed(Effect.void),
  reapOrphans: Effect.void,
};

export const make = Effect.fn("RelayClientLedger.make")(function* (input: {
  readonly stateDir: string;
  readonly ownerPid?: number;
}) {
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux" && platform !== "darwin") return inactive;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stateDir = path.resolve(input.stateDir);
  const directory = path.join(stateDir, "relay-client-processes");
  const controller = platform === "linux" ? makePosixProcessTreeController(platform) : undefined;
  const bootId = yield* (
    platform === "linux"
      ? fs.readFileString("/proc/sys/kernel/random/boot_id")
      : spawner.string(ChildProcess.make("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]))
  ).pipe(
    Effect.timeout("2 seconds"),
    Effect.map((value) => value.trim()),
    Effect.orElseSucceed(() => ""),
  );
  if (bootId === "") return inactive;

  const observe = Effect.fn("RelayClientLedger.observe")(function* (
    pid: number,
  ): Effect.fn.Return<ObservedProcess | undefined> {
    if (controller !== undefined) {
      const process = controller.identity(pid);
      return process === undefined
        ? undefined
        : {
            startTime: process.startTime,
            ppid: process.ppid,
            zombie: posixProcessIsZombie(process),
          };
    }
    const output = yield* spawner
      .string(
        ChildProcess.make("/bin/ps", ["-o", "ppid=,stat=,lstart=", "-p", String(pid)], {
          env: { LC_ALL: "C", TZ: "UTC" },
          extendEnv: true,
          stdin: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => ""),
      );
    const [, ppid, state, startTime] = DARWIN_PROCESS_ROW.exec(output) ?? [];
    if (ppid === undefined || state === undefined || startTime === undefined) return undefined;
    return { ppid: Number(ppid), startTime, zombie: state.startsWith("Z") };
  });

  const compare = (expected: ProcessIdentity) =>
    observe(expected.pid).pipe(
      Effect.map((seen) => {
        if (seen === undefined) return isProcessAlive(expected.pid) ? "unknown" : "gone";
        return !seen.zombie && seen.startTime === expected.startTime ? "same" : "gone";
      }),
    );

  const ownerPid = input.ownerPid ?? process.pid;
  const observedOwner = yield* observe(ownerPid);
  const owner =
    observedOwner === undefined || observedOwner.zombie
      ? undefined
      : { pid: ownerPid, startTime: observedOwner.startTime };

  const track = Effect.fn("RelayClientLedger.track")(
    function* (pid: number) {
      const observed = yield* observe(pid);
      if (
        owner === undefined ||
        observed === undefined ||
        observed.zombie ||
        observed.ppid !== owner.pid
      ) {
        return Effect.void;
      }
      const client = { pid, startTime: observed.startTime };
      const recordPath = path.join(directory, `relay-${NodeCrypto.randomUUID()}.json`);
      yield* writeFileStringAtomically({
        filePath: recordPath,
        contents: yield* encodeEntry({ version: 1, stateDir, bootId, owner, client }),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      return compare(client).pipe(
        Effect.flatMap((state) =>
          state === "gone"
            ? fs.remove(recordPath, { force: true }).pipe(Effect.ignore({ log: true }))
            : Effect.void,
        ),
      );
    },
    Effect.catch(() =>
      Effect.logWarning("Could not record relay process ownership").pipe(Effect.as(Effect.void)),
    ),
  );

  const stopOrphan = Effect.fn("RelayClientLedger.stopOrphan")(function* (client: ProcessIdentity) {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const state = yield* compare(client);
      if (state !== "same") return state === "gone";
      yield* Effect.sync(() => {
        try {
          process.kill(client.pid, signal);
        } catch {}
      });
      for (let check = 0; check < STOP_CHECKS; check += 1) {
        yield* Effect.sleep("50 millis");
        const current = yield* compare(client);
        if (current !== "same") return current === "gone";
      }
    }
    return false;
  });

  const reap = Effect.fn("RelayClientLedger.reap")(
    function* (recordPath: string) {
      const entry = decodeEntry(yield* fs.readFileString(recordPath));
      if (Option.isSome(entry)) {
        if (entry.value.stateDir !== stateDir) return;
        if (entry.value.bootId === bootId) {
          if ((yield* compare(entry.value.owner)) !== "gone") return;
          if (!(yield* stopOrphan(entry.value.client))) return;
        }
      }
      yield* fs.remove(recordPath, { force: true });
    },
    Effect.ignore({ log: true }),
  );

  const reapOrphans = fs.readDirectory(directory).pipe(
    Effect.orElseSucceed(() => []),
    Effect.flatMap((names) =>
      Effect.forEach(
        names.filter((name) => ENTRY_FILE.test(name)),
        (name) => reap(path.join(directory, name)),
        { concurrency: 2, discard: true },
      ),
    ),
  );
  return { track, reapOrphans };
});

export const layer = (input: { readonly stateDir: string }) =>
  Layer.effect(
    RelayClientLedger,
    Effect.gen(function* () {
      const ledger = yield* make(input);
      yield* ledger.reapOrphans;
      return RelayClientLedger.of({ track: ledger.track });
    }),
  );

export const layerTest = Layer.succeed(RelayClientLedger, { track: inactive.track });
