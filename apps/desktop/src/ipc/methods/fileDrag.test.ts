import { assert, it } from "@effect/vitest";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Electron from "electron";
import { vi } from "vite-plus/test";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import type { DesktopIpcInvokeEvent } from "../DesktopIpc.ts";
import { startFileDrag } from "./fileDrag.ts";

const { startDrag, getFileIcon } = vi.hoisted(() => ({
  startDrag: vi.fn(),
  getFileIcon: vi.fn(async () => "file-icon"),
}));
vi.mock("electron", () => ({
  app: { getFileIcon },
  BrowserWindow: class {
    readonly webContents = { id: 1, mainFrame: {}, isDestroyed: () => false, startDrag };
    isDestroyed() {
      return false;
    }
  },
}));

const desktop = DesktopEnvironment.layer({
  dirname: "/fixture/desktop",
  homeDirectory: "/fixture/home",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.0",
  appPath: "/fixture/desktop",
  isPackaged: true,
  resourcesPath: "/fixture/desktop/resources",
  runningUnderArm64Translation: false,
}).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({}))));

it.effect("drags a readable host file only from the current app frame", () =>
  Effect.gen(function* () {
    startDrag.mockClear();
    getFileIcon.mockReset().mockResolvedValue("file-icon");
    const fs = yield* FileSystem.FileSystem;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const file = environment.path.join(stateDir, "file with spaces.txt");
    yield* fs.writeFileString(file, "fixture");
    yield* fs.writeFileString(environment.path.join(stateDir, "environment-id"), "host\n");
    const main = new Electron.BrowserWindow({});
    const windows = yield* ElectronWindow.make;
    yield* windows.setMain(main);
    const event = { sender: { id: main.webContents.id }, senderFrame: main.webContents.mainFrame };
    const run = (path: string, environmentId = "host", sender: DesktopIpcInvokeEvent = event) =>
      startFileDrag.handler({ path, environmentId }, sender).pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          ...environment,
          stateDir,
        }),
        Effect.provideService(ElectronWindow.ElectronWindow, windows),
      );

    assert.isFalse(yield* run(file, "remote"));
    assert.isFalse(yield* run("relative.txt"));
    assert.isFalse(yield* run(`${file}:12`));
    assert.isFalse(yield* run(file, "host", { ...event, senderFrame: {} }));
    assert.strictEqual(startDrag.mock.calls.length, 0);

    assert.isTrue(yield* run(file));
    assert.deepEqual(startDrag.mock.calls, [[{ file, icon: "file-icon" }]]);

    const iconRequested = Promise.withResolvers<void>();
    const icon = Promise.withResolvers<string>();
    getFileIcon.mockImplementationOnce(() => {
      iconRequested.resolve();
      return icon.promise;
    });
    const pendingDrag = yield* Effect.forkChild(run(file));
    yield* Effect.promise(() => iconRequested.promise);
    yield* windows.setMain(new Electron.BrowserWindow({}));
    icon.resolve("file-icon");
    assert.isFalse(yield* Fiber.join(pendingDrag));
    assert.strictEqual(startDrag.mock.calls.length, 1);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, desktop))),
);

it.effect("[control:desktop-file-drag] drags a drive-qualified Windows host file to Explorer", () =>
  Effect.gen(function* () {
    startDrag.mockClear();
    getFileIcon.mockReset().mockResolvedValue("file-icon");
    const fs = yield* FileSystem.FileSystem;
    const desktopEnvironment = yield* DesktopEnvironment.DesktopEnvironment;
    const path = yield* Path.Path.pipe(Effect.provide(NodePath.layerWin32));
    const fixture = yield* fs.makeTempFileScoped();
    const info = yield* fs.stat(fixture);
    const stateDir = "C:\\fixture\\state";
    const environment = { ...desktopEnvironment, platform: "win32", stateDir, path } as const;
    const file = "C:\\work\\file with spaces.txt";
    const main = new Electron.BrowserWindow({});
    const windows = yield* ElectronWindow.make;
    yield* windows.setMain(main);
    const event = { sender: { id: main.webContents.id }, senderFrame: main.webContents.mainFrame };
    const run = (target: string, environmentId = "host") =>
      startFileDrag.handler({ path: target, environmentId }, event).pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
        Effect.provideService(ElectronWindow.ElectronWindow, windows),
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readFileString: (requested) =>
            requested === path.join(stateDir, "environment-id")
              ? Effect.succeed("host")
              : Effect.die("Unexpected Windows environment lookup"),
          stat: () => Effect.succeed(info),
          access: () => Effect.void,
        }),
      );

    assert.isFalse(yield* run(file, "remote"));
    assert.isFalse(yield* run("\\work\\file with spaces.txt"));
    assert.isFalse(yield* run("\\\\remote\\share\\file.txt"));
    assert.isFalse(yield* run("C:\\work\\file.txt:stream"));
    assert.strictEqual(startDrag.mock.calls.length, 0);

    assert.isTrue(yield* run(file));
    assert.deepEqual(startDrag.mock.calls, [[{ file, icon: "file-icon" }]]);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, desktop))),
);
