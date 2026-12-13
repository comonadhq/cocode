import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import { watchDirectoryPath } from "./watchDirectoryReplacements.ts";

// Watches under this root open but report only what a test sends, as a macOS watch can stay
// silent before it is armed. Their paths resolve to themselves unless linked or missing.
const silent = vi.hoisted(() => ({
  root: "/silent-watch",
  owns(path: unknown): path is string {
    return (
      typeof path === "string" &&
      (path === this.root || path.startsWith(`${this.root}/`) || path.startsWith(`${this.root}\\`))
    );
  },
  links: new Map<string, string>(),
  missing: new Set<string>(),
  inodes: new Map<string, bigint>(),
  listeners: new Map<string, (event: string, filename: string | null) => void>(),
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const watch = (...args: Parameters<typeof actual.watch>) => {
    const [path, listener] = args;
    if (!silent.owns(path)) return actual.watch(...args);
    const report = listener as (event: string, filename: string | null) => void;
    silent.listeners.set(path, report);
    return {
      on: () => undefined,
      close: () => silent.listeners.get(path) === report && silent.listeners.delete(path),
    };
  };
  const native = (...args: Parameters<typeof actual.realpath.native>) => {
    const [path, callback] = args;
    if (!silent.owns(path)) return actual.realpath.native(...args);
    if (silent.missing.has(path)) {
      return callback(Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" }), "");
    }
    return callback(null, silent.links.get(path) ?? path);
  };
  const statSync = (...args: Parameters<typeof actual.statSync>) => {
    const inode = silent.owns(args[0]) ? silent.inodes.get(args[0]) : undefined;
    if (inode === undefined) return actual.statSync(...args);
    return { dev: 0n, ino: inode, birthtimeNs: 0n };
  };
  return {
    ...actual,
    watch,
    statSync,
    realpath: Object.assign(actual.realpath.bind(undefined), { native }),
  };
});

it.effect("[control:sync-fix-52052] keeps the watch across writes and chmod", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(parent, "home");
    const acquisitions = yield* Queue.unbounded<void>();
    silent.root = parent;
    yield* fs.makeDirectory(directory, { mode: 0o700 });
    let entry = yield* fs.stat(directory);
    const noLink = PlatformError.systemError({
      _tag: "InvalidData",
      module: "FileSystem",
      method: "readLink",
      pathOrDescriptor: directory,
    });
    yield* watchDirectoryPath(
      directory,
      Stream.fromEffect(Queue.offer(acquisitions, undefined)).pipe(
        Stream.as(undefined),
        Stream.concat(Stream.never),
      ),
      Effect.succeed(false),
    ).pipe(
      Stream.runDrain,
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        readLink: (file) => (file === directory ? Effect.fail(noLink) : fs.readLink(file)),
        stat: (file) => (file === directory ? Effect.sync(() => entry) : fs.stat(file)),
      }),
      Effect.forkScoped,
    );
    yield* Queue.take(acquisitions);
    const onParentChange = silent.listeners.get(parent);
    assert.isDefined(onParentChange);

    yield* fs.writeFileString(path.join(directory, "log"), "one");
    yield* fs.chmod(directory, 0o700);
    yield* Effect.sync(() => {
      onParentChange("change", "home");
      onParentChange("rename", "home");
    }).pipe(Effect.delay("1 millis"), Effect.forkScoped);
    yield* TestClock.adjust("2 seconds");
    assert.equal(yield* Queue.size(acquisitions), 0);

    yield* fs.rename(directory, path.join(parent, "old-home"));
    yield* fs.makeDirectory(directory);
    entry = yield* fs.stat(directory);
    onParentChange("change", "home");
    yield* Queue.take(acquisitions);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { name: "another directory", folder: "elsewhere", linkedStat: "other" },
  { name: "a directory that is gone", folder: "gone", linkedStat: "missing" },
] as const)(
  "[control:sync-fix-49935-watch] probes plain paths once and follows a link to $name",
  ({ folder, linkedStat }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const plain = yield* fs.stat(yield* fs.makeTempDirectoryScoped());
      const other = yield* fs.stat(yield* fs.makeTempDirectoryScoped());
      silent.root = path.resolve("/silent-watch", folder);
      const entry = path.join(silent.root, "userdata", "themes");
      const target = path.join(silent.root, folder, "themes");
      let linked = false;
      const probes: string[] = [];
      const acquisitions = yield* Queue.unbounded<void>();
      const fail = (method: string, _tag: "InvalidData" | "NotFound") =>
        Effect.fail(
          PlatformError.systemError({
            _tag,
            module: "FileSystem",
            method,
            pathOrDescriptor: entry,
          }),
        );
      silent.links.clear();
      silent.missing.clear();
      silent.inodes.clear();

      yield* watchDirectoryPath(
        entry,
        Stream.fromEffect(Effect.asVoid(Queue.offer(acquisitions, undefined))).pipe(
          Stream.concat(Stream.never),
        ),
        Effect.succeed(false),
      ).pipe(
        Stream.runDrain,
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.FileSystem.of({
            ...fs,
            // The watcher reuses the effects it builds, so each run reads the fixture afresh.
            lstat: (file) =>
              file === entry
                ? Effect.sync((): FileSystem.File.Info => {
                    probes.push("lstat");
                    return linked ? { ...plain, type: "SymbolicLink" } : plain;
                  })
                : fs.lstat(file),
            readLink: (file) =>
              silent.owns(file)
                ? Effect.suspend(() =>
                    file === entry && linked
                      ? Effect.succeed(target)
                      : fail("readLink", "InvalidData"),
                  ).pipe(
                    Effect.tapError(() =>
                      Effect.sync(() => {
                        probes.push("readLink");
                      }),
                    ),
                  )
                : fs.readLink(file),
            stat: (file) =>
              file !== entry
                ? fs.stat(file)
                : Effect.suspend(() =>
                    !linked
                      ? Effect.sync(() => {
                          probes.push("stat");
                          return plain;
                        })
                      : linkedStat === "other"
                        ? Effect.succeed(other)
                        : fail("stat", "NotFound"),
                  ),
          }),
        ),
        Effect.forkScoped,
      );
      yield* Queue.take(acquisitions);

      yield* TestClock.adjust("0 millis");
      probes.length = 0;
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(probes, ["lstat", "lstat"]);

      // Replaced by a link with no parent event: only the next probe can see it.
      linked = true;
      silent.links.set(entry, target);
      if (linkedStat === "missing") silent.missing.add(entry);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Queue.size(acquisitions), 1);
      yield* Queue.take(acquisitions);

      // The link target's parent is watched now: replacing the target rearms its contents.
      const targetParent = silent.listeners.get(path.dirname(target));
      assert.isDefined(targetParent);
      silent.inodes.set(target, 1n);
      targetParent("rename", path.basename(target));
      yield* Queue.take(acquisitions);
    }).pipe(Effect.provide(NodeServices.layer)),
);
