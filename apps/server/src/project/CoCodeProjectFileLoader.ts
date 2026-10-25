import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { COCODE_PROJECT_FILE_NAME, type CoCodeProjectFile } from "@cocode/contracts";
import { CoCodeProjectFileFromJson } from "@cocode/shared/cocodeProjectFile";
import { LEGACY_PROJECT_FILE_NAME } from "@cocode/shared/legacyIdentity";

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
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<CoCodeProjectFile>>;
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

  const load: CoCodeProjectFileLoader["Service"]["load"] = Effect.fn("CoCodeProjectFileLoader.load")(
    function* (workspaceRoot) {
      const currentPath = path.join(workspaceRoot, COCODE_PROJECT_FILE_NAME);
      const legacyPath = path.join(workspaceRoot, LEGACY_PROJECT_FILE_NAME);
      const readFile = (filePath: string) =>
        fileSystem.readFileString(filePath).pipe(
          Effect.asSome,
          Effect.catchTags({
            PlatformError: (error) =>
              error.reason._tag === "NotFound"
                ? Effect.succeed(Option.none<string>())
                : logCoCodeProjectFileLoadError(
                    new CoCodeProjectFileLoadError({
                      operation: "read",
                      workspaceRoot,
                      filePath,
                      cause: error,
                    }),
                  ).pipe(Effect.as(Option.none<string>())),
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
    },
  );

  return CoCodeProjectFileLoader.of({ load });
});

export const layer = Layer.effect(CoCodeProjectFileLoader, make);
