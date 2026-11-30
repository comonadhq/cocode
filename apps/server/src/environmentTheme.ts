// @effect-diagnostics nodeBuiltinImport:off - the guarded file read needs open
// flags (O_NOFOLLOW, O_NONBLOCK) the FileSystem service does not expose.
import * as NodeFS from "node:fs";

import {
  EnvironmentTheme,
  EnvironmentThemeFile,
  EnvironmentThemeId,
  THEME_CSS_MAX_BYTES,
  environmentThemeFileHasColors,
  type PublishedThemeWallpaperRevision,
  type ThemeWallpaperMimeType,
} from "@cocode/contracts";
import { parseThemeCss } from "@cocode/shared/themeCss";
import { UNPUBLISHABLE_THEME_IDS } from "@cocode/shared/themePalettes";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { lock } from "proper-lockfile";

import * as ServerConfig from "./config.ts";
import { openThemeWallpaperFile } from "./assets/ThemeWallpaperStore.ts";
import { watchDirectoryPath } from "./watchDirectoryReplacements.ts";

const decodeEnvironmentThemeFileJsonExit = Schema.decodeUnknownExit(
  Schema.fromJsonString(EnvironmentThemeFile),
);
const isEnvironmentThemeId = Schema.is(EnvironmentThemeId);

const THEME_FILE_SUFFIX = ".json";

const MAX_THEME_FILES = 32;
/** Shared with publishing so it cannot accept files the watcher skips. */
export const MAX_THEME_FILE_BYTES = 2 * THEME_CSS_MAX_BYTES + 32 * 1024;
const MAX_THEME_TOTAL_BYTES = 512 * 1024;

const WALLPAPER_SUFFIXES: ReadonlyArray<readonly [string, ThemeWallpaperMimeType]> = [
  [".webp", "image/webp"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
];

interface PublishedThemes {
  readonly seq: number;
  readonly themes: ReadonlyArray<EnvironmentTheme>;
}

const NOT_PUBLISHED = "could not be published. The themes directory may be full or not writable.";

/** A theme the service will not publish or select. `problem` ends the sentence naming it. */
export class EnvironmentThemeRefusedError extends Schema.TaggedError<EnvironmentThemeRefusedError>()(
  "EnvironmentThemeRefusedError",
  {
    themeId: Schema.String,
    problem: Schema.String,
    known: Schema.optional(Schema.Array(Schema.String)),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const known = this.known ? ` Available: ${this.known.join(", ")}.` : "";
    return `Theme "${this.themeId}" ${this.problem}${known}`;
  }
}

/**
 * Hold through the settings write so CLI and server publishers share one catalog snapshot.
 * Returns a guard that skips a rollback once a stalled holder has lost the lock to another.
 */
export const acquireThemePublishLock = Effect.fn("EnvironmentTheme.acquirePublishLock")(function* (
  themesDir: string,
  themeId: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .makeDirectory(themesDir, { recursive: true })
    .pipe(
      Effect.mapError(
        (cause) => new EnvironmentThemeRefusedError({ themeId, problem: NOT_PUBLISHED, cause }),
      ),
    );
  let compromised = false;
  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        lock(themesDir, {
          lockfilePath: path.join(themesDir, ".cocode-theme-publish.lock"),
          stale: 60_000,
          onCompromised: () => {
            compromised = true;
          },
        }),
      catch: (cause) =>
        new EnvironmentThemeRefusedError({
          themeId,
          problem:
            (cause as { code?: unknown } | null)?.code === "ELOCKED"
              ? "could not be published because the themes directory is busy. Try again."
              : NOT_PUBLISHED,
          cause,
        }),
    }),
    (release) => Effect.promise(() => release().catch(() => undefined)),
  );
  return (rollback: Effect.Effect<void>) =>
    Effect.suspend(() => (compromised ? Effect.void : rollback));
});

export class EnvironmentThemeService extends Context.Service<
  EnvironmentThemeService,
  {
    readonly current: Effect.Effect<ReadonlyArray<EnvironmentTheme>>;

    /** Subscribes before reading to retain changes during connection. */
    readonly streamChanges: Stream.Stream<ReadonlyArray<EnvironmentTheme>>;
    readonly readWallpaper: (
      id: EnvironmentThemeId,
      revision: PublishedThemeWallpaperRevision,
    ) => Effect.Effect<Uint8Array | null>;
  }
>()("cocode/environmentTheme/EnvironmentThemeService") {}

/** Validates and reads one handle; rejects symlinked files, allows symlinked directories.
 * Uses non-blocking opens against FIFOs; Windows lacks these flags and checks symlinks with lstat. */
export const readThemeFileGuarded = (
  filePath: string,
  maxBytes: number,
  onMissing?: () => void,
): string | null => {
  let fd: number;
  try {
    if (NodeFS.constants.O_NOFOLLOW === undefined && NodeFS.lstatSync(filePath).isSymbolicLink()) {
      return null;
    }
    fd = NodeFS.openSync(
      filePath,
      NodeFS.constants.O_RDONLY |
        (NodeFS.constants.O_NOFOLLOW ?? 0) |
        (NodeFS.constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") onMissing?.();
    return null;
  }
  try {
    const info = NodeFS.fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes) return null;
    const contents = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < contents.length) {
      const read = NodeFS.readSync(fd, contents, offset, contents.length - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    // Unlike Buffer#toString, TextDecoder drops a UTF-8 BOM, which JSON.parse rejects.
    return new TextDecoder().decode(contents.subarray(0, offset));
  } catch {
    return null;
  } finally {
    NodeFS.closeSync(fd);
  }
};

export const readPublishedThemes = Effect.fn(function* (
  themesDir: string,
  wallpaperRevision?: (id: EnvironmentThemeId) => Effect.Effect<string | undefined>,
  /** Runs when the directory or a file it listed is gone, as when an ancestor moves mid-read. */
  onPathMissing: Effect.Effect<void> = Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* Effect.catch(fs.readDirectory(themesDir), (error) =>
    Effect.as(error.reason._tag === "NotFound" ? onPathMissing : Effect.void, []),
  );
  let listedFileMissing = false;
  const markListedFileMissing = () => {
    listedFileMissing = true;
  };

  const themes: Array<EnvironmentTheme> = [];
  let examined = 0;
  let totalBytes = 0;
  for (const entry of entries.toSorted()) {
    if (!entry.endsWith(THEME_FILE_SUFFIX)) continue;
    const id = entry.slice(0, -THEME_FILE_SUFFIX.length);
    // Reserved ids shadow built-ins or capture clients that never chose them.
    if (!isEnvironmentThemeId(id) || UNPUBLISHABLE_THEME_IDS.has(id)) continue;

    // Cap examined files, not accepted themes, to bound work on malformed directories.
    examined += 1;
    if (examined > MAX_THEME_FILES) {
      yield* Effect.logWarning("ignoring environment theme files past the limit", {
        path: themesDir,
        limit: MAX_THEME_FILES,
      });
      break;
    }

    const filePath = `${themesDir}/${entry}`;
    const raw = readThemeFileGuarded(filePath, MAX_THEME_FILE_BYTES, markListedFileMissing);
    if (raw === null) {
      yield* Effect.logWarning("ignoring unusable environment theme file", {
        path: filePath,
        limit: MAX_THEME_FILE_BYTES,
      });
      continue;
    }
    if (raw.trim().length === 0) continue;

    const decoded = decodeEnvironmentThemeFileJsonExit(raw);
    if (decoded._tag === "Failure") {
      yield* Effect.logWarning("ignoring invalid environment theme", {
        path: filePath,
        detail: Cause.pretty(decoded.cause),
      });
      continue;
    }
    const file = decoded.value;
    if (!environmentThemeFileHasColors(file)) {
      yield* Effect.logWarning("ignoring environment theme without colors", { path: filePath });
      continue;
    }
    if (parseThemeCss(file) === null) {
      yield* Effect.logWarning("ignoring environment theme with unsafe CSS", { path: filePath });
      continue;
    }

    totalBytes += Buffer.byteLength(raw);
    if (totalBytes > MAX_THEME_TOTAL_BYTES) {
      yield* Effect.logWarning("ignoring environment themes past the total size limit", {
        path: themesDir,
        limit: MAX_THEME_TOTAL_BYTES,
      });
      break;
    }

    const revision = yield* wallpaperRevision?.(id) ?? Effect.undefined;
    themes.push({
      id,
      ...(revision === undefined ? {} : { wallpaperRevision: revision }),
      ...file,
    });
  }
  if (listedFileMissing) yield* onPathMissing;
  return themes;
});

const make = Effect.gen(function* () {
  const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Sequence numbers let subscribers drop queued events older than their initial snapshot.
  const changes = yield* PubSub.sliding<PublishedThemes>(1);
  const published = yield* Ref.make<PublishedThemes>({ seq: 0, themes: [] });
  const pathMissing = yield* Ref.make(false);
  // Serialize read/compare/publish so slow older reads cannot publish with newer sequence numbers.
  const refreshSemaphore = yield* Semaphore.make(1);
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  type VerifiedWallpaper = Readonly<{ revision: string; valid: boolean }>;
  let verifiedWallpapers = new Map<string, VerifiedWallpaper>();
  const refresh = refreshSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const directory = yield* fs
        .realPath(environmentThemesDir)
        .pipe(Effect.orElseSucceed(() => null));
      const verified = new Map<string, VerifiedWallpaper>();
      const themes = yield* readPublishedThemes(
        environmentThemesDir,
        (id) =>
          Effect.gen(function* () {
            if (directory === null) return undefined;
            for (const [extension, mimeType] of WALLPAPER_SUFFIXES) {
              const candidate = path.join(directory, `${id}${extension}`);
              const file = yield* openThemeWallpaperFile(candidate);
              if (file === null) continue;
              const previous = verifiedWallpapers.get(candidate);
              const valid =
                previous?.revision === file.revision
                  ? previous.valid
                  : (yield* file.read)?.mimeType === mimeType;
              verified.set(candidate, { revision: file.revision, valid });
              if (valid) return file.revision;
            }
            return undefined;
          }).pipe(Effect.scoped),
        Ref.set(pathMissing, true),
      ).pipe(Effect.provideService(FileSystem.FileSystem, fs));
      verifiedWallpapers = verified;
      // Compare the whole value so new fields cannot silently miss republishes.
      const [changed, next] = yield* Ref.modify(
        published,
        (previous): readonly [readonly [boolean, PublishedThemes], PublishedThemes] => {
          if (Equal.equals(previous.themes, themes)) return [[false, previous], previous];
          const updated: PublishedThemes = { seq: previous.seq + 1, themes };
          return [[true, updated], updated];
        },
      );
      if (changed) yield* PubSub.publish(changes, next).pipe(Effect.asVoid);
      return next;
    }),
  );

  yield* fs
    .makeDirectory(environmentThemesDir, { recursive: true })
    .pipe(Effect.ignoreCause({ log: true }));

  const watchDirectory = (directory: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const markReady = () => Deferred.doneUnsafe(ready, Exit.void);
        const events = fs.watch(directory, { onReady: markReady }).pipe(
          Stream.as(undefined),
          Stream.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Stream.empty,
          ),
          Stream.ignoreCause({ log: true }),
          Stream.ensuring(Effect.sync(markReady)),
        );
        return Stream.merge(events, Stream.fromEffect(Deferred.await(ready)));
      }),
    );

  const watchEvents = watchDirectoryPath(
    environmentThemesDir,
    watchDirectory(environmentThemesDir),
    Ref.getAndSet(pathMissing, false),
  ).pipe(
    // A save emits several events, and fs.watch can fire before content is flushed.
    Stream.debounce(Duration.millis(100)),
  );

  yield* refresh;
  yield* Stream.runForEach(watchEvents, () => refresh.pipe(Effect.ignoreCause({ log: true }))).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.forkIn(watcherScope),
    Effect.asVoid,
  );

  return {
    current: Effect.map(refresh, (state) => state.themes),
    readWallpaper: Effect.fn("EnvironmentTheme.readWallpaper")(function* (id, revision) {
      const { themes } = yield* refresh;
      if (!themes.some((theme) => theme.id === id && theme.wallpaperRevision === revision)) {
        return null;
      }
      const directory = yield* fs
        .realPath(environmentThemesDir)
        .pipe(Effect.orElseSucceed(() => null));
      if (directory === null) return null;
      for (const [extension, mimeType] of WALLPAPER_SUFFIXES) {
        const file = yield* openThemeWallpaperFile(path.join(directory, `${id}${extension}`));
        if (file?.revision !== revision) continue;
        const image = yield* file.read;
        if (image?.mimeType === mimeType) return image.bytes;
      }
      return null;
    }, Effect.scoped),
    get streamChanges() {
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const snapshot = yield* refresh;
          return Stream.concat(
            Stream.make(snapshot.themes),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((update) => update.seq > snapshot.seq),
              Stream.map((update) => update.themes),
            ),
          );
        }),
      );
    },
  } satisfies EnvironmentThemeService["Service"];
});

export const layer = Layer.effect(EnvironmentThemeService, make);
