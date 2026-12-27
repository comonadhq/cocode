// oxlint-disable effecttsgo/node-builtin-import -- Uses node:crypto for content digests and node:fs/promises lstat for symlink-safe directory staging.
import {
  BROWSER_EXTENSION_MAX_ARCHIVE_BYTES,
  BROWSER_EXTENSION_MAX_COMMANDS,
  BROWSER_EXTENSION_MAX_FILE_COUNT,
  BROWSER_EXTENSION_MAX_ICON_BYTES,
  BROWSER_EXTENSION_MAX_UNPACKED_BYTES,
  BrowserExtensionActionMeta,
  BrowserExtensionCommand,
  BrowserExtensionError,
  BrowserExtensionIconDataUrl,
  BrowserExtensionId,
  type BrowserExtensionListResult,
  type BrowserExtensionProfileState,
  BrowserExtensionSourceKind,
  type BrowserExtensionSourceInput,
  type BrowserExtensionUpdateResult,
  type InstalledBrowserExtension,
  type StagedBrowserExtension,
  computeExpandedPermissions,
  isExtensionEligibleProfileId,
  normalizeExtensionRelativePath,
} from "@cocode/contracts/browserExtension";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import type * as NodeStream from "node:stream";

import { writeFileStringAtomically } from "../atomicWrite.ts";
import * as HostProcess from "../HostProcess.ts";
import { openZipArchiveFromBuffer } from "../zipArchive.ts";
import { extensionIdFromPublicKeyDer, verifyCrx3 } from "./crx3.ts";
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
  iconDataUrl: Schema.optionalKey(BrowserExtensionIconDataUrl),
  action: Schema.optionalKey(BrowserExtensionActionMeta),
  optionsPagePath: Schema.optionalKey(Schema.String),
  commands: Schema.optionalKey(Schema.Array(BrowserExtensionCommand)),
  requestsNativeMessaging: Schema.optionalKey(Schema.Boolean),
  relativeDir: Schema.String,
  enabled: Schema.Boolean,
  sourceSeed: Schema.optionalKey(Schema.String),
  manifestKeyBase64: Schema.optionalKey(Schema.String),
});
type StoredExtensionRecord = typeof StoredExtensionRecord.Type;

const StoredProfileControl = Schema.Struct({
  suspended: Schema.Boolean,
  nativeMessagingEnabled: Schema.optionalKey(Schema.Boolean),
});
type StoredProfileControl = typeof StoredProfileControl.Type;

const ExtensionRegistryFileV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  bindings: Schema.Record(Schema.String, Schema.Record(Schema.String, StoredExtensionRecord)),
});

const ExtensionRegistryFileV2 = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  bindings: Schema.Record(Schema.String, Schema.Record(Schema.String, StoredExtensionRecord)),
  profileControls: Schema.Record(Schema.String, StoredProfileControl),
});
type ExtensionRegistryFile = typeof ExtensionRegistryFileV2.Type;

const AnyExtensionRegistryJson = Schema.fromJsonString(
  Schema.Union([ExtensionRegistryFileV2, ExtensionRegistryFileV1]),
);
const ExtensionRegistryV2Json = Schema.fromJsonString(ExtensionRegistryFileV2);
const decodeRegistryJson = Schema.decodeEffect(AnyExtensionRegistryJson);
const encodeRegistryJson = Schema.encodeEffect(ExtensionRegistryV2Json);

const EMPTY_REGISTRY: ExtensionRegistryFile = {
  schemaVersion: 2,
  bindings: {},
  profileControls: {},
};

const ManifestIconMap = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]);

const ManifestSchema = Schema.Struct({
  manifest_version: Schema.Number,
  name: Schema.String,
  version: Schema.String,
  description: Schema.optionalKey(Schema.String),
  default_locale: Schema.optionalKey(Schema.String),
  key: Schema.optionalKey(Schema.String),
  icons: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  action: Schema.optionalKey(
    Schema.Struct({
      default_title: Schema.optionalKey(Schema.String),
      default_popup: Schema.optionalKey(Schema.String),
      default_icon: Schema.optionalKey(ManifestIconMap),
    }),
  ),
  options_page: Schema.optionalKey(Schema.String),
  options_ui: Schema.optionalKey(
    Schema.Struct({
      page: Schema.optionalKey(Schema.String),
    }),
  ),
  commands: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        description: Schema.optionalKey(Schema.String),
        suggested_key: Schema.optionalKey(
          Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]),
        ),
      }),
    ),
  ),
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
const ManifestRecordJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeManifestRecordJson = Schema.decodeUnknownEffect(ManifestRecordJson);
const encodeManifestRecordJson = Schema.encodeEffect(ManifestRecordJson);

interface StagedEntry {
  readonly stagingToken: string;
  readonly bindingKey: string;
  readonly profileId: string;
  readonly tokenRoot: string;
  readonly directory: string;
  readonly staged: StagedBrowserExtension;
  readonly sourceSeed: string;
  readonly manifestKeyBase64: string;
  readonly createdAtMs: number;
  readonly forUpdate: boolean;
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
  readonly checkNativeMessagingPolicy?: () => Effect.Effect<void, BrowserExtensionError>;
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
    const platform = yield* HostProcess.Platform;
    const resolvedSource = path.resolve(sourceDir);
    const resolvedDestination = path.resolve(destination);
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
    const win32RealRoot =
      platform === "win32"
        ? yield* Effect.tryPromise({
            try: () => NodeFSP.realpath(resolvedSource),
            catch: (cause) =>
              unsafeArchiveError("Could not inspect unpacked extension folder.", cause),
          })
        : null;

    yield* fs.makeDirectory(resolvedDestination, { recursive: true });
    let fileCount = 0;
    let totalBytes = 0;
    const queue: Array<{ readonly rel: string; readonly abs: string }> = [
      { rel: "", abs: resolvedSource },
    ];

    const openFileFlags = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);
    const openDirFlags =
      NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_DIRECTORY ?? 0) |
      (NodeFS.constants.O_NOFOLLOW ?? 0);

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      if (win32RealRoot !== null) {
        const dirStat = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(current.abs),
          catch: (cause) =>
            unsafeArchiveError("Could not inspect unpacked extension folder.", cause),
        });
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
          return yield* unsafeArchiveError("Extension folder entry is not a real directory.");
        }
        const realDir = yield* Effect.tryPromise({
          try: () => NodeFSP.realpath(current.abs),
          catch: (cause) =>
            unsafeArchiveError("Could not inspect unpacked extension folder.", cause),
        });
        const expectedRealDir =
          current.rel === "" ? win32RealRoot : path.resolve(win32RealRoot, current.rel);
        if (realDir !== expectedRealDir) {
          return yield* unsafeArchiveError(
            "Extension folder contains a symbolic link or junction, which is not allowed.",
          );
        }
      } else {
        const dirHandle = yield* Effect.tryPromise({
          try: () => NodeFS.promises.open(current.abs, openDirFlags),
          catch: (cause) => unsafeArchiveError("Could not open unpacked extension folder.", cause),
        });
        yield* Effect.tryPromise({
          try: async () => {
            const stat = await dirHandle.stat();
            if (!stat.isDirectory()) {
              throw unsafeArchiveError("Extension folder entry is not a directory.");
            }
          },
          catch: (cause) =>
            isBrowserExtensionError(cause)
              ? cause
              : unsafeArchiveError("Could not inspect unpacked extension folder.", cause),
        }).pipe(Effect.ensuring(Effect.promise(() => dirHandle.close()).pipe(Effect.ignore)));
      }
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
        const dstEntry = path.resolve(resolvedDestination, relEntry);
        if (!dstEntry.startsWith(`${resolvedDestination}${path.sep}`)) {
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
        const remainingBytes = BROWSER_EXTENSION_MAX_UNPACKED_BYTES - totalBytes;
        if (stat.size > remainingBytes) {
          return yield* unsafeArchiveError("Unpacked extension exceeds the 50 MB size limit.");
        }
        if (win32RealRoot !== null) {
          const realEntry = yield* Effect.tryPromise({
            try: () => NodeFSP.realpath(srcEntry),
            catch: (cause) => unsafeArchiveError("Could not inspect extension file.", cause),
          });
          if (realEntry !== path.resolve(win32RealRoot, relEntry)) {
            return yield* unsafeArchiveError(
              `Extension folder contains a symbolic link (${relEntry}), which is not allowed.`,
            );
          }
        }
        const bytes = yield* Effect.tryPromise({
          try: async () => {
            const handle = await NodeFS.promises.open(srcEntry, openFileFlags);
            try {
              const fdStat = await handle.stat();
              if (!fdStat.isFile()) {
                throw unsafeArchiveError(
                  `Extension folder entry changed to a non-file (${relEntry}).`,
                );
              }
              if (fdStat.size > remainingBytes) {
                throw unsafeArchiveError("Unpacked extension exceeds the 50 MB size limit.");
              }
              const data = await handle.readFile();
              if (data.byteLength > remainingBytes) {
                throw unsafeArchiveError("Unpacked extension exceeds the 50 MB size limit.");
              }
              return data;
            } finally {
              await handle.close();
            }
          },
          catch: (cause) =>
            isBrowserExtensionError(cause)
              ? cause
              : unsafeArchiveError("Could not copy extension file.", cause),
        });
        totalBytes += bytes.byteLength;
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
  const messageKey = match?.[1];
  if (messageKey === undefined) return raw.trim();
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
  const singleEntry = topEntries.length === 1 ? topEntries[0] : undefined;
  if (singleEntry !== undefined) {
    const nested = path.join(extractedDir, singleEntry);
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

const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeStrictManifestKeyDer(rawKey: string): Buffer | null {
  const cleaned = rawKey.replace(/\s+/g, "");
  if (cleaned.length === 0 || cleaned.length % 4 !== 0 || !STRICT_BASE64_PATTERN.test(cleaned)) {
    return null;
  }
  const buffer = Buffer.from(cleaned, "base64");
  return buffer.byteLength >= 32 ? buffer : null;
}

function generateSyntheticManifestKeyBase64(): string {
  const { publicKey } = NodeCrypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  return publicKey.toString("base64");
}

const injectManifestKey = Effect.fn("browserExtensions.injectManifestKey")(function* (
  manifestPath: string,
  rawJson: string,
  manifestKeyBase64: string,
) {
  const parsed = yield* decodeManifestRecordJson(rawJson).pipe(
    Effect.mapError(
      (cause) =>
        new BrowserExtensionError({
          reason: "manifest-unsupported",
          detail: "Extension manifest.json must be a JSON object.",
          cause,
        }),
    ),
  );
  const encoded = yield* encodeManifestRecordJson({ ...parsed, key: manifestKeyBase64 }).pipe(
    Effect.mapError(
      (cause) =>
        new BrowserExtensionError({
          reason: "runtime-error",
          detail: "Could not encode staged manifest.json.",
          cause,
        }),
    ),
  );
  yield* writeFileStringAtomically({ filePath: manifestPath, contents: `${encoded}\n` }).pipe(
    Effect.mapError(
      (cause) =>
        new BrowserExtensionError({
          reason: "runtime-error",
          detail: "Could not write stable extension key to staged manifest.json.",
          cause,
        }),
    ),
  );
});

const PREFERRED_ICON_SIZES = ["32", "48", "64", "16", "128"] as const;

function detectSafeIconMime(filePath: string, bytes: Uint8Array): string | null {
  const lower = filePath.toLowerCase();
  if (
    lower.endsWith(".png") &&
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    lower.endsWith(".webp") &&
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) &&
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    lower.endsWith(".gif") &&
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  return null;
}

function orderedIconCandidates(
  iconSpec: string | Readonly<Record<string, string>> | undefined,
): ReadonlyArray<string> {
  if (iconSpec === undefined) return [];
  if (typeof iconSpec === "string") return [iconSpec];
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const size of PREFERRED_ICON_SIZES) {
    const candidate = iconSpec[size];
    if (candidate !== undefined && !seen.has(candidate)) {
      seen.add(candidate);
      ordered.push(candidate);
    }
  }
  const restKeys = Object.keys(iconSpec).sort((a, b) => Number(a) - Number(b));
  for (const key of restKeys) {
    const candidate = iconSpec[key];
    if (candidate !== undefined && !seen.has(candidate)) {
      seen.add(candidate);
      ordered.push(candidate);
    }
  }
  return ordered;
}

const readBoundedExtensionIcon = Effect.fn("browserExtensions.readBoundedExtensionIcon")(function* (
  extensionDir: string,
  iconSpec: string | Readonly<Record<string, string>> | undefined,
) {
  const path = yield* Path.Path;
  const resolvedRoot = path.resolve(extensionDir);
  const candidates = orderedIconCandidates(iconSpec);
  for (const rawCandidate of candidates) {
    const normalized = normalizeExtensionRelativePath(rawCandidate);
    if (normalized === null) {
      return yield* unsafeArchiveError(
        `Extension icon path "${rawCandidate}" escapes the extension root.`,
      );
    }
    const absPath = path.resolve(resolvedRoot, normalized);
    if (!absPath.startsWith(`${resolvedRoot}${path.sep}`)) {
      return yield* unsafeArchiveError(
        `Extension icon path "${rawCandidate}" escapes the extension root.`,
      );
    }
    const stat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(absPath),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (stat === null) continue;
    if (stat.isSymbolicLink()) {
      return yield* unsafeArchiveError(
        `Extension icon "${normalized}" is a symbolic link, which is not allowed.`,
      );
    }
    if (!stat.isFile() || stat.size === 0 || stat.size > BROWSER_EXTENSION_MAX_ICON_BYTES) {
      continue;
    }
    const bytes = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(absPath),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (
      bytes === null ||
      bytes.byteLength === 0 ||
      bytes.byteLength > BROWSER_EXTENSION_MAX_ICON_BYTES
    ) {
      continue;
    }
    const mime = detectSafeIconMime(normalized, bytes);
    if (mime === null) continue;
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }
  return undefined;
});

const validateExtensionPageFile = Effect.fn("browserExtensions.validateExtensionPageFile")(
  function* (extensionDir: string, rawPage: string, fieldName: string) {
    const path = yield* Path.Path;
    const normalized = normalizeExtensionRelativePath(rawPage, { allowSuffix: true });
    if (normalized === null) {
      return yield* unsafeArchiveError(
        `Extension manifest ${fieldName} path "${rawPage}" is invalid or escapes the extension root.`,
      );
    }
    const filePart = normalized.split(/[?#]/, 1)[0] ?? normalized;
    const resolvedRoot = path.resolve(extensionDir);
    const absPath = path.resolve(resolvedRoot, filePart);
    if (!absPath.startsWith(`${resolvedRoot}${path.sep}`)) {
      return yield* unsafeArchiveError(
        `Extension manifest ${fieldName} path "${rawPage}" escapes the extension root.`,
      );
    }
    const stat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(absPath),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (stat !== null && stat.isSymbolicLink()) {
      return yield* unsafeArchiveError(
        `Extension manifest ${fieldName} "${filePart}" is a symbolic link, which is not allowed.`,
      );
    }
    return normalized;
  },
);

/** Extracts bounded action, icon, options, command, and native-messaging metadata from an MV3 manifest. */
const extractManifestActionMeta = Effect.fn("browserExtensions.extractManifestActionMeta")(
  function* (
    extensionDir: string,
    manifest: typeof ManifestSchema.Type,
    permissions: ReadonlyArray<string>,
    optionalPermissions: ReadonlyArray<string>,
  ) {
    const platform = yield* HostProcess.Platform;
    const manifestIconDataUrl = yield* readBoundedExtensionIcon(extensionDir, manifest.icons);
    let action: BrowserExtensionActionMeta | undefined;
    if (manifest.action !== undefined) {
      const defaultTitle =
        manifest.action.default_title === undefined
          ? undefined
          : yield* resolveLocalizedString(
              extensionDir,
              manifest.default_locale,
              manifest.action.default_title,
            );
      const defaultPopupPath =
        manifest.action.default_popup !== undefined &&
        manifest.action.default_popup.trim().length > 0
          ? yield* validateExtensionPageFile(
              extensionDir,
              manifest.action.default_popup,
              "action.default_popup",
            )
          : undefined;
      const actionIconDataUrl =
        (yield* readBoundedExtensionIcon(extensionDir, manifest.action.default_icon)) ??
        manifestIconDataUrl;
      action = {
        hasAction: true,
        ...(defaultTitle === undefined || defaultTitle.length === 0 ? {} : { defaultTitle }),
        ...(defaultPopupPath === undefined ? {} : { defaultPopupPath }),
        ...(actionIconDataUrl === undefined ? {} : { defaultIconDataUrl: actionIconDataUrl }),
      };
    }
    const iconDataUrl = action?.defaultIconDataUrl ?? manifestIconDataUrl;

    const rawOptionsPage = manifest.options_ui?.page ?? manifest.options_page;
    const optionsPagePath =
      rawOptionsPage !== undefined && rawOptionsPage.trim().length > 0
        ? yield* validateExtensionPageFile(extensionDir, rawOptionsPage, "options_page")
        : undefined;

    const commands: Array<BrowserExtensionCommand> = [];
    if (manifest.commands !== undefined) {
      for (const [cmdName, spec] of Object.entries(manifest.commands).slice(
        0,
        BROWSER_EXTENSION_MAX_COMMANDS,
      )) {
        const trimmedName = cmdName.trim();
        if (trimmedName.length === 0) continue;
        const description =
          spec.description === undefined
            ? undefined
            : yield* resolveLocalizedString(
                extensionDir,
                manifest.default_locale,
                spec.description,
              );
        const rawKey =
          typeof spec.suggested_key === "string"
            ? spec.suggested_key
            : platform === "darwin"
              ? (spec.suggested_key?.["mac"] ?? spec.suggested_key?.["default"])
              : platform === "win32"
                ? (spec.suggested_key?.["windows"] ?? spec.suggested_key?.["default"])
                : (spec.suggested_key?.["linux"] ?? spec.suggested_key?.["default"]);
        const suggestedKey = rawKey?.trim();
        commands.push({
          name: trimmedName,
          ...(description === undefined || description.length === 0 ? {} : { description }),
          ...(suggestedKey === undefined || suggestedKey.length === 0 ? {} : { suggestedKey }),
        });
      }
    }

    const requestsNativeMessaging =
      permissions.includes("nativeMessaging") || optionalPermissions.includes("nativeMessaging");

    return {
      ...(iconDataUrl === undefined ? {} : { iconDataUrl }),
      ...(action === undefined ? {} : { action }),
      ...(optionsPagePath === undefined ? {} : { optionsPagePath }),
      ...(commands.length === 0 ? {} : { commands }),
      ...(requestsNativeMessaging ? { requestsNativeMessaging: true } : {}),
    };
  },
);

const validateUnpackedManifest = Effect.fn("browserExtensions.validateUnpackedManifest")(function* (
  extensionDir: string,
  existingSeedKeyBase64: string | undefined,
  verifiedCrx?: {
    readonly extensionId: string;
    readonly signerPublicKeyDer: Uint8Array;
  },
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
  let manifestKeyBase64: string;
  const declaredKey = manifest.key?.trim();
  if (declaredKey !== undefined && declaredKey.length > 0) {
    const keyDer = decodeStrictManifestKeyDer(declaredKey);
    if (keyDer === null) {
      return yield* new BrowserExtensionError({
        reason: "manifest-unsupported",
        detail: "Extension manifest.json has an invalid base64 key.",
      });
    }
    const keyDerivedId = extensionIdFromPublicKeyDer(keyDer);
    if (verifiedCrx !== undefined && keyDerivedId !== verifiedCrx.extensionId) {
      return yield* new BrowserExtensionError({
        reason: "invalid-crx",
        detail: "CRX3 manifest.key does not match the signed CRX3 extension ID.",
      });
    }
    extensionId = keyDerivedId;
    manifestKeyBase64 = declaredKey;
  } else {
    if (verifiedCrx !== undefined) {
      manifestKeyBase64 = Buffer.from(verifiedCrx.signerPublicKeyDer).toString("base64");
      extensionId = verifiedCrx.extensionId;
    } else {
      manifestKeyBase64 = existingSeedKeyBase64 ?? generateSyntheticManifestKeyBase64();
      extensionId = extensionIdFromPublicKeyDer(Buffer.from(manifestKeyBase64, "base64"));
    }
    yield* injectManifestKey(manifestPath, rawJson, manifestKeyBase64);
  }

  const contentScriptMatches = (manifest.content_scripts ?? []).flatMap(
    (script) => script.matches ?? [],
  );
  const permissions = [...new Set(manifest.permissions ?? [])];
  const optionalPermissions = [...new Set(manifest.optional_permissions ?? [])];
  const hostPermissions = [
    ...new Set([...(manifest.host_permissions ?? []), ...contentScriptMatches]),
  ];
  const actionMeta = yield* extractManifestActionMeta(
    extensionDir,
    manifest,
    permissions,
    optionalPermissions,
  );

  return {
    extensionId,
    manifestKeyBase64,
    name,
    version,
    ...(description === undefined || description.length === 0 ? {} : { description }),
    permissions,
    optionalPermissions,
    hostPermissions,
    ...actionMeta,
  };
});

function decodeBase64Archive(bytesBase64: string): Effect.Effect<Buffer, BrowserExtensionError> {
  return Effect.try({
    try: () => {
      const cleaned = bytesBase64.replace(/\s+/g, "");
      if (cleaned.length === 0) {
        throw new BrowserExtensionError({
          reason: "invalid-source",
          detail: "Extension archive payload is empty.",
        });
      }
      if (cleaned.length % 4 !== 0 || !STRICT_BASE64_PATTERN.test(cleaned)) {
        throw new BrowserExtensionError({
          reason: "invalid-source",
          detail: "Extension archive payload is not valid base64.",
        });
      }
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

  yield* fs.remove(stagingRoot, { recursive: true, force: true }).pipe(Effect.ignore);

  const stagedByToken = new Map<string, StagedEntry>();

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

  const resolvedStoreDir = path.resolve(options.storeDir);

  const hydrateLegacyRecordMetadata = Effect.fn("BrowserExtensionStore.hydrateLegacyRecord")(
    function* (record: StoredExtensionRecord): Effect.fn.Return<StoredExtensionRecord> {
      const extensionDir = path.resolve(resolvedStoreDir, record.relativeDir);
      if (!extensionDir.startsWith(`${resolvedStoreDir}${path.sep}`)) return record;
      const hydrated = yield* Effect.gen(function* () {
        const rawManifest = yield* fs.readFileString(path.join(extensionDir, "manifest.json"));
        const manifest = yield* decodeManifestJson(rawManifest);
        if (manifest.manifest_version !== 3) return record;
        const meta = yield* extractManifestActionMeta(
          extensionDir,
          manifest,
          record.permissions,
          record.optionalPermissions,
        );
        return {
          ...record,
          ...(record.iconDataUrl === undefined && meta.iconDataUrl !== undefined
            ? { iconDataUrl: meta.iconDataUrl }
            : {}),
          ...(record.action === undefined && meta.action !== undefined
            ? { action: meta.action }
            : {}),
          ...(record.optionsPagePath === undefined && meta.optionsPagePath !== undefined
            ? { optionsPagePath: meta.optionsPagePath }
            : {}),
          ...(record.commands === undefined && meta.commands !== undefined
            ? { commands: meta.commands }
            : {}),
          ...(record.requestsNativeMessaging === undefined &&
          meta.requestsNativeMessaging !== undefined
            ? { requestsNativeMessaging: meta.requestsNativeMessaging }
            : {}),
        } satisfies StoredExtensionRecord;
      }).pipe(
        Effect.provideContext(fileServices),
        Effect.orElseSucceed(() => record),
      );
      return hydrated;
    },
  );

  const loadRegistry = Effect.fn("BrowserExtensionStore.loadRegistry")(function* () {
    const raw = yield* fs.readFileString(registryPath).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.succeed<string | null>(null),
      ),
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Could not read browser extension registry.",
            cause,
          }),
      ),
    );
    if (raw === null) return EMPTY_REGISTRY;
    const decoded = yield* decodeRegistryJson(raw).pipe(
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Browser extension registry is corrupted and cannot be modified safely.",
            cause,
          }),
      ),
    );
    if (decoded.schemaVersion === 1) {
      const bindings: Record<string, Record<string, StoredExtensionRecord>> = {};
      for (const [bindingKey, profileMap] of Object.entries(decoded.bindings)) {
        const migratedProfile: Record<string, StoredExtensionRecord> = {};
        for (const [extId, record] of Object.entries(profileMap)) {
          migratedProfile[extId] = yield* hydrateLegacyRecordMetadata(record);
        }
        bindings[bindingKey] = migratedProfile;
      }
      const migrated: ExtensionRegistryFile = {
        schemaVersion: 2 as const,
        bindings,
        profileControls: {},
      };
      yield* saveRegistry(migrated).pipe(Effect.ignore);
      return migrated;
    }
    return decoded;
  });

  const pruneExpiredStaging = Effect.fn("BrowserExtensionStore.pruneExpiredStaging")(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [token, entry] of stagedByToken.entries()) {
      if (now - entry.createdAtMs > STAGING_TTL_MS) {
        stagedByToken.delete(token);
        yield* fs.remove(entry.tokenRoot, { recursive: true, force: true }).pipe(Effect.ignore);
      }
    }
  });

  const cleanupUnreferencedVersions = Effect.fn("BrowserExtensionStore.cleanupVersions")(function* (
    registry: ExtensionRegistryFile,
  ) {
    const referencedDirs = new Set(
      Object.values(registry.bindings).flatMap((profileMap) =>
        Object.values(profileMap).map((record) =>
          path.resolve(options.storeDir, record.relativeDir),
        ),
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
    ...(record.iconDataUrl === undefined ? {} : { iconDataUrl: record.iconDataUrl }),
    ...(record.action === undefined ? {} : { action: record.action }),
    ...(record.optionsPagePath === undefined ? {} : { optionsPagePath: record.optionsPagePath }),
    ...(record.commands === undefined ? {} : { commands: record.commands }),
    ...(record.requestsNativeMessaging === undefined
      ? {}
      : { requestsNativeMessaging: record.requestsNativeMessaging }),
    enabled: record.enabled,
    ...(loadError === undefined ? {} : { loadError }),
  });

  const sortedInstalledList = (
    registry: ExtensionRegistryFile,
    bindingKey: string,
    loadErrors?: ReadonlyMap<string, string>,
  ): ReadonlyArray<InstalledBrowserExtension> => {
    const profileMap = registry.bindings[bindingKey] ?? {};
    const items: InstalledBrowserExtension[] = [];
    for (const record of Object.values(profileMap)) {
      items.push(toInstalled(record, loadErrors?.get(record.extensionId)));
    }
    items.sort((left, right) => left.name.localeCompare(right.name));
    return items;
  };

  const controlFor = (registry: ExtensionRegistryFile, bindingKey: string) => {
    const control = registry.profileControls[bindingKey];
    return {
      suspended: control?.suspended === true,
      nativeMessagingEnabled: control?.nativeMessagingEnabled === true,
    };
  };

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
    stageOptions?: { readonly forUpdate?: boolean },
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
      let verifiedCrx:
        | { readonly extensionId: string; readonly signerPublicKeyDer: Uint8Array }
        | undefined;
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
          verifiedCrx = {
            extensionId: verified.extensionId,
            signerPublicKeyDer: verified.signerPublicKeyDer,
          };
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
            verifiedCrx = {
              extensionId: verified.extensionId,
              signerPublicKeyDer: verified.signerPublicKeyDer,
            };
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
      const registry = yield* lock.withPermit(loadRegistry());
      const existingBySeed = Object.values(registry.bindings[bindingKey] ?? {}).find(
        (record) => record.sourceSeed === fallbackSeed && record.manifestKeyBase64 !== undefined,
      );
      const manifest = yield* validateUnpackedManifest(
        extensionRoot,
        existingBySeed?.manifestKeyBase64,
        verifiedCrx,
      );
      const artifactSha256 = yield* hashDirectoryTree(extensionRoot);
      const existing = registry.bindings[bindingKey]?.[manifest.extensionId] ?? null;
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
        ...(manifest.iconDataUrl === undefined ? {} : { iconDataUrl: manifest.iconDataUrl }),
        ...(manifest.action === undefined ? {} : { action: manifest.action }),
        ...(manifest.optionsPagePath === undefined
          ? {}
          : { optionsPagePath: manifest.optionsPagePath }),
        ...(manifest.commands === undefined ? {} : { commands: manifest.commands }),
        ...(manifest.requestsNativeMessaging === undefined
          ? {}
          : { requestsNativeMessaging: manifest.requestsNativeMessaging }),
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
        tokenRoot,
        directory: extensionRoot,
        staged,
        sourceSeed: fallbackSeed,
        manifestKeyBase64: manifest.manifestKeyBase64,
        createdAtMs: now,
        forUpdate: stageOptions?.forUpdate === true,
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
        return yield* Effect.gen(function* () {
          const registry = yield* loadRegistry();
          const { staged } = entry;
          const existingRecord = registry.bindings[bindingKey]?.[staged.extensionId];
          if (entry.forUpdate && existingRecord === undefined) {
            return yield* new BrowserExtensionError({
              reason: "not-found",
              detail: `Extension ${staged.extensionId} was removed before the update completed.`,
            });
          }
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

          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const enabled =
            entry.forUpdate && existingRecord !== undefined ? existingRecord.enabled : true;
          const record: StoredExtensionRecord = {
            extensionId: staged.extensionId,
            name: staged.name,
            version: staged.version,
            ...(staged.description === undefined ? {} : { description: staged.description }),
            manifestVersion: 3,
            sourceKind: staged.sourceKind,
            ...(staged.storeId === undefined ? {} : { storeId: staged.storeId }),
            artifactSha256: staged.artifactSha256,
            installedAt: existingRecord?.installedAt ?? nowIso,
            permissions: staged.permissions,
            optionalPermissions: staged.optionalPermissions,
            hostPermissions: staged.hostPermissions,
            ...(staged.iconDataUrl === undefined ? {} : { iconDataUrl: staged.iconDataUrl }),
            ...(staged.action === undefined ? {} : { action: staged.action }),
            ...(staged.optionsPagePath === undefined
              ? {}
              : { optionsPagePath: staged.optionsPagePath }),
            ...(staged.commands === undefined ? {} : { commands: staged.commands }),
            ...(staged.requestsNativeMessaging === undefined
              ? {}
              : { requestsNativeMessaging: staged.requestsNativeMessaging }),
            relativeDir,
            enabled,
            sourceSeed: entry.sourceSeed,
            manifestKeyBase64: entry.manifestKeyBase64,
          };
          const nextRegistry: ExtensionRegistryFile = {
            schemaVersion: 2,
            bindings: {
              ...registry.bindings,
              [bindingKey]: {
                ...registry.bindings[bindingKey],
                [record.extensionId]: record,
              },
            },
            profileControls: registry.profileControls,
          };
          yield* saveRegistry(nextRegistry);
          yield* cleanupUnreferencedVersions(nextRegistry);
          return toInstalled(record);
        }).pipe(
          Effect.ensuring(
            fs.remove(entry.tokenRoot, { recursive: true, force: true }).pipe(Effect.ignore),
          ),
        );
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
        return sortedInstalledList(registry, bindingKey, loadErrors);
      }),
    );
  });

  const listWithState = Effect.fn("BrowserExtensionStore.listWithState")(function* (
    bindingKey: string,
    loadErrors?: ReadonlyMap<string, string>,
  ): Effect.fn.Return<BrowserExtensionListResult, BrowserExtensionError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const control = controlFor(registry, bindingKey);
        return {
          extensions: sortedInstalledList(registry, bindingKey, loadErrors),
          suspended: control.suspended,
          nativeMessagingEnabled: control.nativeMessagingEnabled,
        };
      }),
    );
  });

  const getProfileState = Effect.fn("BrowserExtensionStore.getProfileState")(function* (
    bindingKey: string,
    profileId: string,
    loadErrors?: ReadonlyMap<string, string>,
  ): Effect.fn.Return<BrowserExtensionProfileState, BrowserExtensionError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const control = controlFor(registry, bindingKey);
        return {
          profileId,
          suspended: control.suspended,
          nativeMessagingEnabled: control.nativeMessagingEnabled,
          extensions: sortedInstalledList(registry, bindingKey, loadErrors),
        };
      }),
    );
  });

  const setProfileSuspended = Effect.fn("BrowserExtensionStore.setProfileSuspended")(function* (
    bindingKey: string,
    profileId: string,
    suspended: boolean,
    loadErrors?: ReadonlyMap<string, string>,
  ): Effect.fn.Return<BrowserExtensionProfileState, BrowserExtensionError> {
    yield* assertPersistentProfile(profileId);
    if (!suspended) {
      yield* options.checkPolicy();
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry();
        const existingControl = controlFor(registry, bindingKey);
        const nextControl: StoredProfileControl = {
          suspended,
          ...(existingControl.nativeMessagingEnabled ? { nativeMessagingEnabled: true } : {}),
        };
        const nextProfileControls = { ...registry.profileControls };
        if (!nextControl.suspended && nextControl.nativeMessagingEnabled !== true) {
          delete nextProfileControls[bindingKey];
        } else {
          nextProfileControls[bindingKey] = nextControl;
        }
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 2,
          bindings: registry.bindings,
          profileControls: nextProfileControls,
        };
        yield* saveRegistry(nextRegistry);
        return {
          profileId,
          suspended: nextControl.suspended,
          nativeMessagingEnabled: existingControl.nativeMessagingEnabled,
          extensions: sortedInstalledList(nextRegistry, bindingKey, loadErrors),
        };
      }),
    );
  });

  const setProfileNativeMessaging = Effect.fn("BrowserExtensionStore.setProfileNativeMessaging")(
    function* (
      bindingKey: string,
      profileId: string,
      enabled: boolean,
      loadErrors?: ReadonlyMap<string, string>,
    ): Effect.fn.Return<BrowserExtensionProfileState, BrowserExtensionError> {
      yield* assertPersistentProfile(profileId);
      if (enabled) {
        yield* options.checkPolicy();
        if (options.checkNativeMessagingPolicy !== undefined) {
          yield* options.checkNativeMessagingPolicy();
        }
      }
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const registry = yield* loadRegistry();
          const existingControl = controlFor(registry, bindingKey);
          const nextControl: StoredProfileControl = {
            suspended: existingControl.suspended,
            ...(enabled ? { nativeMessagingEnabled: true } : {}),
          };
          const nextProfileControls = { ...registry.profileControls };
          if (!nextControl.suspended && nextControl.nativeMessagingEnabled !== true) {
            delete nextProfileControls[bindingKey];
          } else {
            nextProfileControls[bindingKey] = nextControl;
          }
          const nextRegistry: ExtensionRegistryFile = {
            schemaVersion: 2,
            bindings: registry.bindings,
            profileControls: nextProfileControls,
          };
          yield* saveRegistry(nextRegistry);
          return {
            profileId,
            suspended: nextControl.suspended,
            nativeMessagingEnabled: enabled,
            extensions: sortedInstalledList(nextRegistry, bindingKey, loadErrors),
          };
        }),
      );
    },
  );

  const isProfileSuspended = Effect.fn("BrowserExtensionStore.isProfileSuspended")(function* (
    bindingKey: string,
  ): Effect.fn.Return<boolean> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const registry = yield* loadRegistry().pipe(Effect.orElseSucceed(() => EMPTY_REGISTRY));
        return controlFor(registry, bindingKey).suspended;
      }),
    );
  });

  const isNativeMessagingEnabled = Effect.fn("BrowserExtensionStore.isNativeMessagingEnabled")(
    function* (bindingKey: string, profileId: string): Effect.fn.Return<boolean> {
      if (!isExtensionEligibleProfileId(profileId)) return false;
      const policyAllowed = yield* options.checkPolicy().pipe(
        Effect.andThen(
          options.checkNativeMessagingPolicy === undefined
            ? Effect.void
            : options.checkNativeMessagingPolicy(),
        ),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!policyAllowed) return false;
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const registry = yield* loadRegistry().pipe(Effect.orElseSucceed(() => EMPTY_REGISTRY));
          const control = controlFor(registry, bindingKey);
          return !control.suspended && control.nativeMessagingEnabled;
        }),
      );
    },
  );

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
        const profileMap = registry.bindings[bindingKey];
        const record = profileMap?.[extensionId];
        if (profileMap === undefined || record === undefined) {
          return yield* new BrowserExtensionError({
            reason: "not-found",
            detail: `Extension ${extensionId} is not installed in this profile.`,
          });
        }
        const updatedRecord: StoredExtensionRecord = { ...record, enabled };
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 2,
          bindings: {
            ...registry.bindings,
            [bindingKey]: {
              ...profileMap,
              [extensionId]: updatedRecord,
            },
          },
          profileControls: registry.profileControls,
        };
        yield* saveRegistry(nextRegistry);
        return toInstalled(updatedRecord);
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
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 2,
          bindings: nextBindings,
          profileControls: registry.profileControls,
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
        const nextProfileControls = { ...registry.profileControls };
        let changed = false;
        for (const key of bindingKeys) {
          if (key in nextBindings) {
            delete nextBindings[key];
            changed = true;
          }
          if (key in nextProfileControls) {
            delete nextProfileControls[key];
            changed = true;
          }
        }
        if (!changed) return;
        const nextRegistry: ExtensionRegistryFile = {
          schemaVersion: 2,
          bindings: nextBindings,
          profileControls: nextProfileControls,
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
        const record = registry.bindings[bindingKey]?.[extensionId];
        if (record === undefined) {
          return yield* new BrowserExtensionError({
            reason: "not-found",
            detail: `Extension ${extensionId} is not installed in this profile.`,
          });
        }
        return record;
      }),
    );
    if (existing.sourceKind !== "chrome-web-store" || existing.storeId === undefined) {
      return yield* new BrowserExtensionError({
        reason: "invalid-source",
        detail:
          "Manual updates are only available for Chrome Web Store extensions. Re-import local extensions to update them.",
      });
    }
    const staged = yield* stageUnpackedSource(
      bindingKey,
      profileId,
      {
        kind: "chrome-web-store",
        storeInput: existing.storeId,
      },
      { forUpdate: true },
    );
    if (staged.artifactSha256 === existing.artifactSha256 && staged.version === existing.version) {
      const entry = stagedByToken.get(staged.stagingToken);
      stagedByToken.delete(staged.stagingToken);
      if (entry !== undefined) {
        yield* fs.remove(entry.tokenRoot, { recursive: true, force: true }).pipe(Effect.ignore);
      }
      return {
        status: "up-to-date",
        extension: toInstalled(existing),
      };
    }
    if (staged.expandedPermissions.length > 0 || staged.expandedHostPermissions.length > 0) {
      return {
        status: "confirmation-required",
        staged,
      };
    }
    const committed = yield* commitStaged(bindingKey, profileId, staged.stagingToken);
    return { status: "updated", extension: committed };
  });

  const resolveEffectiveExtensions = Effect.fn("BrowserExtensionStore.resolveEffectiveExtensions")(
    function* (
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
          const registry = yield* loadRegistry().pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to read browser extension registry for launch.", {
                registryPath,
                cause,
              }).pipe(Effect.as(EMPTY_REGISTRY)),
            ),
          );
          if (controlFor(registry, bindingKey).suspended) return [];
          const profileMap = registry.bindings[bindingKey] ?? {};
          const directories: EnabledExtensionDirectory[] = [];
          for (const record of Object.values(profileMap)) {
            if (!record.enabled) continue;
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
    },
  );

  return {
    list,
    listWithState,
    getProfileState,
    setProfileSuspended,
    setProfileNativeMessaging,
    isProfileSuspended,
    isNativeMessagingEnabled,
    stage: (bindingKey: string, profileId: string, source: BrowserExtensionSourceInput) =>
      stageUnpackedSource(bindingKey, profileId, source),
    install: commitStaged,
    setEnabled,
    uninstall,
    clearBindings,
    update,
    enabledExtensionDirs: resolveEffectiveExtensions,
  };
});

export type BrowserExtensionStore = Effect.Success<ReturnType<typeof makeBrowserExtensionStore>>;
