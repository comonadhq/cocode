// oxlint-disable effecttsgo/node-builtin-import -- Effect has no incremental digest.
import * as EffectNodeStream from "@effect/platform-node/NodeStream";
import * as HostProcess from "@cocode/shared/HostProcess";
import { openZipArchive } from "@cocode/shared/zipArchive";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NodeCrypto from "node:crypto";
import type * as NodeStream from "node:stream";

import * as ServerConfig from "../config.ts";

// Pin from googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json.
// Never pin below 156.0.8078.70: older SPKI blocklists trust compromised eMudhra intermediates (crrev.com/c/8627687).
export const VERSION = "159.0.8154.112";
const ARCHIVES = {
  linux64: {
    bytes: 131_970_436,
    sha256: "698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802",
  },
  "linux-arm64": {
    bytes: 130_065_932,
    sha256: "c9133d3f2ab193c266b6b5611e65d30813c8168896e15d00440df4030757bd00",
  },
  "mac-arm64": {
    bytes: 105_866_992,
    sha256: "8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54",
  },
  "mac-x64": {
    bytes: 112_225_692,
    sha256: "07deeee4d25bd2e561f7c5c215dd777e0d691f2088956f73d473323a8d3075a8",
  },
  win32: {
    bytes: 119_836_995,
    sha256: "05114b94562f38218fcf7fc85ff58f88228f123c73680366206074f2b13dad92",
  },
  win64: {
    bytes: 130_120_919,
    sha256: "7ad3b156ffc0c19e6cb6ecb2767c00b4d97496425d1792688e1a98bed58e8ccd",
  },
} as const;

const FULL_CHROME_ARCHIVES = {
  linux64: {
    bytes: 209_036_698,
    sha256: "6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb",
  },
  "linux-arm64": {
    bytes: 207_265_436,
    sha256: "e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d",
  },
  "mac-arm64": {
    bytes: 201_509_367,
    sha256: "5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743",
  },
  "mac-x64": {
    bytes: 213_195_981,
    sha256: "01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd",
  },
  win32: {
    bytes: 188_857_715,
    sha256: "4b85a4c0fec21bafff337ccc9dc79d8d1a1daedc6a7c761ffb5d8fe5b5f9d0f1",
  },
  win64: {
    bytes: 218_390_088,
    sha256: "15213afbf51b58d415731ad42d53fac7e2151b534c4325c2b14c5899e9ca9f31",
  },
} as const;

const FULL_CHROME_MAC_APP = "Google Chrome for Testing.app";
const MAX_SYMLINK_TARGET_BYTES = 4_096;
const MAX_SYMLINK_HOPS = 20;

const chromePlatform = (platform: NodeJS.Platform, arch: NodeJS.Architecture) => {
  switch (platform) {
    case "linux":
      return arch === "x64" ? "linux64" : arch === "arm64" ? "linux-arm64" : null;
    case "darwin":
      return arch === "arm64" ? "mac-arm64" : arch === "x64" ? "mac-x64" : null;
    case "win32":
      // There is no Windows arm64 build; Windows on Arm runs the x64 one under emulation.
      return arch === "ia32" ? "win32" : arch === "x64" || arch === "arm64" ? "win64" : null;
    default:
      return null;
  }
};

export interface PreviewBrowserRelease {
  readonly version: string;
  readonly platform: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

export const previewBrowserRelease = (
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): PreviewBrowserRelease | null => {
  const chrome = chromePlatform(platform, arch);
  return chrome === null
    ? null
    : {
        version: VERSION,
        platform: chrome,
        url: `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${chrome}/chrome-headless-shell-${chrome}.zip`,
        ...ARCHIVES[chrome],
      };
};

const fullChromeRelease = (
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): PreviewBrowserRelease | null => {
  const chrome = chromePlatform(platform, arch);
  return chrome === null
    ? null
    : {
        version: VERSION,
        platform: chrome,
        url: `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${chrome}/chrome-${chrome}.zip`,
        ...FULL_CHROME_ARCHIVES[chrome],
      };
};

const fullChromeExecutableRelativePath = (platform: NodeJS.Platform): string => {
  switch (platform) {
    case "darwin":
      return `${FULL_CHROME_MAC_APP}/Contents/MacOS/Google Chrome for Testing`;
    case "win32":
      return "chrome.exe";
    default:
      return "chrome";
  }
};

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

export class PreviewBrowserInstallError extends Schema.TaggedError<PreviewBrowserInstallError>()(
  "PreviewBrowserInstallError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `CoCode could not install its headless browser: ${this.detail} Try again.`;
  }
}
const isInstallError = Schema.is(PreviewBrowserInstallError);

export class PreviewBrowserInstallingError extends Schema.TaggedError<PreviewBrowserInstallingError>()(
  "PreviewBrowserInstallingError",
  { downloadedBytes: Schema.Number, totalBytes: Schema.Number, unpacking: Schema.Boolean },
) {
  override get message(): string {
    const progress = this.unpacking
      ? "unpacking"
      : `${megabytes(this.downloadedBytes)} of ${megabytes(this.totalBytes)} MB downloaded`;
    return `CoCode is installing its headless browser (${progress}). Try again in a minute.`;
  }
}

export class PreviewBrowserUnsupportedError extends Schema.TaggedError<PreviewBrowserUnsupportedError>()(
  "PreviewBrowserUnsupportedError",
  { platform: Schema.String, arch: Schema.String },
) {
  override get message(): string {
    return `CoCode's headless browser is not available on ${this.platform}-${this.arch}: Chrome for Testing has no headless shell for it.`;
  }
}

export class PreviewBrowser extends Context.Service<
  PreviewBrowser,
  {
    /** Starts installation on first call; returns progress after a bounded wait while installation continues. */
    readonly executable: Effect.Effect<
      string,
      PreviewBrowserInstallError | PreviewBrowserInstallingError | PreviewBrowserUnsupportedError
    >;
    readonly installed: Effect.Effect<Option.Option<string>>;
    readonly fullExecutable: Effect.Effect<
      string,
      PreviewBrowserInstallError | PreviewBrowserInstallingError | PreviewBrowserUnsupportedError
    >;
    readonly fullInstalled: Effect.Effect<Option.Option<string>>;
  }
>()("cocode/preview/PreviewBrowser") {}

export interface PreviewBrowserOptions {
  readonly baseDir: string;
  readonly release?: PreviewBrowserRelease | null;
  readonly fullRelease?: PreviewBrowserRelease | null;
  /** How long a caller waits on an install in progress. Provider tool calls time out near 60s. */
  readonly wait?: Duration.Input;
}

const DOWNLOAD_TIMEOUT = "15 minutes";
const STAGING_STALE_AFTER_MS = 60 * 60_000;

const wrapFailure = (detail: string) => (cause: unknown) =>
  isInstallError(cause) ? cause : new PreviewBrowserInstallError({ detail, cause });

type InstallState =
  | { readonly _tag: "idle" }
  | {
      readonly _tag: "installing";
      readonly done: Deferred.Deferred<string, PreviewBrowserInstallError>;
    }
  | { readonly _tag: "installed"; readonly executable: string }
  | { readonly _tag: "failed"; readonly error: PreviewBrowserInstallError };

const readSymlinkTarget = (
  readable: NodeStream.Readable,
): Effect.Effect<string, PreviewBrowserInstallError> =>
  Effect.callback<string, PreviewBrowserInstallError>((resume) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (detail: string, cause?: unknown) => {
      if (settled) return;
      settled = true;
      readable.destroy();
      resume(Effect.fail(new PreviewBrowserInstallError({ detail, cause })));
    };
    readable.on("data", (chunk: Buffer | Uint8Array) => {
      total += chunk.byteLength;
      if (total > MAX_SYMLINK_TARGET_BYTES) {
        fail("The archive contains an oversized symlink target.");
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    readable.on("error", (cause) => fail("Could not read an archive symlink.", cause));
    readable.on("end", () => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed(Buffer.concat(chunks, total).toString("utf8")));
    });
    return Effect.sync(() => {
      readable.destroy();
    });
  });

/**
 * Validates that every macOS `.app` symlink target is relative, cycle-free, and stays inside
 * the staged `.app` root even when links chain through one another.
 */
export function validateStagedAppSymlinks(
  path: Path.Path,
  appRoot: string,
  symlinks: ReadonlyMap<string, string>,
): boolean {
  const normalizedRoot = path.resolve(appRoot);
  const insideRoot = (candidate: string) =>
    candidate === normalizedRoot || candidate.startsWith(`${normalizedRoot}${path.sep}`);
  const isSafeRelativeTarget = (rawTarget: string) =>
    rawTarget.length > 0 &&
    !rawTarget.includes("\0") &&
    !rawTarget.startsWith("/") &&
    !rawTarget.startsWith("\\") &&
    !/^[a-zA-Z]:/.test(rawTarget);

  for (const [linkAbs, rawTarget] of symlinks) {
    if (!insideRoot(linkAbs) || !isSafeRelativeTarget(rawTarget)) return false;

    const pending = rawTarget.split(/[\\/]+/).filter((segment) => segment.length > 0);
    let current = path.dirname(linkAbs);
    let expansions = 0;

    while (pending.length > 0) {
      const segment = pending.shift();
      if (segment === undefined || segment === ".") continue;
      if (segment === "..") {
        current = path.dirname(current);
        if (!insideRoot(current)) return false;
        continue;
      }
      current = path.join(current, segment);
      if (!insideRoot(current)) return false;
      const chained = symlinks.get(current);
      if (chained !== undefined) {
        expansions += 1;
        if (expansions > MAX_SYMLINK_HOPS || !isSafeRelativeTarget(chained)) return false;
        current = path.dirname(current);
        const targetSegments = chained.split(/[\\/]+/).filter((part) => part.length > 0);
        pending.unshift(...targetSegments);
      }
    }
  }
  return true;
}

const makeBinaryInstaller = Effect.fn("PreviewBrowser.makeBinaryInstaller")(function* (config: {
  readonly baseDir: string;
  readonly toolDirName: string;
  readonly archivePrefix: (platformName: string) => string;
  readonly executableRelativePath: string;
  readonly allowAppSymlinks: boolean;
  readonly release: PreviewBrowserRelease | null;
  readonly wait: Duration.Input;
  readonly spanName: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  // Installs belong to the service, so they finish even when no caller is still waiting.
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const release = config.release;
  const installRoot = path.join(
    config.baseDir,
    "tools",
    config.toolDirName,
    release?.platform ?? `${platform}-${arch}`,
  );
  const gate = yield* Semaphore.make(1);
  let state: InstallState = { _tag: "idle" };
  const progress = { downloadedBytes: 0, unpacking: false };

  const installedExecutable = (targetRelease: PreviewBrowserRelease) => {
    const executable = path.join(installRoot, targetRelease.version, config.executableRelativePath);
    return fs.stat(executable).pipe(
      Effect.map((info) =>
        info.type === "File" && (platform === "win32" || (info.mode & 0o111) !== 0)
          ? Option.some(executable)
          : Option.none<string>(),
      ),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
  };

  const download = Effect.fn("PreviewBrowser.download")(
    function* (targetRelease: PreviewBrowserRelease, archivePath: string) {
      const response = yield* http
        .execute(HttpClientRequest.get(targetRelease.url))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const contentLength = response.headers["content-length"];
      const contentEncoding = response.headers["content-encoding"]?.trim().toLowerCase();
      if (
        (contentEncoding === undefined || contentEncoding === "identity") &&
        contentLength !== undefined &&
        Number(contentLength) !== targetRelease.bytes
      ) {
        return yield* new PreviewBrowserInstallError({
          detail: "The download size did not match the pinned release.",
        });
      }
      const hash = NodeCrypto.createHash("sha256");
      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.suspend(() => {
            progress.downloadedBytes += chunk.byteLength;
            if (progress.downloadedBytes > targetRelease.bytes) {
              return Effect.fail(
                new PreviewBrowserInstallError({
                  detail: "The download was larger than the pinned release.",
                }),
              );
            }
            hash.update(chunk);
            return Effect.void;
          }),
        ),
        Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
      );
      if (
        progress.downloadedBytes !== targetRelease.bytes ||
        hash.digest("hex") !== targetRelease.sha256
      ) {
        return yield* new PreviewBrowserInstallError({
          detail: "The download failed its size or SHA-256 check. Nothing was installed.",
        });
      }
    },
    Effect.timeout(DOWNLOAD_TIMEOUT),
    Effect.mapError(
      wrapFailure(
        "The download from storage.googleapis.com failed. Check this machine's network access.",
      ),
    ),
  );

  const extract = Effect.fn("PreviewBrowser.extract")(
    function* (targetRelease: PreviewBrowserRelease, archivePath: string, destination: string) {
      const archive = yield* openZipArchive(
        archivePath,
        (detail, cause) => new PreviewBrowserInstallError({ detail, cause }),
      );
      const unsafe = new PreviewBrowserInstallError({
        detail: "The archive contains an unexpected or unsafe entry.",
      });
      const root = config.archivePrefix(targetRelease.platform);
      const appPrefix = `${FULL_CHROME_MAC_APP}/`;
      const appRoot = path.resolve(destination, FULL_CHROME_MAC_APP);
      yield* fs.makeDirectory(destination);
      const pendingSymlinks = new Map<string, string>();
      const seenPaths = new Set<string>();
      let foundExecutable = false;

      for (;;) {
        const entry = yield* archive.next;
        if (!entry) break;
        const unixMode = entry.externalFileAttributes >>> 16;
        const unixType = unixMode & 0o170000;
        const isDirectory = entry.fileName.endsWith("/");
        const isSymlink = unixType === 0o120000;
        const relative = entry.fileName.startsWith(root) ? entry.fileName.slice(root.length) : null;
        const target = relative === null ? null : path.resolve(destination, relative);
        if (
          relative === null ||
          target === null ||
          (relative !== "" && !target.startsWith(`${destination}${path.sep}`)) ||
          relative.split("/").includes("..") ||
          (entry.generalPurposeBitFlag & 1) !== 0 ||
          ![0, 8].includes(entry.compressionMethod)
        ) {
          return yield* unsafe;
        }
        if (isSymlink) {
          if (
            !config.allowAppSymlinks ||
            isDirectory ||
            !relative.startsWith(appPrefix) ||
            seenPaths.has(target)
          ) {
            return yield* unsafe;
          }
          seenPaths.add(target);
          const linkTarget = yield* Effect.scoped(
            archive.streamEntry(entry).pipe(Effect.flatMap(readSymlinkTarget)),
          );
          pendingSymlinks.set(target, linkTarget);
          continue;
        }
        if (unixType !== 0 && unixType !== (isDirectory ? 0o040000 : 0o100000)) {
          return yield* unsafe;
        }
        if (isDirectory) {
          yield* fs.makeDirectory(target, { recursive: true });
          continue;
        }
        if (seenPaths.has(target)) {
          return yield* unsafe;
        }
        seenPaths.add(target);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* Effect.gen(function* () {
          const readable = yield* archive.streamEntry(entry);
          yield* EffectNodeStream.fromReadable<Uint8Array, PreviewBrowserInstallError>({
            evaluate: () => readable,
            onError: wrapFailure("Could not unpack the browser."),
          }).pipe(Stream.run(fs.sink(target, { flag: "wx" })));
        }).pipe(Effect.scoped);
        // The binary and its shared libraries carry exec bits in the archive.
        if (platform !== "win32" && (unixMode & 0o777) !== 0) {
          yield* fs.chmod(target, unixMode & 0o777);
        }
        if (relative === config.executableRelativePath) foundExecutable = true;
      }

      if (pendingSymlinks.size > 0) {
        if (!validateStagedAppSymlinks(path, appRoot, pendingSymlinks)) {
          return yield* unsafe;
        }
        for (const [linkAbs, linkTarget] of pendingSymlinks) {
          yield* fs.makeDirectory(path.dirname(linkAbs), { recursive: true });
          yield* fs.symlink(linkTarget, linkAbs);
        }
      }

      if (!foundExecutable) {
        return yield* new PreviewBrowserInstallError({
          detail: `The archive does not contain ${config.executableRelativePath}.`,
        });
      }
    },
    Effect.scoped,
    Effect.mapError(
      wrapFailure(
        "Could not unpack the browser. Check free disk space in CoCode's home directory.",
      ),
    ),
  );

  const install = Effect.fn("PreviewBrowser.install")(
    function* (targetRelease: PreviewBrowserRelease) {
      yield* Effect.gen(function* () {
        yield* fs.makeDirectory(installRoot, { recursive: true });
        // Staging shares the install root's filesystem so publishing is one rename.
        const staging = yield* fs.makeTempDirectoryScoped({
          directory: installRoot,
          prefix: ".install-",
        });
        const archivePath = path.join(staging, "download.zip");
        const unpacked = path.join(staging, "browser");
        yield* download(targetRelease, archivePath);
        progress.unpacking = true;
        yield* extract(targetRelease, archivePath, unpacked);
        const destination = path.join(installRoot, targetRelease.version);
        yield* fs.remove(destination, { recursive: true, force: true });
        yield* fs.rename(unpacked, destination);
      }).pipe(Effect.scoped);
      // Shared homes may still use the newest other version or staging directories touched within the last hour.
      const entries = yield* fs.readDirectory(installRoot);
      const previous = entries
        .filter((name) => name !== targetRelease.version && !name.startsWith("."))
        .toSorted((left, right) => right.localeCompare(left, "en", { numeric: true }))[0];
      const now = yield* Clock.currentTimeMillis;
      yield* Effect.forEach(
        entries.filter((name) => name !== targetRelease.version && name !== previous),
        (name) =>
          Effect.gen(function* () {
            const target = path.join(installRoot, name);
            if (name.startsWith(".install-")) {
              const info = yield* fs.stat(target);
              const modifiedAt = Option.match(info.mtime, {
                onNone: () => now,
                onSome: (date) => date.getTime(),
              });
              if (now - modifiedAt < STAGING_STALE_AFTER_MS) return;
            }
            yield* fs.remove(target, { recursive: true, force: true });
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not remove an old preview browser.", { name, cause }),
            ),
          ),
        { discard: true },
      );
      return path.join(installRoot, targetRelease.version, config.executableRelativePath);
    },
    Effect.mapError(wrapFailure("Could not save the browser in CoCode's home directory.")),
  );

  const join = (targetRelease: PreviewBrowserRelease) =>
    gate.withPermit(
      Effect.gen(function* () {
        if (state._tag === "installing") return state;
        if (state._tag === "failed") {
          const failed = state;
          state = { _tag: "idle" };
          return failed;
        }
        const existing = yield* installedExecutable(targetRelease);
        if (Option.isSome(existing)) {
          state = { _tag: "installed", executable: existing.value };
          return state;
        }
        const done = yield* Deferred.make<string, PreviewBrowserInstallError>();
        progress.downloadedBytes = 0;
        progress.unpacking = false;
        const installing: InstallState = { _tag: "installing", done };
        state = installing;
        yield* install(targetRelease).pipe(
          Effect.onExit((exit) =>
            gate
              .withPermit(
                Effect.sync(() => {
                  state = Exit.isSuccess(exit)
                    ? { _tag: "installed", executable: exit.value }
                    : {
                        _tag: "failed",
                        error: Option.getOrElse(
                          Cause.findErrorOption(exit.cause),
                          () => new PreviewBrowserInstallError({ detail: "The install stopped." }),
                        ),
                      };
                }),
              )
              .pipe(Effect.andThen(Deferred.done(done, exit))),
          ),
          Effect.ignoreCause,
          Effect.interruptible,
          Effect.forkIn(serviceScope),
        );
        return installing;
      }),
    );

  const clearFailure = (error: PreviewBrowserInstallError) =>
    gate.withPermit(
      Effect.sync(() => {
        if (state._tag === "failed" && state.error === error) state = { _tag: "idle" };
      }),
    );

  const executable = Effect.gen(function* () {
    if (release === null) {
      return yield* new PreviewBrowserUnsupportedError({ platform, arch });
    }
    const current = yield* join(release);
    switch (current._tag) {
      case "installed":
        return current.executable;
      case "failed":
        return yield* current.error;
      case "installing":
        return yield* Deferred.await(current.done).pipe(
          Effect.tapError(clearFailure),
          Effect.timeoutOrElse({
            duration: config.wait,
            orElse: () =>
              Effect.fail(
                new PreviewBrowserInstallingError({
                  downloadedBytes: progress.downloadedBytes,
                  totalBytes: release.bytes,
                  unpacking: progress.unpacking,
                }),
              ),
          }),
        );
    }
  }).pipe(Effect.withSpan(config.spanName));

  const installed = release === null ? Effect.succeedNone : installedExecutable(release);

  return { executable, installed };
});

export const makePreviewBrowser = Effect.fn("PreviewBrowser.make")(function* (
  options: PreviewBrowserOptions,
) {
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const wait = options.wait ?? "45 seconds";

  const shell = yield* makeBinaryInstaller({
    baseDir: options.baseDir,
    toolDirName: "chrome-headless-shell",
    archivePrefix: (chrome) => `chrome-headless-shell-${chrome}/`,
    executableRelativePath:
      platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell",
    allowAppSymlinks: false,
    release:
      options.release === undefined ? previewBrowserRelease(platform, arch) : options.release,
    wait,
    spanName: "PreviewBrowser.executable",
  });

  const full = yield* makeBinaryInstaller({
    baseDir: options.baseDir,
    toolDirName: "chrome",
    archivePrefix: (chrome) => `chrome-${chrome}/`,
    executableRelativePath: fullChromeExecutableRelativePath(platform),
    allowAppSymlinks: platform === "darwin",
    release:
      options.fullRelease === undefined ? fullChromeRelease(platform, arch) : options.fullRelease,
    wait,
    spanName: "PreviewBrowser.fullExecutable",
  });

  return PreviewBrowser.of({
    executable: shell.executable,
    installed: shell.installed,
    fullExecutable: full.executable,
    fullInstalled: full.installed,
  });
});

export const layer = Layer.effect(
  PreviewBrowser,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* makePreviewBrowser({ baseDir: config.baseDir });
  }),
);
