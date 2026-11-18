import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";
import { lstatWorktreePath } from "./worktreeCheckoutCache.ts";

interface UntrackedBlob {
  readonly path: string;
  readonly mode: string;
  readonly oid: string;
  readonly size: bigint;
  readonly stat: string;
  readonly attributes: string;
}

interface Snapshot {
  readonly topLevel: string;
  readonly head: string;
  readonly config: string;
  readonly blobs: ReadonlyArray<UntrackedBlob>;
  readonly pending: ReadonlyArray<string>;
}

interface ConversionState {
  readonly config: string;
  readonly attributes: ReadonlyMap<string, string | undefined>;
}

interface ReusePlan {
  readonly reused: ReadonlyArray<UntrackedBlob>;
  readonly before: ConversionState | undefined;
  readonly indexTime: number | undefined;
}

export const noReuse: ReusePlan = { reused: [], before: undefined, indexTime: undefined };

const CONVERSION_ATTRIBUTES = [
  "text",
  "eol",
  "crlf",
  "ident",
  "working-tree-encoding",
  "filter",
] as const;
const MAX_BLOBS = 20_000;
const MIN_TOTAL_BYTES = 16n * 1024n * 1024n;
const MIN_STAGING_MS = 400;
// FAT can report the same timestamp for writes up to two seconds apart.
const SETTLED_MS = 3_000;
const MAX_WORKSPACES = 64;
const STAT_BATCH = 512;
const LIST_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;

const parentDirectories = (paths: ReadonlyArray<string>) => {
  const directories = new Set<string>();
  for (const entryPath of paths) {
    for (let end = entryPath.lastIndexOf("/"); end > 0; end = entryPath.lastIndexOf("/", end - 1)) {
      const directory = entryPath.slice(0, end);
      if (directories.has(directory)) break;
      directories.add(directory);
    }
  }
  return directories;
};

const hasParentIn = (entryPath: string, directories: ReadonlySet<string>) => {
  if (directories.has("")) return true;
  for (let end = entryPath.lastIndexOf("/"); end > 0; end = entryPath.lastIndexOf("/", end - 1)) {
    if (directories.has(entryPath.slice(0, end))) return true;
  }
  return false;
};

const lstatAll = (root: string, paths: ReadonlyArray<string>) =>
  Effect.promise(async () => {
    const stats: Array<
      | { stat: string; size: bigint; changedNs: bigint; regular: boolean; directory: boolean }
      | undefined
    > = [];
    for (let start = 0; start < paths.length; start += STAT_BATCH) {
      const batch = await Promise.all(
        paths.slice(start, start + STAT_BATCH).map((entryPath) =>
          lstatWorktreePath(root, entryPath).then(
            (stat) => ({
              stat: `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
              size: stat.size,
              changedNs: stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs,
              regular: stat.isFile(),
              directory: stat.isDirectory(),
            }),
            () => undefined,
          ),
        ),
      );
      stats.push(...batch);
    }
    return stats;
  });

const pathsWithoutOrdinaryParents = Effect.fn("GitVcsDriver.checkpoints.changedUntrackedParents")(
  function* (root: string, paths: ReadonlyArray<string>) {
    const directories = [...parentDirectories(paths)];
    const [stats, gitDirectories] = yield* Effect.all([
      lstatAll(root, directories),
      lstatAll(
        root,
        directories.map((directory) => `${directory}/.git`),
      ),
    ]);
    return new Set(
      directories.filter(
        (_, index) => stats[index]?.directory !== true || gitDirectories[index] !== undefined,
      ),
    );
  },
);

export const make = (
  execute: VcsDriver.VcsDriver["Service"]["execute"],
  fileSystem: FileSystem.FileSystem,
) => {
  const snapshots = new Map<string, Snapshot>();

  // Worktree files only: an index copy of a deleted .gitattributes applies or not by staging order.
  const readAttributes = Effect.fn("GitVcsDriver.checkpoints.readConversionAttributes")(function* (
    topLevel: string,
    env: NodeJS.ProcessEnv,
    paths: ReadonlyArray<string>,
  ) {
    if (paths.length === 0) return [];
    const stdin = `${paths.join("\0")}\0`;
    const result = yield* execute({
      operation,
      cwd: topLevel,
      args: ["check-attr", "-z", "--stdin", ...CONVERSION_ATTRIBUTES],
      stdin,
      env: { ...env, GIT_INDEX_FILE: `${env.GIT_INDEX_FILE}.none` },
      maxOutputBytes:
        CONVERSION_ATTRIBUTES.length * (Buffer.byteLength(stdin) + paths.length * 256),
      outputMode: "error",
    });
    // Records are "<path> NUL <attribute> NUL <value> NUL", one per attribute, in input order.
    const fields = result.stdout.split("\0");
    return paths.map((entryPath, index) => {
      const values: string[] = [];
      for (let attribute = 0; attribute < CONVERSION_ATTRIBUTES.length; attribute++) {
        const field = (index * CONVERSION_ATTRIBUTES.length + attribute) * 3;
        const value = fields[field + 2];
        if (
          fields[field] !== entryPath ||
          fields[field + 1] !== CONVERSION_ATTRIBUTES[attribute] ||
          value === undefined
        ) {
          return undefined;
        }
        values.push(value);
      }
      return values.join("\0");
    });
  });

  const readConfig = (cwd: string) =>
    execute({
      operation,
      cwd,
      args: [
        "config",
        "--null",
        "--get-regexp",
        "^(core\\.(autocrlf|eol|filemode)|filter\\.(unspecified|unset)\\..*)$",
      ],
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => `${result.exitCode}\0${result.stdout}`));

  const changingAttributeDirectories = Effect.fnUntraced(function* (
    topLevel: string,
    paths: ReadonlyArray<string>,
    settledNs: bigint,
  ) {
    const directories = parentDirectories(paths);
    if (paths.length > 0) directories.add("");
    const list = [...directories];
    const [files, parents] = yield* Effect.all([
      lstatAll(
        topLevel,
        list.map((directory) =>
          directory === "" ? ".gitattributes" : `${directory}/.gitattributes`,
        ),
      ),
      lstatAll(topLevel, list),
    ]);
    const changing = new Set(
      list.filter((_, index) => {
        const changedNs = (files[index] ?? parents[index])?.changedNs;
        return changedNs === undefined || changedNs >= settledNs;
      }),
    );
    return (entryPath: string) => hasParentIn(entryPath, changing);
  });

  const prepareReuse = Effect.fn("GitVcsDriver.checkpoints.prepareUntrackedBlobReuse")(
    function* (input: {
      readonly cwd: string;
      readonly topLevel: string;
      readonly head: string;
      readonly env: NodeJS.ProcessEnv;
      readonly indexConfig: ReadonlyArray<string>;
      readonly indexPath: string;
    }) {
      const snapshot = snapshots.get(input.cwd);
      snapshots.delete(input.cwd);
      if (snapshot === undefined || snapshot.topLevel !== input.topLevel) return noReuse;
      let blobs = snapshot.blobs;
      if (snapshot.head !== input.head) {
        // A path HEAD now tracks, or one below a path it changed, is no longer untracked.
        const moved = yield* execute({
          operation,
          cwd: input.cwd,
          args: ["diff-tree", "-r", "-z", "--name-only", "--no-renames", snapshot.head, input.head],
          maxOutputBytes: LIST_MAX_OUTPUT_BYTES,
          outputMode: "error",
        });
        const changed = new Set(moved.stdout.split("\0"));
        blobs = blobs.filter((blob) => {
          for (let end = blob.path.length; end > 0; end = blob.path.lastIndexOf("/", end - 1)) {
            if (changed.has(blob.path.slice(0, end))) return false;
          }
          return true;
        });
      }
      const stats = yield* lstatAll(
        input.topLevel,
        blobs.map((blob) => blob.path),
      );
      blobs = blobs.filter((blob, index) => stats[index]?.stat === blob.stat);
      const parentChanges = yield* pathsWithoutOrdinaryParents(
        input.topLevel,
        blobs.map((blob) => blob.path),
      );
      blobs = blobs.filter((blob) => !hasParentIn(blob.path, parentChanges));
      const paths = [...blobs.map((blob) => blob.path), ...snapshot.pending];
      if (paths.length === 0) return noReuse;
      const unchecked = Effect.succeed({ exitCode: 1, stdout: "" });
      const stdin = `${blobs.map((blob) => `${blob.path}\0`).join("")}`;
      const [config, attributes, ignored, objects] = yield* Effect.all(
        [
          readConfig(input.cwd),
          readAttributes(input.topLevel, input.env, paths),
          // Without --no-index this reports only untracked paths, which these are in this index.
          blobs.length === 0
            ? unchecked
            : execute({
                operation,
                cwd: input.topLevel,
                args: [...input.indexConfig, "check-ignore", "-z", "--stdin"],
                stdin,
                env: input.env,
                allowNonZeroExit: true,
                maxOutputBytes: Buffer.byteLength(stdin),
                outputMode: "error",
              }),
          // Blobs of deleted checkpoints can be pruned while this process still remembers them.
          blobs.length === 0
            ? unchecked
            : execute({
                operation,
                cwd: input.cwd,
                args: ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
                stdin: `${[...new Set(blobs.map((blob) => blob.oid))].join("\n")}\n`,
                maxOutputBytes: blobs.length * 128,
                outputMode: "error",
              }),
        ],
        { concurrency: "unbounded" },
      );
      const before: ConversionState = {
        config,
        attributes: new Map(paths.map((entryPath, index) => [entryPath, attributes[index]])),
      };
      const noReuseWithConversion = { ...noReuse, before };
      if (config !== snapshot.config || ignored.exitCode > 1) return noReuseWithConversion;
      const ignoredPaths = new Set(ignored.stdout.split("\0"));
      const present = new Set(objects.stdout.split("\n"));
      blobs = blobs.filter(
        (blob, index) =>
          attributes[index] === blob.attributes &&
          !ignoredPaths.has(blob.path) &&
          present.has(`${blob.oid} blob`),
      );
      if (blobs.length === 0) return noReuseWithConversion;
      const { mtime } = yield* fileSystem.stat(input.indexPath);
      if (Option.isNone(mtime)) return noReuseWithConversion;
      return { reused: blobs, before, indexTime: Math.floor(mtime.value.getTime() / 1000) };
    },
    Effect.orElseSucceed(() => noReuse),
  );

  const matchesAfterStaging = Effect.fn("GitVcsDriver.checkpoints.matchesUntrackedBlobs")(
    function* (
      input: { readonly cwd: string; readonly topLevel: string; readonly env: NodeJS.ProcessEnv },
      blobs: ReadonlyArray<UntrackedBlob>,
      before: ConversionState | undefined,
    ) {
      if (blobs.length === 0) return true;
      if (before === undefined) return false;
      const paths = blobs.map((blob) => blob.path);
      const stdin = paths.join("\0") + "\0";
      const [stats, changedParents, config, attributes, ignored] = yield* Effect.all(
        [
          lstatAll(input.topLevel, paths),
          pathsWithoutOrdinaryParents(input.topLevel, paths),
          readConfig(input.cwd),
          readAttributes(input.topLevel, input.env, paths),
          execute({
            operation,
            cwd: input.topLevel,
            args: ["check-ignore", "--no-index", "-z", "--stdin"],
            stdin,
            env: input.env,
            allowNonZeroExit: true,
            maxOutputBytes: Buffer.byteLength(stdin),
            outputMode: "error",
          }),
        ],
        { concurrency: "unbounded" },
      );
      return (
        config === before.config &&
        ignored.exitCode === 1 &&
        changedParents.size === 0 &&
        blobs.every(
          (blob, index) =>
            stats[index]?.stat === blob.stat && attributes[index] === blob.attributes,
        )
      );
    },
    Effect.orElseSucceed(() => false),
  );

  const remember = Effect.fn("GitVcsDriver.checkpoints.rememberUntrackedBlobs")(
    function* (input: {
      readonly cwd: string;
      readonly topLevel: string;
      readonly head: string;
      readonly tree: string;
      readonly env: NodeJS.ProcessEnv;
      readonly startedAt: number;
      readonly stagingMs: number;
      readonly reused: ReadonlyArray<UntrackedBlob>;
      readonly before: ConversionState | undefined;
    }) {
      if (input.before === undefined && input.stagingMs < MIN_STAGING_MS) return;
      const listed = yield* execute({
        operation,
        cwd: input.cwd,
        args: [
          "diff-tree",
          "-r",
          "-z",
          "--raw",
          "--no-abbrev",
          "--no-renames",
          "--diff-filter=AD",
          input.head,
          input.tree,
        ],
        maxOutputBytes: LIST_MAX_OUTPUT_BYTES,
        outputMode: "error",
      });
      const reused = new Map(input.reused.map((blob) => [blob.path, blob]));
      const kept: UntrackedBlob[] = [];
      const added: Array<{ path: string; mode: string; oid: string }> = [];
      // Records are ":<old mode> <new mode> <old oid> <new oid> <status> NUL <path> NUL".
      const fields = listed.stdout.split("\0");
      for (let field = 0; field + 1 < fields.length; field += 2) {
        const header = fields[field];
        const entryPath = fields[field + 1];
        if (header === undefined || entryPath === undefined) continue;
        const [, mode, , oid, status] = header.split(" ");
        if (status === "D") {
          // Git may still apply a deleted .gitattributes from the index, depending on staging order.
          if (entryPath === ".gitattributes" || entryPath.endsWith("/.gitattributes")) return;
          continue;
        }
        // U+FFFD marks a name that is not UTF-8 and so cannot be addressed from here.
        if (
          (mode !== "100644" && mode !== "100755") ||
          oid === undefined ||
          entryPath.includes("\uFFFD")
        )
          continue;
        const previous = reused.get(entryPath);
        if (previous !== undefined && previous.oid === oid && previous.mode === mode) {
          kept.push(previous);
        } else {
          added.push({ path: entryPath, mode, oid });
        }
      }
      const stats = yield* lstatAll(
        input.topLevel,
        added.map((entry) => entry.path),
      );
      const settledNs = BigInt(input.startedAt - SETTLED_MS) * 1_000_000n;
      const hashed = added.flatMap((entry, index) => {
        const stat = stats[index];
        return stat !== undefined && stat.regular
          ? [{ ...entry, size: stat.size, stat: stat.stat, settled: stat.changedNs < settledNs }]
          : [];
      });
      const largest = [...kept, ...hashed]
        .sort((left, right) => (left.size < right.size ? 1 : left.size > right.size ? -1 : 0))
        .slice(0, MAX_BLOBS);
      if (largest.reduce((total, blob) => total + blob.size, 0n) < MIN_TOTAL_BYTES) return;

      // Git hashed these under rules nobody recorded. Reading the rules now would pair the blob
      // with whatever they have since become, so only a reading from before staging counts.
      const before = input.before;
      const candidates = largest.flatMap((blob) =>
        "settled" in blob && blob.settled && before?.attributes.get(blob.path) !== undefined
          ? [blob]
          : [],
      );
      const candidatePaths = candidates.map((blob) => blob.path);
      const [config, attributes, changing] = yield* Effect.all(
        [
          readConfig(input.cwd),
          readAttributes(input.topLevel, input.env, candidatePaths),
          changingAttributeDirectories(input.topLevel, candidatePaths, settledNs),
        ],
        { concurrency: "unbounded" },
      );
      // check-attr prints a filter driver named "unspecified" or "unset" like no filter at all.
      if (/\0filter\./.test(config)) return;
      const sameConfig = before !== undefined && config === before.config;
      const admitted = candidates.flatMap((blob, index): UntrackedBlob[] => {
        const value = attributes[index];
        // A clean filter is a program whose output can depend on more than the file.
        return sameConfig &&
          value !== undefined &&
          value === before.attributes.get(blob.path) &&
          /\0(?:unspecified|unset)$/.test(value) &&
          !changing(blob.path)
          ? [
              {
                path: blob.path,
                mode: blob.mode,
                oid: blob.oid,
                size: blob.size,
                stat: blob.stat,
                attributes: value,
              },
            ]
          : [];
      });
      const blobs = sameConfig
        ? [...largest.flatMap((blob) => ("settled" in blob ? [] : [blob])), ...admitted]
        : [];
      const remembered = new Set(blobs.map((blob) => blob.path));
      snapshots.set(input.cwd, {
        topLevel: input.topLevel,
        head: input.head,
        config,
        blobs,
        pending: largest.flatMap((blob) => (remembered.has(blob.path) ? [] : [blob.path])),
      });
      if (snapshots.size > MAX_WORKSPACES) {
        const oldest = snapshots.keys().next();
        if (!oldest.done) snapshots.delete(oldest.value);
      }
    },
    (effect) => Effect.ignore(effect),
  );

  return { prepareReuse, remember, matchesAfterStaging };
};
