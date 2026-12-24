import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { run } from "./shell.ts";
import { scenarioMachine, startApp } from "./start-app.ts";

it.live("[control:selected-startup-exit] reports exit before mobile readiness", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const scripts = path.join(root, "scripts");
    yield* fileSystem.makeDirectory(scripts);
    yield* fileSystem.writeFileString(
      path.join(scripts, "dev-runner.ts"),
      "process.exitCode = 19;\n",
    );
    const failure = yield* startApp({
      surface: "mobile",
      home: path.join(root, "test-home"),
      ports: ["12345", "12346", "127.0.0.1"],
    }).pipe(Effect.provideService(HostProcess.WorkingDirectory, root), Effect.flip);
    expect(failure).toMatchObject({
      _tag: "ScenarioError",
      message: "The mobile scenario server exited with code 19 before listening.",
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(
          NetService.NetService,
          NetService.NetService.of({
            ...NetService.make(),
            hasListenerOnHost: () => Effect.succeed(false),
          }),
        ),
      ),
    ),
  ),
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "[control:r9-scenario-machine] puts fake commands first and hides the accounts of this machine",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const { PATH, SHELL = "", ...env } = yield* scenarioMachine(root, "/bin/bash");
      const inShell = (flag: string, command: string, allowExit = [0]) =>
        run(SHELL, [flag, command], { env: { ...env, PATH }, allowExit });
      expect((yield* inShell("-ilc", 'printf %s "$PATH"')).stdout).toBe(PATH);
      expect((yield* inShell("-c", 'printf %s "$BASH"')).stdout).toBe("/bin/bash");
      expect((yield* inShell("-ilc", "gh auth token", [1])).stdout).toBe("");
      expect((yield* inShell("-ilc", "git config --get-all credential.helper")).stdout).toMatch(
        /\n$/,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
