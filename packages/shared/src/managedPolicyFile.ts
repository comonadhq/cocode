import { ManagedPolicyDocument, SERVER_EXIT_CODE_MANAGED_POLICY } from "@cocode/contracts";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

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
 * two sources rather than merge them, so what applies is never a mix nobody wrote.
 */
export const readManagedPolicy = Effect.fn("readManagedPolicy")(function* (
  platform: NodeJS.Platform,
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
  return profile ?? (file === undefined ? undefined : { source: filePath, document: file });
});
