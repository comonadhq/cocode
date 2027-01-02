import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  COCODE_PROJECT_FILE_NAME,
  type CoCodeProjectFile,
} from "@cocode/contracts/cocodeProjectFile";
import { CoCodeProjectFileFromJson } from "@cocode/shared/cocodeProjectFile";
import { LEGACY_PROJECT_FILE_NAME } from "@cocode/shared/legacyIdentity";

import { projectFileProbe } from "../workspace/WorkspacePaths.ts";

const decodeCoCodeProjectFileJson = Schema.decodeEffect(CoCodeProjectFileFromJson);

export class CoCodeProjectFileLoadError extends Schema.TaggedError<CoCodeProjectFileLoadError>()(
  "CoCodeProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${COCODE_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class CoCodeProjectFileLoader extends Context.Service<
  CoCodeProjectFileLoader,
  {
    /**
     * Missing/unreadable/invalid files return none, with warnings for invalid files. Fails only when
     * the read timed out, because then the file may exist and callers must not cache its absence.
     */
    readonly load: (
      workspaceRoot: string,
    ) => Effect.Effect<Option.Option<CoCodeProjectFile>, CoCodeProjectFileLoadError>;
  }
>()("cocode/project/CoCodeProjectFileLoader") {}

const logCoCodeProjectFileLoadError = (error: CoCodeProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: CoCodeProjectFileLoader["Service"]["load"] = Effect.fn(
    "CoCodeProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const currentPath = path.join(workspaceRoot, COCODE_PROJECT_FILE_NAME);
    const legacyPath = path.join(workspaceRoot, LEGACY_PROJECT_FILE_NAME);
    const readFile = (filePath: string) =>
      projectFileProbe(fileSystem.readFileString(filePath)).pipe(
        Effect.asSome,
        Effect.catchTags({
          PlatformError: (error) => {
            if (error.reason._tag === "NotFound") return Effect.succeedNone;
            const failure = new CoCodeProjectFileLoadError({
              operation: "read",
              workspaceRoot,
              filePath,
              cause: error,
            });
            return error.reason._tag === "TimedOut"
              ? Effect.fail(failure)
              : logCoCodeProjectFileLoadError(failure).pipe(Effect.as(Option.none<string>()));
          },
        }),
      );
    const current = yield* readFile(currentPath);
    const raw = Option.isSome(current) ? current : yield* readFile(legacyPath);
    const filePath = Option.isSome(current) ? currentPath : legacyPath;
    if (Option.isNone(raw)) {
      return Option.none<CoCodeProjectFile>();
    }
    return yield* decodeCoCodeProjectFileJson(raw.value).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logCoCodeProjectFileLoadError(
            new CoCodeProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<CoCodeProjectFile>())),
      }),
    );
  });

  return CoCodeProjectFileLoader.of({ load });
});

export const layer = Layer.effect(CoCodeProjectFileLoader, make);
