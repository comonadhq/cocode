#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeUtil from "node:util";

// Desktop only depends on gt-i18n, so the gt CLI hides `generate` there; its script adds it back.
// The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
const generators = {
  "apps/web": ["node_modules/gt/bin/main.js", "generate"],
  "apps/mobile": ["node_modules/gt/bin/main.js", "generate"],
  "apps/desktop": ["scripts/i18n-generate.mjs"],
};

const Catalog = Schema.Record(Schema.String, Schema.Unknown);
const decodeCatalog = Schema.decodeEffect(Schema.fromJsonString(Catalog));
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const Config = Schema.Struct({
  defaultLocale: Schema.Literal("en"),
  locales: Schema.Tuple([]),
  files: Schema.Struct({ gt: Schema.Struct({ output: Schema.String }) }),
});
const decodeConfig = Schema.decodeUnknownEffect(Config);

function compareSource(
  app: string,
  sourceFile: string,
  source: typeof Catalog.Type,
  generated: typeof Catalog.Type,
): string[] {
  const problems: string[] = [];
  for (const [key, value] of Object.entries(generated)) {
    if (!Object.hasOwn(source, key)) {
      problems.push(app + ": " + sourceFile + " is missing " + key + " " + JSON.stringify(value));
    } else if (!NodeUtil.isDeepStrictEqual(source[key], value)) {
      problems.push(app + ": " + sourceFile + " has different source text for " + key);
    }
  }
  for (const key of Object.keys(source)) {
    if (!Object.hasOwn(generated, key)) {
      problems.push(
        app + ": " + sourceFile + " has stale entry " + key + " " + JSON.stringify(source[key]),
      );
    }
  }
  return problems;
}

const checkCatalogs = Effect.fn("i18nCheck.checkCatalogs")(function* ([app, generator]: [
  string,
  ReadonlyArray<string>,
]) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const node = yield* HostProcess.ExecutablePath;
  const appDir = path.resolve(import.meta.dirname, "..", app);
  const readCatalog = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.flatMap(decodeCatalog));
  const rawConfig = yield* readCatalog(path.join(appDir, "gt.config.json"));
  const { defaultLocale, files } = yield* decodeConfig(rawConfig);
  const catalogDir = path.join(appDir, path.dirname(files.gt.output));
  const sourceFile = defaultLocale + ".json";
  const source = yield* readCatalog(path.join(catalogDir, sourceFile));
  const scratch = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cocode-i18n-check-" });
  const scratchConfig = path.join(scratch, "gt.config.json");
  yield* fileSystem.writeFileString(
    scratchConfig,
    yield* encodeConfig({
      ...rawConfig,
      locales: [],
      files: { gt: { output: path.join(scratch, "[locale].json") } },
    }),
  );
  const child = yield* spawner.spawn(
    ChildProcess.make(node, [...generator, "--config", scratchConfig], { cwd: appDir }),
  );
  const [status, output, errors] = yield* Effect.all(
    [
      child.exitCode,
      child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      child.stderr.pipe(Stream.decodeText(), Stream.mkString),
    ],
    { concurrency: "unbounded" },
  );
  const diagnostics = output + errors;
  if (Number(status) !== 0 || diagnostics.includes("Error parsing file ")) {
    return [app + ": GT generation failed\n" + diagnostics];
  }

  const generated = yield* readCatalog(path.join(scratch, sourceFile));
  const problems = compareSource(app, sourceFile, source, generated);
  const filesInCatalog = yield* fileSystem.readDirectory(catalogDir);
  for (const file of filesInCatalog) {
    if (file !== sourceFile && file.endsWith(".json")) {
      problems.push(app + ": unexpected language catalog " + file);
    }
  }
  return problems;
}, Effect.scoped);

const run = Effect.gen(function* () {
  const problems = (yield* Effect.forEach(Object.entries(generators), checkCatalogs)).flat();
  if (problems.length > 0) {
    yield* Console.error(problems.join("\n"));
    yield* Console.error("\nRun vp run i18n:generate in the app and update all locale catalogs.");
    yield* Effect.sync(() => {
      process.exitCode = 1;
    });
    return;
  }
  yield* Console.log(
    "i18n catalogs match the source in " + Object.keys(generators).join(", ") + ".",
  );
});

run.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
