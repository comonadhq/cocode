// @effect-diagnostics nodeBuiltinImport:off -- Uses node:crypto for content digests and node:fs/promises lstat for symlink-safe directory staging.
import {
  BROWSER_EXTENSION_MAX_ARCHIVE_BYTES,
  BROWSER_EXTENSION_MAX_FILE_COUNT,
  BROWSER_EXTENSION_MAX_UNPACKED_BYTES,
  BrowserExtensionError,
  BrowserExtensionId,
  BrowserExtensionSourceKind,
  type BrowserExtensionSourceInput,
  type BrowserExtensionUpdateResult,
  type InstalledBrowserExtension,
  type StagedBrowserExtension,
  computeExpandedPermissions,
  isExtensionEligibleProfileId,
} from "@cocode/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import type * as NodeStream from "node:stream";

import { writeFileStringAtomically } from "../atomicWrite.ts";
import { openZipArchiveFromBuffer } from "../zipArchive.ts";
import { extensionIdFromDigest16, extensionIdFromPublicKeyDer, verifyCrx3 } from "./crx3.ts";
import { downloadChromeWebStoreCrx } from "./storeClient.ts";

const isBrowserExtensionError = Schema.is(BrowserExtensionError);
const LocaleMessagesJson = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      message: Schema.optionalKey(Schema.String),
    }),
  ),
);
const decodeLocaleMessagesJson = Schema.decodeUnknownEffect(LocaleMessagesJson);

const STAGING_TTL_MS = 15 * 60_000;
const REGISTRY_FILE = "registry.json";

const StoredExtensionRecord = Schema.Struct({
  extensionId: BrowserExtensionId,
  name: Schema.String,
  version: Schema.String,
  description: Schema.optionalKey(Schema.String),
  manifestVersion: Schema.Literal(3),
  sourceKind: BrowserExtensionSourceKind,
  storeId: Schema.optionalKey(BrowserExtensionId),
  artifactSha256: Schema.String,
  installedAt: Schema.String,
  permissions: Schema.Array(Schema.String),
  optionalPermissions: Schema.Array(Schema.String),
  hostPermissions: Schema.Array(Schema.String),
  relativeDir: Schema.String,
});
type StoredExtensionRecord = typeof StoredExtensionRecord.Type;

const ExtensionRegistryFile = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  extensions: Schema.Record(Schema.String, StoredExtensionRecord),
  bindings: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Boolean)),
});
type ExtensionRegistryFile = typeof ExtensionRegistryFile.Type;

const ExtensionRegistryJson = Schema.fromJsonString(ExtensionRegistryFile);
const decodeRegistryJson = Schema.decodeEffect(ExtensionRegistryJson);
const encodeRegistryJson = Schema.encodeEffect(ExtensionRegistryJson);

const EMPTY_REGISTRY: ExtensionRegistryFile = {
  schemaVersion: 1,
  extensions: {},
  bindings: {},
};

const ManifestSchema = Schema.Struct({
  manifest_version: Schema.Number,
  name: Schema.String,
  version: Schema.String,
  description: Schema.optionalKey(Schema.String),
  default_locale: Schema.optionalKey(Schema.String),
  key: Schema.optionalKey(Schema.String),
  permissions: Schema.optionalKey(Schema.Array(Schema.String)),
  optional_permissions: Schema.optionalKey(Schema.Array(Schema.String)),
  host_permissions: Schema.optionalKey(Schema.Array(Schema.String)),
  content_scripts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        matches: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
});
const decodeManifestJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ManifestSchema));

interface StagedEntry {
  readonly stagingToken: string;
  readonly bindingKey: string;
  readonly profileId: string;
  readonly directory: string;
  readonly staged: StagedBrowserExtension;
  readonly createdAtMs: number;
}

export interface EnabledExtensionDirectory {
  readonly extensionId: BrowserExtensionId;
  readonly version: string;
  readonly directory: string;
}

export interface BrowserExtensionStoreOptions {
  readonly storeDir: string;
  readonly chromeVersion: string;
  readonly checkPolicy: () => Effect.Effect<void, BrowserExtensionError>;
  readonly fetchImpl?: typeof fetch;
  readonly publisherKeyHashes?: ReadonlySet<string>;
}

const unsafeArchiveError = (detail: string, cause?: unknown) =>
  new BrowserExtensionError({
    reason: "unsafe-archive",
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const readStreamBounded = (
  readable: NodeStream.Readable,
  maxBytes: number,
): Effect.Effect<Buffer, BrowserExtensionError> =>
  Effect.callback<Buffer, BrowserExtensionError>((resume) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: BrowserExtensionError) => {
      if (settled) return;
      settled = true;
      readable.destroy();
      resume(Effect.fail(error));
    };
    readable.on("data", (chunk: Buffer | Uint8Array) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        fail(unsafeArchiveError("Unpacked extension exceeds the 50 MB size limit."));
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    readable.on("error", (cause) => {
      fail(unsafeArchiveError("Could not read extension archive entry.", cause));
    });
    readable.on("end", () => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed(Buffer.concat(chunks, total)));
    });
    return Effect.sync(() => {
      readable.destroy();
    });
  });

function validateRelativeArchivePath(rawPath: string): string | null {
  if (rawPath.length === 0 || rawPath.includes("\0") || rawPath.includes("\\")) return null;
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) return null;
  const trimmed = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  if (trimmed.length === 0) return "";
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return segments.join("/");
}

const extractZipSafe = Effect.fn("browserExtensions.extractZipSafe")(
  function* (zipBuffer: Buffer, destination: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const archive = yield* openZipArchiveFromBuffer(zipBuffer, (detail, cause) =>
      unsafeArchiveError(detail, cause),
    );
    if (archive.entryCount > BROWSER_EXTENSION_MAX_FILE_COUNT) {
      return yield* unsafeArchiveError("Extension archive exceeds the 5,000 file limit.");
    }

    yield* fs.makeDirectory(destination, { recursive: true });
    const seenPaths = new Set<string>();
    let fileCount = 0;
    let totalBytes = 0;

    for (;;) {
      const entry = yield* archive.next;
      if (!entry) break;
      const isDirectory = entry.fileName.endsWith("/");
      const unixMode = entry.externalFileAttributes >>> 16;
      const unixType = unixMode & 0o170000;
      if (
        (entry.generalPurposeBitFlag & 1) !== 0 ||
        ![0, 8].includes(entry.compressionMethod) ||
        (unixType !== 0 && unixType !== (isDirectory ? 0o040000 : 0o100000))
      ) {
        return yield* unsafeArchiveError(
          "Extension archive contains an encrypted, symlink, or unsupported entry.",
        );
      }
      const normalized = validateRelativeArchivePath(entry.fileName);
      if (normalized === null) {
        return yield* unsafeArchiveError("Extension archive contains an unsafe entry path.");
      }
      if (normalized === "") continue;
      const dedupeKey = normalized.toLowerCase();
      if (seenPaths.has(dedupeKey)) {
        return yield* unsafeArchiveError(
          `Extension archive contains duplicate path entries for ${normalized}.`,
        );
      }
      seenPaths.add(dedupeKey);

      const target = path.resolve(destination, normalized);
      if (target !== destination && !target.startsWith(`${destination}${path.sep}`)) {
        return yield* unsafeArchiveError("Extension archive entry escapes destination directory.");
      }

      if (isDirectory) {
        yield* fs.makeDirectory(target, { recursive: true });
        continue;
      }

      fileCount += 1;
      if (fileCount > BROWSER_EXTENSION_MAX_FILE_COUNT) {
        return yield* unsafeArchiveError("Extension archive exceeds the 5,000 file limit.");
      }

      const remaining = BROWSER_EXTENSION_MAX_UNPACKED_BYTES - totalBytes;
      const bytes = yield* Effect.scoped(
        archive
          .streamEntry(entry)
          .pipe(Effect.flatMap((stream) => readStreamBounded(stream, remaining))),
      );
      totalBytes += bytes.byteLength;
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFile(target, bytes);
    }
  },
  Effect.scoped,
  Effect.mapError((cause) =>
    isBrowserExtensionError(cause)
      ? cause
      : unsafeArchiveError("Could not extract extension archive.", cause),
  ),
);

const copyUnpackedDirectorySafe = Effect.fn("browserExtensions.copyUnpackedDirectorySafe")(
  function* (sourceDir: string, destination: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolvedSource = path.resolve(sourceDir);
    const rootStat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(resolvedSource),
      catch: (cause) =>
        new BrowserExtensionError({
          reason: "invalid-source",
          detail: "Extension folder does not exist or cannot be read.",
          cause,
        }),
    });
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return yield* new BrowserExtensionError({
        reason: "invalid-source",
        detail: "Extension source must be a real directory, not a symlink or file.",
      });
    }

    yield* fs.makeDirectory(destination, { recursive: true });
    let fileCount = 0;
    let totalBytes = 0;
    const queue: Array<{ readonly rel: string; readonly abs: string }> = [
      { rel: "", abs: resolvedSource },
    ];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const entries = yield* Effect.tryPromise({
        try: () => NodeFSP.readdir(current.abs),
        catch: (cause) => unsafeArchiveError("Could not read unpacked extension folder.", cause),
      });
      entries.sort();
      for (const name of entries) {
        if (name === "." || name === ".." || name.includes("\0")) {
          return yield* unsafeArchiveError("Extension folder contains an invalid file name.");
        }
        const srcEntry = path.join(current.abs, name);
        const relEntry = current.rel === "" ? name : `${current.rel}/${name}`;
        const dstEntry = path.resolve(destination, relEntry);
        if (!dstEntry.startsWith(`${destination}${path.sep}`)) {
          return yield* unsafeArchiveError("Extension folder entry escapes destination.");
        }
        const stat = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(srcEntry),
          catch: (cause) => unsafeArchiveError("Could not inspect extension file.", cause),
        });
        if (stat.isSymbolicLink()) {
          return yield* unsafeArchiveError(
            `Extension folder contains a symbolic link (${relEntry}), which is not allowed.`,
          );
        }
        if (stat.isDirectory()) {
          yield* fs.makeDirectory(dstEntry, { recursive: true });
          queue.push({ rel: relEntry, abs: srcEntry });
          continue;
        }
        if (!stat.isFile()) {
          return yield* unsafeArchiveError(
            `Extension folder contains an unsupported special file (${relEntry}).`,
          );
        }
        fileCount += 1;
        if (fileCount > BROWSER_EXTENSION_MAX_FILE_COUNT) {
          return yield* unsafeArchiveError("Unpacked extension exceeds the 5,000 file limit.");
        }
        totalBytes += stat.size;
        if (totalBytes > BROWSER_EXTENSION_MAX_UNPACKED_BYTES) {
          return yield* unsafeArchiveError("Unpacked extension exceeds the 50 MB size limit.");
        }
        const bytes = yield* fs
          .readFile(srcEntry)
          .pipe(
            Effect.mapError((cause) => unsafeArchiveError("Could not copy extension file.", cause)),
          );
        yield* fs.writeFile(dstEntry, bytes);
      }
    }
  },
  Effect.mapError((cause) =>
    isBrowserExtensionError(cause)
      ? cause
      : unsafeArchiveError("Could not copy unpacked extension folder.", cause),
  ),
);

const hashDirectoryTree = Effect.fn("browserExtensions.hashDirectoryTree")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hash = NodeCrypto.createHash("sha256");

  // Recursive per-directory walk inside the traced hashDirectory span.
  const walk: (rel: string) => Effect.Effect<void, BrowserExtensionError> = Effect.fnUntraced(
    function* (rel: string) {
      const current = rel === "" ? dir : path.join(dir, rel);
      const rawEntries = yield* fs
        .readDirectory(current)
        .pipe(
          Effect.mapError((cause) => unsafeArchiveError("Could not hash staged extension.", cause)),
        );
      const entries = [...rawEntries].sort();
      for (const name of entries) {
        const entryRel = rel === "" ? name : `${rel}/${name}`;
        const entryAbs = path.join(dir, entryRel);
        const stat = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(entryAbs),
          catch: (cause) => unsafeArchiveError("Could not inspect staged extension.", cause),
        });
        if (stat.isDirectory()) {
          hash.update(`dir:${entryRel}\0`);
          yield* walk(entryRel);
        } else if (stat.isFile()) {
          const content = yield* fs
            .readFile(entryAbs)
            .pipe(
              Effect.mapError((cause) =>
                unsafeArchiveError("Could not hash extension file.", cause),
              ),
            );
          hash.update(`file:${entryRel}:${content.byteLength}\0`);
          hash.update(content);
        }
      }
    },
  );

  yield* walk("");
  return hash.digest("hex");
});

const resolveLocalizedString = Effect.fn("browserExtensions.resolveLocalizedString")(function* (
  extensionDir: string,
  defaultLocale: string | undefined,
  raw: string,
) {
  const match = /^__MSG_([A-Za-z0-9_@]+)__$/.exec(raw.trim());
  if (!match) return raw.trim();
  const messageKey = match[1]!;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const locales = [defaultLocale, "en", "en_US"].filter(
    (locale): locale is string => locale !== undefined && /^[A-Za-z0-9_-]+$/.test(locale),
  );
  for (const locale of locales) {
    const messagesPath = path.join(extensionDir, "_locales", locale, "messages.json");
    const text = yield* fs.readFileString(messagesPath).pipe(Effect.orElseSucceed(() => null));
    if (text === null) continue;
    const parsed = yield* decodeLocaleMessagesJson(text).pipe(Effect.orElseSucceed(() => null));
    if (parsed === null) continue;
    const hit = Object.entries(parsed).find(
      ([key]) => key.toLowerCase() === messageKey.toLowerCase(),
    );
    const message = hit?.[1].message?.trim();
    if (message !== undefined && message.length > 0) {
      return message;
    }
  }
  return raw.trim();
});

const locateExtensionRoot = Effect.fn("browserExtensions.locateExtensionRoot")(function* (
  extractedDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootManifest = path.join(extractedDir, "manifest.json");
  if (yield* fs.exists(rootManifest).pipe(Effect.orElseSucceed(() => false))) {
    return extractedDir;
  }
  const topEntries = (yield* fs
    .readDirectory(extractedDir)
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))).filter(
    (name) => name !== "__MACOSX" && name !== ".DS_Store",
  );
  if (topEntries.length === 1) {
    const nested = path.join(extractedDir, topEntries[0]!);
    if (
      yield* fs.exists(path.join(nested, "manifest.json")).pipe(Effect.orElseSucceed(() => false))
    ) {
      return nested;
    }
  }
  return yield* new BrowserExtensionError({
    reason: "manifest-unsupported",
    detail: "Extension package does not contain a top-level manifest.json.",
  });
});

const validateUnpackedManifest = Effect.fn("browserExtensions.validateUnpackedManifest")(function* (
  extensionDir: string,
  fallbackIdSeed: string,
  verifiedCrxId?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifestPath = path.join(extensionDir, "manifest.json");
  const rawJson = yield* fs.readFileString(manifestPath).pipe(
    Effect.mapError(
      (cause) =>
        new BrowserExtensionError({
          reason: "manifest-unsupported",
          detail: "Extension does not contain a readable manifest.json.",
          cause,
        }),
    ),
  );
  const manifest = yield* decodeManifestJson(rawJson).pipe(
    Effect.mapError(
      (cause) =>
        new BrowserExtensionError({
          reason: "manifest-unsupported",
          detail: "Extension manifest.json is malformed or missing required fields.",
          cause,
        }),
    ),
  );
  if (manifest.manifest_version !== 3) {
    return yield* new BrowserExtensionError({
      reason: "manifest-unsupported",
      detail: `Only Manifest V3 extensions are supported (found manifest_version ${manifest.manifest_version}).`,
    });
  }
  const name = yield* resolveLocalizedString(extensionDir, manifest.default_locale, manifest.name);
  const version = manifest.version.trim();
  if (name.length === 0 || version.length === 0) {
    return yield* new BrowserExtensionError({
      reason: "manifest-unsupported",
      detail: "Extension manifest.json must include a non-empty name and version.",
    });
  }
  const description =
    manifest.description === undefined
      ? undefined
      : yield* resolveLocalizedString(extensionDir, manifest.default_locale, manifest.description);

  let extensionId: string;
  if (verifiedCrxId !== undefined) {
    extensionId = verifiedCrxId;
  } else if (manifest.key !== undefined && manifest.key.trim().length > 0) {
    const keyDer = Buffer.from(manifest.key.trim(), "base64");
    extensionId =
      keyDer.byteLength >= 32
        ? extensionIdFromPublicKeyDer(keyDer)
        : extensionIdFromDigest16(
            NodeCrypto.createHash("sha256")
              .update(`cocode-extension-id:${fallbackIdSeed}`)
              .digest(),
          );
  } else {
    extensionId = extensionIdFromDigest16(
      NodeCrypto.createHash("sha256").update(`cocode-extension-id:${fallbackIdSeed}`).digest(),
    );
  }

  const contentScriptMatches = (manifest.content_scripts ?? []).flatMap(
    (script) => script.matches ?? [],
  );
  const permissions = [...new Set(manifest.permissions ?? [])];
  const optionalPermissions = [...new Set(manifest.optional_permissions ?? [])];
  const hostPermissions = [
    ...new Set([...(manifest.host_permissions ?? []), ...contentScriptMatches]),
  ];

  return {
    extensionId,
    name,
    version,
    ...(description === undefined || description.length === 0 ? {} : { description }),
    permissions,
    optionalPermissions,
    hostPermissions,
  };
});

function decodeBase64Archive(bytesBase64: string): Effect.Effect<Buffer, BrowserExtensionError> {
  return Effect.try({
    try: () => {
      const cleaned = bytesBase64.trim();
      if (cleaned.length === 0) {
        throw new BrowserExtensionError({
          reason: "invalid-source",
          detail: "Extension archive payload is empty.",
        });
      }
      // Base64 expands 3 bytes to 4 characters; reject oversize payloads before allocating.
      const estimatedBytes = Math.floor((cleaned.length * 3) / 4);
      if (estimatedBytes > BROWSER_EXTENSION_MAX_ARCHIVE_BYTES + 4) {
        throw new BrowserExtensionError({
          reason: "unsafe-archive",
          detail: "Extension archive exceeds the 25 MB limit.",
        });
      }
      const buffer = Buffer.from(cleaned, "base64");
      if (buffer.byteLength === 0) {
        throw new BrowserExtensionError({
          reason: "invalid-source",
          detail: "Extension archive could not be decoded from base64.",
        });
      }
      if (buffer.byteLength > BROWSER_EXTENSION_MAX_ARCHIVE_BYTES) {
        throw new BrowserExtensionError({
          reason: "unsafe-archive",
          detail: "Extension archive exceeds the 25 MB limit.",
        });
      }
      return buffer;
    },
    catch: (cause) =>
      isBrowserExtensionError(cause)
        ? cause
        : new BrowserExtensionError({
            reason: "invalid-source",
            detail: "Extension archive payload is invalid.",
            cause,
          }),
  });
}

export const makeBrowserExtensionStore = Effect.fn("BrowserExtensionStore.make")(function* (
  options: BrowserExtensionStoreOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fileServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const lock = yield* Semaphore.make(1);
  const registryPath = path.join(options.storeDir, REGISTRY_FILE);
  const stagingRoot = path.join(options.storeDir, ".staging");
  const versionsRoot = path.join(options.storeDir, "versions");

  const stagedByToken = new Map<string, StagedEntry>();

  const loadRegistry = Effect.fn("BrowserExtensionStore.loadRegistry")(function* () {
    const exists = yield* fs.exists(registryPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return EMPTY_REGISTRY;
    return yield* fs.readFileString(registryPath).pipe(
      Effect.flatMap(decodeRegistryJson),
      Effect.catch((cause) =>
        Effect.logWarning("Ignoring unreadable browser extension registry.", {
          registryPath,
          cause,
        }).pipe(Effect.as(EMPTY_REGISTRY)),
      ),
    );
  });

  const saveRegistry = Effect.fn("BrowserExtensionStore.saveRegistry")(function* (
    registry: ExtensionRegistryFile,
  ) {
    const contents = yield* encodeRegistryJson(registry).pipe(
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Could not encode browser extension registry.",
            cause,
          }),
      ),
    );
    yield* writeFileStringAtomically({ filePath: registryPath, contents }).pipe(
      Effect.provideContext(fileServices),
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Could not save browser extension registry.",
            cause,
          }),
      ),
    );
  });

  const pruneExpiredStaging = Effect.fn("BrowserExtensionStore.pruneExpiredStaging")(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [token, entry] of stagedByToken.entries()) {
      if (now - entry.createdAtMs > STAGING_TTL_MS) {
        stagedByToken.delete(token);
        yield* fs.remove(entry.directory, { recursive: true, force: true }).pipe(Effect.ignore);
      }
    }
  });

  const cleanupUnreferencedVersions = Effect.fn("BrowserExtensionStore.cleanupVersions")(function* (
    registry: ExtensionRegistryFile,
  ) {
    const referencedDirs = new Set(
      Object.values(registry.extensions).map((record) =>
        path.resolve(options.storeDir, record.relativeDir),
      ),
    );
    const extensionIds = yield* fs
      .readDirectory(versionsRoot)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    for (const extensionId of extensionIds) {
      const extRoot = path.join(versionsRoot, extensionId);
      const versions = yield* fs
        .readDirectory(extRoot)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      let remaining = 0;
      for (const versionDir of versions) {
        const fullDir = path.resolve(extRoot, versionDir);
        if (referencedDirs.has(fullDir)) {
          remaining += 1;
        } else {
          yield* fs.remove(fullDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }
      }
      if (remaining === 0) {
        yield* fs.remove(extRoot, { recursive: true, force: true }).pipe(Effect.ignore);
      }
    }
  });

  const toInstalled = (
    record: StoredExtensionRecord,
    enabled: boolean,
    loadError?: string,
  ): InstalledBrowserExtension => ({
    extensionId: record.extensionId,
    name: record.name,
    version: record.version,
    ...(record.description === undefined ? {} : { description: record.description }),
    manifestVersion: 3,
    sourceKind: record.sourceKind,
    ...(record.storeId === undefined ? {} : { storeId: record.storeId }),
    artifactSha256: record.artifactSha256,
    installedAt: record.installedAt,
    permissions: record.permissions,
    optionalPermissions: record.optionalPermissions,
    hostPermissions: record.hostPermissions,
    enabled,
    ...(loadError === undefined ? {} : { loadError }),
  });

  const assertPersistentProfile = (profileId: string) =>
    isExtensionEligibleProfileId(profileId)
      ? Effect.void
      : Effect.fail(
          new BrowserExtensionError({
            reason: "incognito-unsupported",
            detail: "Browser extensions cannot be installed or enabled in Incognito profiles.",
          }),
        );

  const stageUnpackedSource = Effect.fn("BrowserExtensionStore.stageUnpackedSource")(function* (
    bindingKey: string,
    profileId: string,
    source: BrowserExtensionSourceInput,
  ) {
    yield* assertPersistentProfile(profileId);
    yield* options.checkPolicy();
    yield* pruneExpiredStaging();

    const stagingToken = NodeCrypto.randomBytes(16).toString("hex");
    const tokenRoot = path.join(stagingRoot, stagingToken);
    yield* fs.makeDirectory(tokenRoot, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Could not create extension staging folder.",
            cause,
          }),
      ),
    );

    const stageResult = yield* Effect.gen(function* () {
      let verifiedCrxId: string | undefined;
      let storeId: string | undefined;
      let sourceKind: BrowserExtensionSourceKind;
      let fallbackSeed: string;

      switch (source.kind) {
        case "chrome-web-store": {
          const downloaded = yield* downloadChromeWebStoreCrx({
            storeInput: source.storeInput,
            chromeVersion: options.chromeVersion,
            ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          });
          const verified = yield* verifyCrx3(downloaded.bytes, {
            expectedExtensionId: downloaded.extensionId,
            requirePublisherProof: true,
            ...(options.publisherKeyHashes === undefined
              ? {}
              : { publisherKeyHashes: options.publisherKeyHashes }),
          });
          verifiedCrxId = verified.extensionId;
          storeId = downloaded.extensionId;
          sourceKind = "chrome-web-store";
          fallbackSeed = downloaded.extensionId;
          yield* extractZipSafe(verified.zipBytes, tokenRoot);
          break;
        }
        case "archive": {
          const archiveBuffer = yield* decodeBase64Archive(source.bytesBase64);
          if (source.format === "crx") {
            const verified = yield* verifyCrx3(archiveBuffer, {
              requirePublisherProof: false,
            });
            verifiedCrxId = verified.extensionId;
            sourceKind = "crx";
            fallbackSeed = verified.extensionId;
            yield* extractZipSafe(verified.zipBytes, tokenRoot);
          } else {
            sourceKind = "zip";
            fallbackSeed = `zip:${source.fileName.toLowerCase()}`;
            yield* extractZipSafe(archiveBuffer, tokenRoot);
          }
          break;
        }
        case "unpacked": {
          sourceKind = "unpacked";
          fallbackSeed = `unpacked:${path.resolve(source.directoryPath)}`;
          yield* copyUnpackedDirectorySafe(source.directoryPath, tokenRoot);
          break;
        }
      }

      const extensionRoot = yield* locateExtensionRoot(tokenRoot);
      const manifest = yield* validateUnpackedManifest(extensionRoot, fallbackSeed, verifiedCrxId);
      const artifactSha256 = yield* hashDirectoryTree(extensionRoot);
      const registry = yield* lock.withPermit(loadRegistry());
      const existing = registry.extensions[manifest.extensionId] ?? null;
      const expanded = computeExpandedPermissions(
        existing === null
          ? null
          : {
              permissions: existing.permissions,
              optionalPermissions: existing.optionalPermissions,
              hostPermissions: existing.hostPermissions,
            },
        {
          permissions: manifest.permissions,
          optionalPermissions: manifest.optionalPermissions,
          hostPermissions: manifest.hostPermissions,
        },
      );

      const staged: StagedBrowserExtension = {
        stagingToken,
        extensionId: manifest.extensionId,
        name: manifest.name,
        version: manifest.version,
        ...(manifest.description === undefined ? {} : { description: manifest.description }),
        sourceKind,
        ...(storeId === undefined ? {} : { storeId }),
        artifactSha256,
        permissions: manifest.permissions,
        optionalPermissions: manifest.optionalPermissions,
        hostPermissions: manifest.hostPermissions,
        ...(existing === null ? {} : { existingVersion: existing.version }),
        expandedPermissions: expanded.expandedPermissions,
        expandedHostPermissions: expanded.expandedHostPermissions,
        requiresConfirmation: true,
      };
      const now = yield* Clock.currentTimeMillis;
      stagedByToken.set(stagingToken, {
        stagingToken,
        bindingKey,
        profileId,
        directory: extensionRoot,
        staged,
        createdAtMs: now,
      });
      return staged;
    }).pipe(
      Effect.provideContext(fileServices),
      Effect.tapError(() =>
        fs.remove(tokenRoot, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
    );

    return stageResult;
  });

  const commitStaged = Effect.fn("BrowserExtensionStore.commitStaged")(function* (
    bindingKey: string,
    profileId: string,
    stagingToken: string,
  ) {
    yield* assertPersistentProfile(profileId);
    yield* options.checkPolicy();
    return yield* lock.withPermit(
      Effect.gen(function* () {
        yield* pruneExpiredStaging();
        const entry = stagedByToken.get(stagingToken);
        if (
          entry === undefined ||
          entry.bindingKey !== bindingKey ||
          entry.profileId !== profileId
        ) {
          return yield* new BrowserExtensionError({
            reason: "staging-expired",
            detail:
              "Extension confirmation expired or does not match this profile. Stage the extension again.",
          });
        }
        stagedByToken.delete(stagingToken);
        const tokenRoot = path.join(stagingRoot, stagingToken);
        const { staged } = entry;
        const relativeDir = path.join(
          "versions",
          staged.extensionId,
          staged.artifactSha256.slice(0, 16),
        );
        const destination = path.join(options.storeDir, relativeDir);
        const destinationExists = yield* fs
          .exists(destination)
          .pipe(Effect.orElseSucceed(() => false));
        if (!destinationExists) {
          yield* fs.makeDirectory(path.dirname(destination), { recursive: true }).pipe(
            Effect.mapError(
              (cause) =>
                new BrowserExtensionError({
                  reason: "runtime-error",
                  detail: "Could not prepare extension install folder.",
                  cause,
                }),
            ),
          );
          yield* fs.rename(entry.directory, destination).pipe(
            Effect.mapError(
              (cause) =>
                new BrowserExtensionError({
                  reason: "runtime-error",
                  detail: "Could not publish staged extension atomically.",
                  cause,
                }),
            ),
          );
        }
        yield* fs.remove(tokenRoot, { recursive: true, force: true }).pipe(Effect.ignore);

        const registry = yield* loadRegistry();
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const record: StoredExtensionRecord = {
          extensionId: staged.extensionId,
          name: staged.name,
          version: staged.version,
          ...(staged.description === undefined ? {} : { description: staged.description }),
          manifestVersion: 3,
          sourceKind: staged.sourceKind,
          ...(staged.storeId === undefined ? {} : { storeId: staged.storeId }),
          artifactSha256: staged.artifactSha256,
          installedAt: nowIso,
          permissions: staged.permissions,
          optionalPermissions: staged.optionalPermissions,
          hostPermissions: staged.hostPermissions,
          relativeDir,
        };
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 1,
          extensions: {
            ...registry.extensions,
            [record.extensionId]: record,
          },
          bindings: {
            ...registry.bindings,
            [bindingKey]: {
              ...registry.bindings[bindingKey],
              [record.extensionId]: true,
            },
          },
        };
        yield* saveRegistry(nextRegistry);
        yield* cleanupUnreferencedVersions(nextRegistry);
        return toInstalled(record, true);
      }),
    );
  });

  const list = Effect.fn("BrowserExtensionStore.list")(function* (
    bindingKey: string,
    loadErrors?: ReadonlyMap<string, string>,
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const profileMap = registry.bindings[bindingKey] ?? {};
        const items: InstalledBrowserExtension[] = [];
        for (const [extensionId, enabled] of Object.entries(profileMap)) {
          const record = registry.extensions[extensionId];
          if (record === undefined) continue;
          items.push(toInstalled(record, enabled, loadErrors?.get(extensionId)));
        }
        items.sort((left, right) => left.name.localeCompare(right.name));
        return items;
      }),
    );
  });

  const setEnabled = Effect.fn("BrowserExtensionStore.setEnabled")(function* (
    bindingKey: string,
    profileId: string,
    extensionId: BrowserExtensionId,
    enabled: boolean,
  ) {
    yield* assertPersistentProfile(profileId);
    if (enabled) {
      yield* options.checkPolicy();
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const record = registry.extensions[extensionId];
        const profileMap = registry.bindings[bindingKey];
        if (record === undefined || profileMap === undefined || !(extensionId in profileMap)) {
          return yield* new BrowserExtensionError({
            reason: "not-found",
            detail: `Extension ${extensionId} is not installed in this profile.`,
          });
        }
        const nextRegistry: ExtensionRegistryFile = {
          ...registry,
          bindings: {
            ...registry.bindings,
            [bindingKey]: {
              ...profileMap,
              [extensionId]: enabled,
            },
          },
        };
        yield* saveRegistry(nextRegistry);
        return toInstalled(record, enabled);
      }),
    );
  });

  const uninstall = Effect.fn("BrowserExtensionStore.uninstall")(function* (
    bindingKey: string,
    profileId: string,
    extensionId: BrowserExtensionId,
  ) {
    yield* assertPersistentProfile(profileId);
    yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const profileMap = registry.bindings[bindingKey];
        if (profileMap === undefined || !(extensionId in profileMap)) return;
        const nextProfileMap = { ...profileMap };
        delete nextProfileMap[extensionId];
        const nextBindings = { ...registry.bindings };
        if (Object.keys(nextProfileMap).length === 0) {
          delete nextBindings[bindingKey];
        } else {
          nextBindings[bindingKey] = nextProfileMap;
        }
        const stillReferenced = Object.values(nextBindings).some(
          (binding) => extensionId in binding,
        );
        const nextExtensions = { ...registry.extensions };
        if (!stillReferenced) {
          delete nextExtensions[extensionId];
        }
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 1,
          extensions: nextExtensions,
          bindings: nextBindings,
        };
        yield* saveRegistry(nextRegistry);
        yield* cleanupUnreferencedVersions(nextRegistry);
      }),
    );
  });

  const clearBindings = Effect.fn("BrowserExtensionStore.clearBindings")(function* (
    bindingKeys: ReadonlyArray<string>,
  ) {
    if (bindingKeys.length === 0) return;
    yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const nextBindings = { ...registry.bindings };
        let changed = false;
        for (const key of bindingKeys) {
          if (key in nextBindings) {
            delete nextBindings[key];
            changed = true;
          }
        }
        if (!changed) return;
        const nextExtensions: Record<string, StoredExtensionRecord> = {};
        for (const [extensionId, record] of Object.entries(registry.extensions)) {
          if (Object.values(nextBindings).some((binding) => extensionId in binding)) {
            nextExtensions[extensionId] = record;
          }
        }
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 1,
          extensions: nextExtensions,
          bindings: nextBindings,
        };
        yield* saveRegistry(nextRegistry);
        yield* cleanupUnreferencedVersions(nextRegistry);
      }),
    );
  });

  const update = Effect.fn("BrowserExtensionStore.update")(function* (
    bindingKey: string,
    profileId: string,
    extensionId: BrowserExtensionId,
  ): Effect.fn.Return<BrowserExtensionUpdateResult, BrowserExtensionError> {
    yield* assertPersistentProfile(profileId);
    yield* options.checkPolicy();
    const existing = yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const record = registry.extensions[extensionId];
        const profileMap = registry.bindings[bindingKey];
        if (record === undefined || profileMap === undefined || !(extensionId in profileMap)) {
          return yield* new BrowserExtensionError({
            reason: "not-found",
            detail: `Extension ${extensionId} is not installed in this profile.`,
          });
        }
        return { record, enabled: profileMap[extensionId] === true };
      }),
    );
    if (
      existing.record.sourceKind !== "chrome-web-store" ||
      existing.record.storeId === undefined
    ) {
      return yield* new BrowserExtensionError({
        reason: "invalid-source",
        detail:
          "Manual updates are only available for Chrome Web Store extensions. Re-import local extensions to update them.",
      });
    }
    const staged = yield* stageUnpackedSource(bindingKey, profileId, {
      kind: "chrome-web-store",
      storeInput: existing.record.storeId,
    });
    if (
      staged.artifactSha256 === existing.record.artifactSha256 &&
      staged.version === existing.record.version
    ) {
      const tokenRoot = path.join(stagingRoot, staged.stagingToken);
      stagedByToken.delete(staged.stagingToken);
      yield* fs.remove(tokenRoot, { recursive: true, force: true }).pipe(Effect.ignore);
      return {
        status: "up-to-date",
        extension: toInstalled(existing.record, existing.enabled),
      };
    }
    if (staged.expandedPermissions.length > 0 || staged.expandedHostPermissions.length > 0) {
      return {
        status: "confirmation-required",
        staged,
      };
    }
    const committed = yield* commitStaged(bindingKey, profileId, staged.stagingToken);
    if (!existing.enabled) {
      const disabled = yield* setEnabled(bindingKey, profileId, extensionId, false);
      return { status: "updated", extension: disabled };
    }
    return { status: "updated", extension: committed };
  });

  const enabledExtensionDirs = Effect.fn("BrowserExtensionStore.enabledExtensionDirs")(function* (
    bindingKey: string,
    profileId: string,
  ): Effect.fn.Return<ReadonlyArray<EnabledExtensionDirectory>> {
    if (!isExtensionEligibleProfileId(profileId)) return [];
    const policyAllowed = yield* options.checkPolicy().pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!policyAllowed) return [];
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const profileMap = registry.bindings[bindingKey] ?? {};
        const directories: EnabledExtensionDirectory[] = [];
        for (const [extensionId, enabled] of Object.entries(profileMap)) {
          if (!enabled) continue;
          const record = registry.extensions[extensionId];
          if (record === undefined) continue;
          const directory = path.resolve(options.storeDir, record.relativeDir);
          if (
            yield* fs
              .exists(path.join(directory, "manifest.json"))
              .pipe(Effect.orElseSucceed(() => false))
          ) {
            directories.push({
              extensionId: record.extensionId,
              version: record.version,
              directory,
            });
          }
        }
        directories.sort((left, right) => left.extensionId.localeCompare(right.extensionId));
        return directories;
      }),
    );
  });

  return {
    list,
    stage: stageUnpackedSource,
    install: commitStaged,
    setEnabled,
    uninstall,
    clearBindings,
    update,
    enabledExtensionDirs,
  };
});

export type BrowserExtensionStore = Effect.Success<ReturnType<typeof makeBrowserExtensionStore>>;
