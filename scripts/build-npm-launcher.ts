#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { COCODE_CLI_OAUTH_CLIENT_ID } from "@cocode/shared/auth";
import { BRAND_NPM_PACKAGE, BRAND_RELEASES_URL } from "@cocode/shared/brand";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";
import { fromJsonStringPretty } from "@cocode/shared/schemaJson";
import serverPackageJson from "../apps/server/package.json" with { type: "json" };

// npm trusted publishing requires repository.url to match the publishing GitHub repository.
const REPOSITORY_URL = "git+https://github.com/comonadhq/cocode.git";

const encodePackageJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

class NpmLauncherCommandFailedError extends Schema.TaggedError<NpmLauncherCommandFailedError>()(
  "NpmLauncherCommandFailedError",
  { command: Schema.String, exitCode: Schema.Int },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.`;
  }
}

class NpmLauncherRelayUrlError extends Schema.TaggedError<NpmLauncherRelayUrlError>()(
  "NpmLauncherRelayUrlError",
  { relayUrl: Schema.String },
) {
  override get message(): string {
    return `--relay-url must be an HTTPS origin, got "${this.relayUrl}".`;
  }
}

/** engines requires import.meta.dirname and fetch. The launcher reads `cocode` at run time. */
function npmLauncherPackageManifest(input: {
  readonly version: string;
  readonly relayUrl: string;
}) {
  return {
    name: BRAND_NPM_PACKAGE,
    version: input.version,
    description:
      "CoCode CLI. Signs you in, then downloads the self-contained executable for this platform.",
    license: serverPackageJson.license,
    repository: { type: "git", url: REPOSITORY_URL },
    bin: { cocode: "./bin/cocode.mjs" },
    files: ["bin", "dist"],
    engines: { node: ">=20.11" },
    cocode: {
      releasesUrl: BRAND_RELEASES_URL,
      relayUrl: input.relayUrl,
      oauthClientId: COCODE_CLI_OAUTH_CLIENT_ID,
    },
  };
}

export const buildNpmLauncher = Effect.fn("buildNpmLauncher")(function* (input: {
  readonly version: string;
  readonly relayUrl: string;
  readonly outputDir: string;
}) {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  if (relayUrl === null) {
    return yield* new NpmLauncherRelayUrlError({ relayUrl: input.relayUrl });
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const sourceDir = yield* path.fromFileUrl(new URL("./npm-launcher/", import.meta.url));

  yield* fs.makeDirectory(input.outputDir, { recursive: true });
  const scratch = yield* fs.makeTempDirectoryScoped({
    directory: input.outputDir,
    prefix: ".launcher-",
  });
  const stageDir = path.join(scratch, "package");
  yield* fs.makeDirectory(path.join(stageDir, "bin"), { recursive: true });
  yield* fs.makeDirectory(path.join(stageDir, "dist"));
  yield* fs.writeFileString(
    path.join(stageDir, "package.json"),
    `${yield* encodePackageJson(npmLauncherPackageManifest({ version: input.version, relayUrl }))}\n`,
  );
  yield* fs.copyFile(path.join(sourceDir, "cocode.mjs"), path.join(stageDir, "bin/cocode.mjs"));
  yield* fs.chmod(path.join(stageDir, "bin/cocode.mjs"), 0o755);
  yield* fs.copyFile(path.join(sourceDir, "bin.mjs"), path.join(stageDir, "dist/bin.mjs"));
  yield* fs.copyFile(path.join(sourceDir, "README.md"), path.join(stageDir, "README.md"));

  const packageDir = path.join(input.outputDir, "cocode");
  const tarball = path.join(input.outputDir, "cocode.tgz");
  yield* fs.remove(tarball, { force: true });
  // npm tarballs root everything under `package/`.
  const child = yield* spawner.spawn(
    ChildProcess.make("tar", ["-czf", tarball, "-C", scratch, "package"], {
      // macOS tar otherwise adds AppleDouble `._*` files to the package.
      env: { COPYFILE_DISABLE: "1" },
      extendEnv: true,
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new NpmLauncherCommandFailedError({ command: `tar (${tarball})`, exitCode });
  }
  yield* fs.remove(packageDir, { recursive: true, force: true });
  yield* fs.rename(stageDir, packageDir);
  yield* Effect.log(`[npm-launcher] Wrote ${packageDir} and ${tarball}`);
  return { packageDir, tarball };
}, Effect.scoped);

const command = Command.make(
  "build-npm-launcher",
  {
    version: Flag.String("version").pipe(
      Flag.withDescription("Exact release version; the launcher downloads this version's archive."),
    ),
    relayUrl: Flag.String("relay-url").pipe(
      Flag.withDescription("CoCode Connect relay origin that runs the sign-in."),
    ),
    outputDir: Flag.String("output-dir").pipe(Flag.withDefault("npm-packages")),
  },
  buildNpmLauncher,
).pipe(Command.withDescription(`Build the ${BRAND_NPM_PACKAGE} npm launcher package.`));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
