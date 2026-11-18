import { EnvironmentId } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod, type DesktopIpcInvokeEvent } from "../DesktopIpc.ts";
import { getHostEnvironmentId } from "./localEnvironment.ts";

class NativeFileDragError extends Schema.TaggedError<NativeFileDragError>()("NativeFileDragError", {
  operation: Schema.Literals(["read-icon", "start-drag"]),
  cause: Schema.Defect(),
}) {}

function dragContents(
  main: Option.Option<Electron.BrowserWindow>,
  event: DesktopIpcInvokeEvent | undefined,
) {
  if (!event || Option.isNone(main) || main.value.isDestroyed()) return null;
  const contents = main.value.webContents;
  return !contents.isDestroyed() &&
    contents.id === event.sender.id &&
    contents.mainFrame === event.senderFrame
    ? contents
    : null;
}

export const startFileDrag = makeIpcMethod({
  channel: IpcChannels.START_FILE_DRAG_CHANNEL,
  payload: Schema.Struct({ environmentId: EnvironmentId, path: Schema.NonEmptyString }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.fileDrag.start")(function* (input, event) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const { platform, path } = environment;
    if (platform !== "darwin" && platform !== "win32") return false;
    if (!path.isAbsolute(input.path)) return false;
    if (platform === "win32" && !/^[A-Za-z]:[\\/][^:]*$/u.test(input.path)) return false;
    const hostId = yield* getHostEnvironmentId.handler(undefined);
    if (hostId !== input.environmentId) return false;

    const windows = yield* ElectronWindow.ElectronWindow;
    const contents = dragContents(yield* windows.main, event);
    if (!contents) return false;

    const fs = yield* FileSystem.FileSystem;
    const target = yield* fs.stat(input.path).pipe(Effect.option);
    if (
      Option.isNone(target) ||
      (target.value.type !== "File" && target.value.type !== "Directory")
    )
      return false;
    const readable = yield* fs.access(input.path, { readable: true }).pipe(Effect.option);
    if (Option.isNone(readable)) return false;

    const icon = yield* Effect.tryPromise({
      try: () => Electron.app.getFileIcon(input.path, { size: "normal" }),
      catch: (cause) => new NativeFileDragError({ operation: "read-icon", cause }),
    }).pipe(Effect.option);
    if (Option.isNone(icon) || dragContents(yield* windows.main, event) !== contents) return false;

    return yield* Effect.try({
      try: () => {
        contents.startDrag({ file: input.path, icon: icon.value });
        return true;
      },
      catch: (cause) => new NativeFileDragError({ operation: "start-drag", cause }),
    }).pipe(Effect.orElseSucceed(() => false));
  }),
});
