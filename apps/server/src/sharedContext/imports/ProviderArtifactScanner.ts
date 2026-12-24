// oxlint-disable effecttsgo/node-builtin-import -- O_NONBLOCK prevents a replaced FIFO from blocking source reads.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import { PositiveInt, type EnvironmentId } from "@cocode/contracts/baseSchemas";
import { ArtifactKey, ContentDigest } from "@cocode/contracts/sharedContext";
import type {
  AccountId,
  BindingId,
  ImportGeneration,
  ImportPreviewId,
  ProviderRootGrant,
  SharedProjectId,
} from "@cocode/contracts/sharedContext";
import {
  classifyPath,
  parseArtifact,
  MAX_IMPORT_ARTIFACT_BYTES,
} from "@cocode/shared/sharedContext/importArtifacts";
import type {
  ArtifactFormat,
  DiscoveredArtifact,
  ParsedImportCandidate,
} from "@cocode/shared/sharedContext/importArtifacts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";

import type { StoredPreview } from "../SharedContextStore.ts";

export interface ScanBinding {
  readonly accountId: AccountId;
  readonly bindingId: BindingId;
  readonly environmentId: EnvironmentId;
}

export const DEFAULT_SCAN_LIMITS = Object.freeze({
  maxArtifactBytes: 8_388_608,
  maxTotalBytes: 16_777_216,
  maxContentFiles: 256,
  maxDepth: 8,
  maxVisitedEntries: 10_000,
});

const ScanLimits = Schema.Struct({
  maxArtifactBytes: PositiveInt,
  maxTotalBytes: PositiveInt,
  maxContentFiles: PositiveInt,
  maxDepth: PositiveInt,
  maxVisitedEntries: PositiveInt,
});
type ScanLimits = typeof ScanLimits.Type;
const decodeLimits = Schema.decodeUnknownOption(ScanLimits);
const decodeArtifactKey = Schema.decodeSync(ArtifactKey);
const decodeDigest = Schema.decodeSync(ContentDigest);

export interface ArtifactIdentity {
  readonly device: string;
  readonly inode: string;
  readonly byteLength: number;
  readonly modifiedAtNs: string;
  readonly changedAtNs: string;
}

export interface ArtifactCandidate {
  readonly artifactKey: ArtifactKey;
  readonly relativePath: string;
  readonly format: ArtifactFormat;
  readonly parserVersion: string;
  readonly identity: ArtifactIdentity;
}

export type ScanItemOutcome =
  | { readonly kind: "artifact"; readonly artifact: DiscoveredArtifact }
  | {
      readonly kind: "excluded";
      readonly relativePath: string;
      readonly reason:
        | "auth-store"
        | "runtime-config"
        | "executable-hook"
        | "provider-internal"
        | "outside-root"
        | "symlink"
        | "not-regular-file"
        | "hardlink";
    }
  | {
      readonly kind: "unreadable";
      readonly relativePath: string;
      readonly reason:
        | "permission"
        | "busy"
        | "changed-during-read"
        | "too-large"
        | "not-found"
        | "io-error";
    }
  | {
      readonly kind: "unsupported";
      readonly relativePath: string;
      readonly reason:
        | Extract<ParsedImportCandidate, { kind: "unsupported" }>["reason"]
        | "unknown-format"
        | "artifact-kind-required";
    }
  | {
      readonly kind: "limit";
      readonly relativePath: string;
      readonly bound: keyof typeof DEFAULT_SCAN_LIMITS;
    };

const discoveryBrand: unique symbol = Symbol("ProviderArtifactDiscovery");

export interface ArtifactDiscovery {
  readonly [discoveryBrand]: true;
  readonly binding: ScanBinding;
  readonly root: ProviderRootGrant;
  readonly canonicalRoot: string;
  readonly rootIdentity: ArtifactIdentity;
  readonly candidates: ReadonlyArray<ArtifactCandidate>;
  readonly outcomes: ReadonlyArray<ScanItemOutcome>;
  readonly visitedEntries: number;
  readonly continuation: string | null;
  readonly limitations: ReadonlyArray<"hostile-directory-race-confinement">;
}

export interface ArtifactPreview {
  readonly stored: StoredPreview;
  readonly canonicalRoot: string;
  readonly outcomes: ReadonlyArray<ScanItemOutcome>;
  readonly coverage: "complete" | "partial";
  readonly continuation: string | null;
  readonly limitations: ReadonlyArray<"hostile-directory-race-confinement">;
  readonly volume: {
    readonly visitedEntries: number;
    readonly contentFilesRead: number;
    readonly contentBytesRead: number;
    readonly reviewedBytes: number;
  };
}

export class ProviderArtifactScannerError extends Schema.TaggedError<ProviderArtifactScannerError>()(
  "ProviderArtifactScannerError",
  {
    reason: Schema.Literals([
      "root-revoked",
      "binding-mismatch",
      "root-unavailable",
      "root-changed",
      "invalid-continuation",
      "capability-unavailable",
      "scan-capacity",
      "invalid-limits",
      "randomness-unavailable",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Provider artifact discovery is unavailable: ${this.reason}.`;
  }
}

const isScannerError = Schema.is(ProviderArtifactScannerError);

export class ProviderArtifactScanner extends Context.Service<
  ProviderArtifactScanner,
  {
    readonly discover: (input: {
      readonly binding: ScanBinding;
      readonly root: ProviderRootGrant;
      readonly continuation?: string;
    }) => Effect.Effect<ArtifactDiscovery, ProviderArtifactScannerError>;
    readonly buildPreview: (input: {
      readonly binding: ScanBinding;
      readonly root: ProviderRootGrant;
      readonly discovery: ArtifactDiscovery;
      readonly previewId: ImportPreviewId;
      readonly sharedProjectId: SharedProjectId;
      readonly generation: ImportGeneration;
    }) => Effect.Effect<ArtifactPreview, ProviderArtifactScannerError>;
  }
>()("cocode/sharedContext/imports/ProviderArtifactScanner") {}

interface DirectoryFrame {
  readonly directory: NodeFS.Dir;
  readonly relativePath: string;
  readonly depth: number;
}

interface WalkState {
  readonly contextKey: string;
  readonly canonicalRoot: string;
  readonly rootIdentity: ArtifactIdentity;
  readonly frames: DirectoryFrame[];
  pending: { readonly relativePath: string; readonly depth: number } | null;
}

const identityOf = (info: NodeFS.BigIntStats): ArtifactIdentity =>
  Object.freeze({
    device: info.dev.toString(),
    inode: info.ino.toString(),
    byteLength: Number(info.size),
    modifiedAtNs: info.mtimeNs.toString(),
    changedAtNs: info.ctimeNs.toString(),
  });

const sameIdentity = (left: ArtifactIdentity, right: ArtifactIdentity): boolean =>
  left.device === right.device &&
  left.inode === right.inode &&
  left.byteLength === right.byteLength &&
  left.modifiedAtNs === right.modifiedAtNs &&
  left.changedAtNs === right.changedAtNs;

const sameNode = (left: ArtifactIdentity, right: ArtifactIdentity): boolean =>
  left.device === right.device && left.inode === right.inode;

const contextKey = (binding: ScanBinding, root: ProviderRootGrant): string =>
  JSON.stringify([
    binding.accountId,
    binding.bindingId,
    binding.environmentId,
    root.rootId,
    root.environmentId,
    root.kind,
    root.canonicalPath,
    root.state,
    root.layout,
    root.markdownKind,
  ]);

const allowsDirectory = (root: ProviderRootGrant, relativePath: string): boolean => {
  const layout = root.layout ?? (root.kind === "configured" ? "markdown" : "home");
  switch (layout) {
    case "markdown":
      return true;
    case "memory":
    case "plans":
      return false;
    case "home":
      break;
    default: {
      const unhandled: never = layout;
      return unhandled;
    }
  }
  switch (root.kind) {
    case "claude":
      return /^(?:plans|projects(?:\/[^/]+(?:\/memory)?)?)$/.test(relativePath);
    case "codex":
      return /^(?:memories(?:_v2)?(?:\/rollout_summaries)?|(?:sessions|archived_sessions)(?:\/\d{4}(?:\/\d{2}){0,2})?)$/.test(
        relativePath,
      );
    case "configured":
      return false;
    default: {
      const unhandled: never = root.kind;
      return unhandled;
    }
  }
};

const NodeError = Schema.Struct({ code: Schema.String });
const decodeNodeError = Schema.decodeUnknownOption(NodeError);
const unreadableReason = (
  cause: unknown,
): Extract<ScanItemOutcome, { kind: "unreadable" }>["reason"] => {
  const decoded = decodeNodeError(cause);
  if (decoded._tag === "None") return "io-error";
  switch (decoded.value.code) {
    case "EACCES":
    case "EPERM":
      return "permission";
    case "ENOENT":
    case "ENOTDIR":
      return "not-found";
    case "EBUSY":
    case "ETXTBSY":
      return "busy";
    case "ELOOP":
      return "changed-during-read";
    default:
      return "io-error";
  }
};

const freezeParsed = (parsed: ParsedImportCandidate): ParsedImportCandidate => {
  switch (parsed.kind) {
    case "memory":
      return Object.freeze({
        ...parsed,
        entries: Object.freeze(
          parsed.entries.map((entry) =>
            Object.freeze({ ...entry, range: Object.freeze({ ...entry.range }) }),
          ),
        ),
      });
    case "plan":
      return Object.freeze({
        ...parsed,
        sections: Object.freeze(
          parsed.sections.map((section) =>
            Object.freeze({ ...section, range: Object.freeze({ ...section.range }) }),
          ),
        ),
      });
    case "transcript":
      return Object.freeze({
        ...parsed,
        turns: Object.freeze(
          parsed.turns.map((turn) =>
            Object.freeze({ ...turn, range: Object.freeze({ ...turn.range }) }),
          ),
        ),
      });
    case "project-reference":
    case "unsupported":
      return Object.freeze({ ...parsed });
    default: {
      const unhandled: never = parsed;
      return unhandled;
    }
  }
};

const immutableBodies = (bodies: ReadonlyMap<ArtifactKey, Uint8Array>): StoredPreview["bytes"] => {
  const copy = () =>
    new Map(
      Array.from(
        bodies,
        ([key, bytes]) => [key, bytes.slice()] satisfies [ArtifactKey, Uint8Array],
      ),
    );
  const view: StoredPreview["bytes"] = {
    get size() {
      return bodies.size;
    },
    get: (key) => bodies.get(key)?.slice(),
    has: (key) => bodies.has(key),
    entries: () => copy().entries(),
    keys: () => bodies.keys(),
    values: () => copy().values(),
    forEach: (callback, thisArg) =>
      bodies.forEach((bytes, key) => callback.call(thisArg, bytes.slice(), key, view)),
    [Symbol.iterator]: () => copy()[Symbol.iterator](),
  };
  return Object.freeze(view);
};

const make = Effect.fn("ProviderArtifactScanner.make")(function* (limits: ScanLimits) {
  const path = yield* Path.Path;
  const digests = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const walks = new Map<string, WalkState>();
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      for (const state of walks.values()) {
        for (const frame of state.frames) await frame.directory.close();
      }
      walks.clear();
    }),
  );

  const insideRoot = (root: string, candidate: string): boolean => {
    const relative = path.relative(root, candidate);
    return (
      relative === "" ||
      (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
    );
  };

  const authorize = (binding: ScanBinding, root: ProviderRootGrant) => {
    if (root.state !== "active")
      return new ProviderArtifactScannerError({ reason: "root-revoked" });
    if (root.environmentId !== binding.environmentId)
      return new ProviderArtifactScannerError({ reason: "binding-mismatch" });
    if (!path.isAbsolute(root.canonicalPath))
      return new ProviderArtifactScannerError({ reason: "root-unavailable" });
    if (!(NodeFS.constants.O_NOFOLLOW > 0) || !(NodeFS.constants.O_NONBLOCK > 0)) {
      return new ProviderArtifactScannerError({ reason: "capability-unavailable" });
    }
    return null;
  };

  const validateRoot = async (root: ProviderRootGrant) => {
    const canonicalRoot = await NodeFSP.realpath(root.canonicalPath);
    const info = await NodeFSP.lstat(canonicalRoot, { bigint: true });
    if (!info.isDirectory() || info.ino === 0n)
      throw new ProviderArtifactScannerError({ reason: "root-unavailable" });
    return { canonicalRoot, identity: identityOf(info) };
  };

  const safePath = async (canonicalRoot: string, relativePath: string) => {
    const absolutePath = path.join(canonicalRoot, relativePath);
    if (!insideRoot(canonicalRoot, absolutePath)) return null;
    let current = canonicalRoot;
    for (const segment of relativePath.split("/").slice(0, -1)) {
      current = path.join(current, segment);
      const info = await NodeFSP.lstat(current, { bigint: true });
      if (
        info.isSymbolicLink() ||
        !info.isDirectory() ||
        (await NodeFSP.realpath(current)) !== current
      )
        return null;
    }
    const resolved = await NodeFSP.realpath(absolutePath);
    return resolved === absolutePath && insideRoot(canonicalRoot, resolved) ? absolutePath : null;
  };

  const discover: ProviderArtifactScanner["Service"]["discover"] = Effect.fn(
    "ProviderArtifactScanner.discover",
  )(function* (input) {
    const denied = authorize(input.binding, input.root);
    if (denied !== null) return yield* denied;
    if (
      decodeLimits(limits)._tag === "None" ||
      limits.maxArtifactBytes > MAX_IMPORT_ARTIFACT_BYTES
    ) {
      return yield* new ProviderArtifactScannerError({ reason: "invalid-limits" });
    }
    const cursor =
      input.continuation ??
      (yield* random
        .uuidV4()
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderArtifactScannerError({ reason: "randomness-unavailable", cause }),
          ),
        ));
    const classificationRoot = {
      kind: input.root.kind,
      ...(input.root.layout === undefined ? {} : { layout: input.root.layout }),
    };
    const page = yield* Effect.tryPromise({
      try: async () => {
        const root = await validateRoot(input.root);
        let state = walks.get(cursor);
        if (input.continuation !== undefined) {
          if (state === undefined || state.contextKey !== contextKey(input.binding, input.root))
            throw new ProviderArtifactScannerError({ reason: "invalid-continuation" });
          if (
            state.canonicalRoot !== root.canonicalRoot ||
            !sameNode(state.rootIdentity, root.identity)
          )
            throw new ProviderArtifactScannerError({ reason: "root-changed" });
        } else {
          if (walks.size === 16)
            throw new ProviderArtifactScannerError({ reason: "scan-capacity" });
          state = {
            contextKey: contextKey(input.binding, input.root),
            canonicalRoot: root.canonicalRoot,
            rootIdentity: root.identity,
            frames: [
              {
                directory: await NodeFSP.opendir(root.canonicalRoot, { bufferSize: 1 }),
                relativePath: "",
                depth: 0,
              },
            ],
            pending: null,
          };
          walks.set(cursor, state);
        }
        if (state === undefined)
          throw new ProviderArtifactScannerError({ reason: "invalid-continuation" });
        const candidates: Omit<ArtifactCandidate, "artifactKey">[] = [];
        const outcomes: ScanItemOutcome[] = [];
        let visitedEntries = 0;
        let reservedBytes = 0;
        while (state.frames.length > 0 || state.pending !== null) {
          if (visitedEntries === limits.maxVisitedEntries) {
            outcomes.push({
              kind: "limit",
              relativePath: state.frames.at(-1)?.relativePath ?? "",
              bound: "maxVisitedEntries",
            });
            break;
          }
          let next = state.pending;
          state.pending = null;
          if (next === null) {
            const frame = state.frames.at(-1);
            if (frame === undefined) break;
            const entry = await frame.directory.read();
            if (entry === null) {
              state.frames.pop();
              await frame.directory.close();
              continue;
            }
            next = {
              relativePath:
                frame.relativePath === "" ? entry.name : `${frame.relativePath}/${entry.name}`,
              depth: frame.depth + 1,
            };
          }
          visitedEntries += 1;
          const classification = classifyPath(classificationRoot, next.relativePath);
          if (classification.kind === "excluded") {
            outcomes.push({
              kind: "excluded",
              relativePath: next.relativePath,
              reason: classification.reason,
            });
            continue;
          }
          if (/\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm))?$/i.test(next.relativePath)) {
            outcomes.push({
              kind: "excluded",
              relativePath: next.relativePath,
              reason: "provider-internal",
            });
            continue;
          }
          const filePath = path.join(root.canonicalRoot, next.relativePath);
          try {
            const info = await NodeFSP.lstat(filePath, { bigint: true });
            if (info.isSymbolicLink()) {
              outcomes.push({
                kind: "excluded",
                relativePath: next.relativePath,
                reason: "symlink",
              });
              continue;
            }
            if (info.isDirectory()) {
              if (!allowsDirectory(input.root, next.relativePath)) {
                outcomes.push({
                  kind: "excluded",
                  relativePath: next.relativePath,
                  reason: "provider-internal",
                });
                continue;
              }
              if (next.depth >= limits.maxDepth) {
                outcomes.push({
                  kind: "limit",
                  relativePath: next.relativePath,
                  bound: "maxDepth",
                });
                continue;
              }
              if (
                (await NodeFSP.realpath(filePath)) !== filePath ||
                !insideRoot(root.canonicalRoot, filePath)
              ) {
                outcomes.push({
                  kind: "excluded",
                  relativePath: next.relativePath,
                  reason: "outside-root",
                });
                continue;
              }
              state.frames.push({
                directory: await NodeFSP.opendir(filePath, { bufferSize: 1 }),
                relativePath: next.relativePath,
                depth: next.depth,
              });
              continue;
            }
            if (!info.isFile()) {
              outcomes.push({
                kind: "excluded",
                relativePath: next.relativePath,
                reason: "not-regular-file",
              });
              continue;
            }
            if (classification.kind !== "candidate") {
              if (
                /\.(?:md|markdown|txt|json|jsonl|jsonl\.zst|yaml|yml)$/i.test(next.relativePath)
              ) {
                outcomes.push({
                  kind: "unsupported",
                  relativePath: next.relativePath,
                  reason: "unknown-format",
                });
              }
              continue;
            }
            if (info.nlink !== 1n) {
              outcomes.push({
                kind: "excluded",
                relativePath: next.relativePath,
                reason: "hardlink",
              });
              continue;
            }
            if ((info.mode & 0o444n) === 0n) {
              outcomes.push({
                kind: "unreadable",
                relativePath: next.relativePath,
                reason: "permission",
              });
              continue;
            }
            if (
              info.size > BigInt(limits.maxArtifactBytes) ||
              info.size > BigInt(limits.maxTotalBytes)
            ) {
              outcomes.push({
                kind: "unreadable",
                relativePath: next.relativePath,
                reason: "too-large",
              });
              continue;
            }
            if (classification.format === "codex-rollout-zstd") {
              outcomes.push({
                kind: "unsupported",
                relativePath: next.relativePath,
                reason: "no-bounded-decoder",
              });
              continue;
            }
            if (classification.format === "markdown" && input.root.markdownKind === undefined) {
              outcomes.push({
                kind: "unsupported",
                relativePath: next.relativePath,
                reason: "artifact-kind-required",
              });
              continue;
            }
            const bound =
              candidates.length === limits.maxContentFiles
                ? "maxContentFiles"
                : reservedBytes + Number(info.size) > limits.maxTotalBytes
                  ? "maxTotalBytes"
                  : null;
            if (bound !== null) {
              state.pending = next;
              outcomes.push({ kind: "limit", relativePath: next.relativePath, bound });
              break;
            }
            candidates.push({
              relativePath: next.relativePath,
              format: classification.format,
              parserVersion: classification.parserVersion,
              identity: identityOf(info),
            });
            reservedBytes += Number(info.size);
          } catch (cause) {
            outcomes.push({
              kind: "unreadable",
              relativePath: next.relativePath,
              reason: unreadableReason(cause),
            });
          }
        }
        const continuation = state.frames.length === 0 && state.pending === null ? null : cursor;
        if (continuation === null) walks.delete(cursor);
        return { ...root, candidates, outcomes, visitedEntries, continuation };
      },
      catch: (cause) =>
        isScannerError(cause)
          ? cause
          : new ProviderArtifactScannerError({ reason: "root-unavailable", cause }),
    });
    const candidates = yield* Effect.forEach(page.candidates, (candidate) =>
      digests
        .digest(
          Digest.sha256,
          new TextEncoder().encode(
            JSON.stringify([input.root.rootId, page.canonicalRoot, candidate.relativePath]),
          ),
        )
        .pipe(
          Effect.map((digest) =>
            Object.freeze({
              ...candidate,
              artifactKey: decodeArtifactKey(`artifact:${Hex.encode(digest)}`),
            }),
          ),
          Effect.mapError(
            (cause) =>
              new ProviderArtifactScannerError({ reason: "randomness-unavailable", cause }),
          ),
        ),
    );
    return Object.freeze({
      [discoveryBrand]: true,
      binding: Object.freeze({ ...input.binding }),
      root: Object.freeze({ ...input.root }),
      canonicalRoot: page.canonicalRoot,
      rootIdentity: page.identity,
      candidates: Object.freeze(candidates),
      outcomes: Object.freeze(page.outcomes.map((outcome) => Object.freeze(outcome))),
      visitedEntries: page.visitedEntries,
      continuation: page.continuation,
      limitations: Object.freeze(["hostile-directory-race-confinement"] as const),
    } satisfies ArtifactDiscovery);
  }, lock.withPermits(1));

  const buildPreview: ProviderArtifactScanner["Service"]["buildPreview"] = Effect.fn(
    "ProviderArtifactScanner.buildPreview",
  )(function* (input) {
    const denied = authorize(input.binding, input.root);
    if (denied !== null) return yield* denied;
    if (
      input.binding.accountId !== input.discovery.binding.accountId ||
      input.binding.bindingId !== input.discovery.binding.bindingId ||
      input.binding.environmentId !== input.discovery.binding.environmentId
    )
      return yield* new ProviderArtifactScannerError({ reason: "binding-mismatch" });
    if (
      contextKey(input.binding, input.root) !==
      contextKey(input.discovery.binding, input.discovery.root)
    )
      return yield* new ProviderArtifactScannerError({ reason: "root-changed" });
    const read = yield* Effect.tryPromise({
      try: async () => {
        const root = await validateRoot(input.root);
        if (
          root.canonicalRoot !== input.discovery.canonicalRoot ||
          !sameNode(root.identity, input.discovery.rootIdentity)
        )
          throw new ProviderArtifactScannerError({ reason: "root-changed" });
        const files: { readonly candidate: ArtifactCandidate; readonly bytes: Uint8Array }[] = [];
        const outcomes: ScanItemOutcome[] = [...input.discovery.outcomes];
        let contentFilesRead = 0;
        let contentBytesRead = 0;
        for (const candidate of input.discovery.candidates) {
          let handle: NodeFSP.FileHandle | undefined;
          try {
            const filePath = await safePath(root.canonicalRoot, candidate.relativePath);
            if (filePath === null) {
              outcomes.push({
                kind: "excluded",
                relativePath: candidate.relativePath,
                reason: "outside-root",
              });
              continue;
            }
            const before = await NodeFSP.lstat(filePath, { bigint: true });
            if (
              !before.isFile() ||
              before.nlink !== 1n ||
              !sameIdentity(candidate.identity, identityOf(before))
            ) {
              outcomes.push({
                kind: "unreadable",
                relativePath: candidate.relativePath,
                reason: "changed-during-read",
              });
              continue;
            }
            handle = await NodeFSP.open(
              filePath,
              NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
            );
            const opened = await handle.stat({ bigint: true });
            const checkedPath = await safePath(root.canonicalRoot, candidate.relativePath);
            const checkedRoot = await validateRoot(input.root);
            if (
              !opened.isFile() ||
              opened.nlink !== 1n ||
              !sameIdentity(candidate.identity, identityOf(opened)) ||
              checkedPath !== filePath ||
              !sameNode(root.identity, checkedRoot.identity)
            ) {
              outcomes.push({
                kind: "unreadable",
                relativePath: candidate.relativePath,
                reason: "changed-during-read",
              });
              continue;
            }
            if (
              candidate.identity.byteLength > limits.maxArtifactBytes ||
              contentBytesRead + candidate.identity.byteLength > limits.maxTotalBytes ||
              contentFilesRead >= limits.maxContentFiles
            ) {
              outcomes.push({
                kind: "unreadable",
                relativePath: candidate.relativePath,
                reason: "too-large",
              });
              continue;
            }
            const bytes = new Uint8Array(candidate.identity.byteLength);
            contentFilesRead += 1;
            let offset = 0;
            while (offset < bytes.length) {
              const chunk = await handle.read(bytes, offset, bytes.length - offset, offset);
              if (chunk.bytesRead === 0) break;
              offset += chunk.bytesRead;
              contentBytesRead += chunk.bytesRead;
            }
            const after = await handle.stat({ bigint: true });
            const afterPath = await safePath(root.canonicalRoot, candidate.relativePath);
            const pathInfo = await NodeFSP.lstat(filePath, { bigint: true });
            const afterRoot = await validateRoot(input.root);
            if (
              offset !== bytes.length ||
              afterPath !== filePath ||
              !sameIdentity(candidate.identity, identityOf(after)) ||
              !sameIdentity(candidate.identity, identityOf(pathInfo)) ||
              !sameNode(root.identity, afterRoot.identity)
            ) {
              outcomes.push({
                kind: "unreadable",
                relativePath: candidate.relativePath,
                reason: "changed-during-read",
              });
              continue;
            }
            files.push({ candidate, bytes });
          } catch (cause) {
            outcomes.push({
              kind: "unreadable",
              relativePath: candidate.relativePath,
              reason: unreadableReason(cause),
            });
          } finally {
            if (handle !== undefined) await handle.close();
          }
        }
        return { root, files, outcomes, contentFilesRead, contentBytesRead };
      },
      catch: (cause) =>
        isScannerError(cause)
          ? cause
          : new ProviderArtifactScannerError({ reason: "root-unavailable", cause }),
    });
    const entries: StoredPreview["entries"][number][] = [];
    const bodies = new Map<ArtifactKey, Uint8Array>();
    const outcomes: ScanItemOutcome[] = [...read.outcomes];
    let reviewedBytes = 0;
    for (const file of read.files) {
      const fingerprint = decodeDigest(
        Hex.encode(
          yield* digests
            .digest(Digest.sha256, file.bytes)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderArtifactScannerError({ reason: "randomness-unavailable", cause }),
              ),
            ),
        ),
      );
      const artifact: DiscoveredArtifact = Object.freeze({
        artifactKey: file.candidate.artifactKey,
        rootId: input.root.rootId,
        relativePath: file.candidate.relativePath,
        format: file.candidate.format,
        parserVersion: file.candidate.parserVersion,
        byteLength: file.bytes.length,
        revision: fingerprint,
        ...(file.candidate.format === "markdown" && input.root.markdownKind !== undefined
          ? { sourceKind: input.root.markdownKind }
          : {}),
      });
      const parsed = parseArtifact(artifact, file.bytes);
      if (parsed.kind === "unsupported") {
        outcomes.push({
          kind: "unsupported",
          relativePath: artifact.relativePath,
          reason: parsed.reason,
        });
        continue;
      }
      const reviewedText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        file.bytes,
      );
      entries.push(
        Object.freeze({
          previewId: input.previewId,
          environmentId: input.binding.environmentId,
          bindingId: input.binding.bindingId,
          accountId: input.binding.accountId,
          sharedProjectId: input.sharedProjectId,
          generation: input.generation,
          reviewedText,
          artifact,
          parsed: freezeParsed(parsed),
          fingerprint,
        }),
      );
      bodies.set(artifact.artifactKey, file.bytes.slice());
      outcomes.push(Object.freeze({ kind: "artifact", artifact }));
      reviewedBytes += file.bytes.length;
    }
    return Object.freeze({
      stored: Object.freeze({
        accountId: input.binding.accountId,
        previewId: input.previewId,
        rootId: input.root.rootId,
        entries: Object.freeze(entries),
        bytes: immutableBodies(bodies),
      }),
      canonicalRoot: read.root.canonicalRoot,
      outcomes: Object.freeze(outcomes.map((outcome) => Object.freeze(outcome))),
      coverage: outcomes.some(
        (outcome) =>
          outcome.kind === "limit" ||
          outcome.kind === "unreadable" ||
          outcome.kind === "unsupported",
      )
        ? "partial"
        : "complete",
      continuation: input.discovery.continuation,
      limitations: input.discovery.limitations,
      volume: Object.freeze({
        visitedEntries: input.discovery.visitedEntries,
        contentFilesRead: read.contentFilesRead,
        contentBytesRead: read.contentBytesRead,
        reviewedBytes,
      }),
    } satisfies ArtifactPreview);
  }, lock.withPermits(1));

  return ProviderArtifactScanner.of({ discover, buildPreview });
});

export const layerWithLimits = (limits: ScanLimits) =>
  Layer.effect(ProviderArtifactScanner, make(limits));
export const layer = layerWithLimits(DEFAULT_SCAN_LIMITS);
