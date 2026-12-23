import { SERVER_EXIT_CODE_MANAGED_POLICY } from "@cocode/contracts/desktopBootstrap";
import { ManagedPolicyDocument, type ManagedPolicyRemote } from "@cocode/contracts/managedPolicy";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Jwk from "effect/jose/Jwk";
import * as Jwt from "effect/jose/Jwt";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { writeFileStringAtomically } from "./atomicWrite.ts";
import * as HostProcess from "./HostProcess.ts";
import { redactConfiguredUrl, redactingEveryUrlParam } from "./httpObservability.ts";

export class ManagedPolicyFileError extends Schema.TaggedError<ManagedPolicyFileError>()(
  "ManagedPolicyFileError",
  {
    path: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_MANAGED_POLICY;

  override get message(): string {
    return `CoCode cannot use the managed policy at ${this.path}: ${this.reason}. It will not start until an administrator fixes this.`;
  }
}

/** The system path an administrator deploys the policy file to on `platform`. */
export function managedPolicyPath(platform: NodeJS.Platform): string {
  return platform === "darwin"
    ? "/Library/Application Support/CoCode/policy.json"
    : "/etc/cocode/policy.json";
}

/** Where a configuration profile for the `uk.co.comonad.cocode` domain lands on macOS. */
const MACOS_MANAGED_PREFERENCES_PATH = "/Library/Managed Preferences/uk.co.comonad.cocode.plist";
// An absolute path, so an earlier PATH entry cannot answer that there is no policy.
const PLUTIL = "/usr/bin/plutil";

const decodeDocumentJsonExit = Schema.decodeUnknownExit(
  Schema.fromJsonString(ManagedPolicyDocument),
  { onExcessProperty: "error" },
);
const decodeDocumentExit = Schema.decodeUnknownExit(ManagedPolicyDocument, {
  onExcessProperty: "error",
});

const decodeDocument = (path: string, raw: unknown) => {
  const decoded = typeof raw === "string" ? decodeDocumentJsonExit(raw) : decodeDocumentExit(raw);
  if (Exit.isSuccess(decoded)) return Effect.succeed(decoded.value);
  const error = Cause.squash(decoded.cause);
  const detail = Schema.isSchemaError(error) ? ` (${error.message.replace(/\s*\n\s*/g, " ")})` : "";
  return Effect.fail(
    new ManagedPolicyFileError({
      path,
      reason: `it is not valid JSON or does not match the policy schema${detail}`,
      cause: decoded.cause,
    }),
  );
};

/** Read the policy document at `path`. A missing file means no policy. */
export const readManagedPolicyFile = Effect.fn("readManagedPolicyFile")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs
    .exists(path)
    .pipe(
      Effect.mapError(
        (cause) =>
          new ManagedPolicyFileError({ path, reason: "the file cannot be checked", cause }),
      ),
    );
  if (!exists) return undefined;
  const raw = yield* fs
    .readFileString(path)
    .pipe(
      Effect.mapError(
        (cause) => new ManagedPolicyFileError({ path, reason: "the file cannot be read", cause }),
      ),
    );
  return yield* decodeDocument(path, raw);
});

const REMOTE_POLICY_TYP = "cocode-managed-policy+jwt";
// Startup waits for this, so an unreachable host must give way to the cached copy quickly.
const REMOTE_POLICY_TIMEOUT = Duration.seconds(5);
const REMOTE_POLICY_MAX_CHARACTERS = 1024 * 1024;
const RemotePolicyClaims = Schema.Record(Schema.String, Schema.Json);
const decodeClaims = Schema.decodeUnknownEffect(RemotePolicyClaims);
const encodeDocument = Schema.encodeEffect(ManagedPolicyDocument);

/** The file to publish at `url`: `document` signed with the PKCS#8 PEM Ed25519 `privateKey`. */
export const signRemotePolicy = Effect.fn("signRemotePolicy")(function* (input: {
  readonly document: ManagedPolicyDocument;
  readonly url: string;
  readonly privateKey: Redacted.Redacted<string>;
}) {
  const key = yield* Jwk.importPkcs8(input.privateKey, "EdDSA");
  const document = yield* encodeDocument(input.document);
  const claims = yield* decodeClaims({ ...document, aud: input.url });
  return yield* Jwt.sign(RemotePolicyClaims, claims, key, { typ: REMOTE_POLICY_TYP });
});

/** Fails when the server could not enforce a remote policy. */
type RemotePolicyCheck = (
  document: ManagedPolicyDocument,
) => Effect.Effect<unknown, ManagedPolicyFileError>;

/**
 * Download the policy `remote` points at, or use the last copy that verified. The user owns that
 * copy, so the signature stops edits and `aud` stops another URL's policy being swapped in.
 */
const readRemotePolicy = Effect.fn("readRemotePolicy")(function* (
  { url }: ManagedPolicyRemote,
  keys: ReadonlyArray<Jwk.PublicKey>,
  check: RemotePolicyCheck | undefined,
  installed: boolean,
) {
  const unusable = (reason: string) => (cause: unknown) =>
    new ManagedPolicyFileError({ path: redactConfiguredUrl(url), reason, cause });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // The desktop app keeps its own: it cannot run the server's `check`, and may run without a server.
  const savedPath = path.join(
    yield* HostProcess.HomeDirectory,
    ".cocode",
    `${check === undefined ? "desktop-" : ""}managed-policy.jwt`,
  );
  const verify = Effect.fnUntraced(function* (token: string) {
    const { claims } = yield* Effect.firstSuccessOf(
      keys.map((key) =>
        Jwt.verify(RemotePolicyClaims, token.trim(), key, {
          typ: REMOTE_POLICY_TYP,
          audience: url,
        }),
      ),
    ).pipe(Effect.mapError(unusable("it is not signed for this URL by a pinned key")));
    const { aud: _aud, ...policy } = claims;
    const document = yield* decodeDocument(redactConfiguredUrl(url), policy);
    if (document.remote !== undefined) {
      return yield* unusable("a remote policy cannot point at another one")(undefined);
    }
    if (check !== undefined) yield* check(document);
    return document;
  });

  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  return yield* client.get(url).pipe(
    Effect.flatMap((response) =>
      response.stream.pipe(
        Stream.decodeText(),
        Stream.runFoldEffect(
          () => "",
          (text, chunk) =>
            text.length + chunk.length > REMOTE_POLICY_MAX_CHARACTERS
              ? Effect.fail("too large" as const)
              : Effect.succeed(text + chunk),
        ),
      ),
    ),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    redactingEveryUrlParam,
    Effect.timeout(REMOTE_POLICY_TIMEOUT),
    Effect.mapError(unusable("it cannot be downloaded")),
    Effect.flatMap((token) =>
      verify(token).pipe(
        Effect.tap(() =>
          installed
            ? writeFileStringAtomically({ filePath: savedPath, contents: token }).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not save the managed policy.", cause),
                ),
              )
            : Effect.void,
        ),
      ),
    ),
    Effect.catchTags({
      ManagedPolicyFileError: (error) =>
        installed
          ? fs.readFileString(savedPath).pipe(
              Effect.flatMap(verify),
              Effect.tap(() =>
                Effect.logWarning("Using the saved managed policy; the current one is unusable.", {
                  url: redactConfiguredUrl(url),
                  reason: error.reason,
                }),
              ),
              Effect.mapError(() =>
                unusable(`${error.reason}, and no usable earlier copy is saved`)(error.cause),
              ),
            )
          : Effect.fail(error),
    }),
  );
});

/**
 * `found`, or the policy it points at. Without that policy this fails, unless `required` is false:
 * then the pointer itself applies, which restricts nothing. Only the `installed` policy saves a
 * copy or falls back to anything, so checking a draft reports what is wrong with it.
 */
export const resolveRemotePolicy = Effect.fn("resolveRemotePolicy")(function* (
  found: { readonly source: string; readonly document: ManagedPolicyDocument },
  check: RemotePolicyCheck | undefined,
  installed: boolean,
) {
  const { remote } = found.document;
  if (remote === undefined) return found;
  const resolved = Effect.partition(remote.publicKeys, (pem, index) =>
    Jwk.importSpki(pem, "EdDSA").pipe(Effect.mapError(() => index + 1)),
  ).pipe(
    // A typo in a new key must not disable the one it will replace.
    Effect.tap(([, unreadable]) =>
      unreadable.length === 0
        ? Effect.void
        : Effect.logWarning("Ignoring managed policy keys that are not Ed25519 PEM public keys.", {
            path: found.source,
            positions: unreadable,
          }),
    ),
    Effect.flatMap(([keys]) =>
      keys.length === 0
        ? Effect.fail(
            new ManagedPolicyFileError({
              path: found.source,
              reason: "none of its publicKeys is an Ed25519 public key in PEM form",
            }),
          )
        : readRemotePolicy(remote, keys, check, installed),
    ),
    Effect.map((document) => ({ source: redactConfiguredUrl(remote.url), document })),
  );
  if (remote.required !== false || !installed) return yield* resolved;
  return yield* resolved.pipe(
    Effect.catchTags({
      ManagedPolicyFileError: (error) =>
        Effect.logWarning("No managed policy restrictions apply; the remote policy is unusable.", {
          url: redactConfiguredUrl(remote.url),
          reason: error.reason,
        }).pipe(Effect.as(found)),
    }),
  );
});

const runPlutil = Effect.fnUntraced(
  function* (args: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(PLUTIL, args, { stdin: "ignore", stderr: "ignore" }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: 2 },
    );
    return { stdout, exitCode: Number(exitCode) };
  },
  Effect.scoped,
  Effect.timeout(Duration.seconds(10)),
);

const decodeJsonExit = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.Unknown));

const decodeForcedExit = Schema.decodeUnknownExit(
  Schema.Struct({
    Forced: Schema.Tuple([Schema.Struct({ mcx_preference_settings: Schema.Unknown })]),
  }),
  { onExcessProperty: "error" },
);

// macOS writes `PayloadUUID` and `_manualProfile` beside the profile's own keys. No policy key
// starts with `Payload` or `_`, so dropping them cannot hide a restriction.
const withoutProfileKeys = (value: unknown) =>
  value === null || typeof value !== "object" || Array.isArray(value)
    ? value
    : Object.fromEntries(
        Object.entries(value).filter(([key]) => !key.startsWith("Payload") && !key.startsWith("_")),
      );

// MCX-style profiles keep their keys under `Forced[0].mcx_preference_settings`.
function unwrapForced(json: string): unknown {
  const parsed = decodeJsonExit(json);
  if (Exit.isFailure(parsed)) return json;
  const preferences = withoutProfileKeys(parsed.value);
  const forced = decodeForcedExit(preferences);
  return Exit.isSuccess(forced)
    ? withoutProfileKeys(forced.value.Forced[0].mcx_preference_settings)
    : preferences;
}

const readMacosProfile = Effect.fnUntraced(function* () {
  const path = MACOS_MANAGED_PREFERENCES_PATH;
  const exists = yield* (yield* FileSystem.FileSystem)
    .exists(path)
    .pipe(
      Effect.mapError(
        (cause) =>
          new ManagedPolicyFileError({ path, reason: "the profile cannot be checked", cause }),
      ),
    );
  if (!exists) return undefined;
  const converted = yield* runPlutil(["-convert", "json", "-o", "-", path]).pipe(
    Effect.mapError(
      (cause) => new ManagedPolicyFileError({ path, reason: "the profile cannot be read", cause }),
    ),
  );
  if (converted.exitCode !== 0) {
    return yield* new ManagedPolicyFileError({ path, reason: "the profile cannot be read" });
  }
  return { source: path, document: yield* decodeDocument(path, unwrapForced(converted.stdout)) };
});

/**
 * Read the machine's policy from a macOS configuration profile or the policy file. It refuses
 * two sources rather than merge them, so what applies is never a mix nobody wrote. A policy that
 * only points at a remote one is replaced by it.
 */
export const readManagedPolicy = Effect.fn("readManagedPolicy")(function* (
  platform: NodeJS.Platform,
  checkRemote?: RemotePolicyCheck,
) {
  const filePath = managedPolicyPath(platform);
  const [profile, file] = yield* Effect.all([
    platform === "darwin" ? readMacosProfile() : Effect.undefined,
    readManagedPolicyFile(filePath),
  ]);
  if (profile !== undefined && file !== undefined) {
    return yield* new ManagedPolicyFileError({
      path: profile.source,
      reason: `a policy file at ${filePath} also exists; deploy the policy one way`,
    });
  }
  const found = profile ?? (file === undefined ? undefined : { source: filePath, document: file });
  return found === undefined ? undefined : yield* resolveRemotePolicy(found, checkRemote, true);
});
