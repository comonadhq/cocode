// oxlint-disable effecttsgo/node-builtin-import -- Spawns Native Messaging stdio binaries with 4-byte LE framing.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { BrowserExtensionError } from "@cocode/contracts/browserExtension";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

export const NATIVE_MESSAGING_MAX_MESSAGE_BYTES = 1_048_576;
const NATIVE_MESSAGING_HOST_NAME_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;
const NATIVE_MESSAGING_MAX_HOST_NAME_LENGTH = 255;
const NATIVE_MESSAGING_SIGKILL_GRACE_MS = 800;
const NATIVE_MESSAGING_BLUR_SUPPRESS_WINDOW_MS = 15_000;
const NATIVE_MESSAGING_ONE_SHOT_TIMEOUT_MS = 60_000;

export function isValidNativeMessagingHostName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= NATIVE_MESSAGING_MAX_HOST_NAME_LENGTH &&
    NATIVE_MESSAGING_HOST_NAME_PATTERN.test(name)
  );
}

export function encodeNativeMessagingFrame(payload: unknown): Buffer {
  const json = JSON.stringify(payload);
  if (json === undefined) {
    throw new Error("Native messaging payload is not JSON-serializable.");
  }
  const body = Buffer.from(json, "utf8");
  if (body.byteLength === 0 || body.byteLength > NATIVE_MESSAGING_MAX_MESSAGE_BYTES) {
    throw new Error(
      `Native messaging payload exceeds the ${NATIVE_MESSAGING_MAX_MESSAGE_BYTES}-byte limit.`,
    );
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

export interface NativeMessagingFrameDecoder {
  readonly push: (chunk: Buffer) => void;
}

export function createNativeMessagingFrameDecoder(
  onMessage: (value: unknown) => void,
  onError: (detail: string) => void,
): NativeMessagingFrameDecoder {
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let failed = false;

  return {
    push(chunk: Buffer) {
      if (failed || chunk.byteLength === 0) return;
      buffer = buffer.byteLength === 0 ? chunk : Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readUInt32LE(0);
        if (length === 0 || length > NATIVE_MESSAGING_MAX_MESSAGE_BYTES) {
          failed = true;
          buffer = Buffer.alloc(0);
          onError(
            `Native messaging host sent an invalid frame length (${length} bytes; max ${NATIVE_MESSAGING_MAX_MESSAGE_BYTES}).`,
          );
          return;
        }
        if (buffer.byteLength < 4 + length) {
          return;
        }
        const body = buffer.subarray(4, 4 + length).toString("utf8");
        buffer = buffer.subarray(4 + length);
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          failed = true;
          buffer = Buffer.alloc(0);
          onError("Native messaging host sent malformed JSON.");
          return;
        }
        onMessage(parsed);
      }
    },
  };
}

function defaultNativeMessagingSearchDirs(
  platform: NodeJS.Platform,
  homeDir: string,
  env: NodeJS.ProcessEnv,
): ReadonlyArray<string> {
  const dirs: Array<string> = [];
  const customDir = env["COCODE_NATIVE_MESSAGING_HOSTS_DIR"]?.trim();
  if (customDir) dirs.push(customDir);

  if (platform === "darwin") {
    const appSupport = NodePath.join(homeDir, "Library", "Application Support");
    dirs.push(
      NodePath.join(appSupport, "CoCode", "NativeMessagingHosts"),
      NodePath.join(appSupport, "Google", "Chrome", "NativeMessagingHosts"),
      NodePath.join(appSupport, "Chromium", "NativeMessagingHosts"),
      NodePath.join(appSupport, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts"),
      NodePath.join(appSupport, "Arc", "User Data", "NativeMessagingHosts"),
      "/Library/Google/Chrome/NativeMessagingHosts",
      "/Library/Application Support/Chromium/NativeMessagingHosts",
    );
  } else if (platform === "linux") {
    const xdgConfig = env["XDG_CONFIG_HOME"]?.trim() || NodePath.join(homeDir, ".config");
    dirs.push(
      NodePath.join(xdgConfig, "cocode", "NativeMessagingHosts"),
      NodePath.join(xdgConfig, "google-chrome", "NativeMessagingHosts"),
      NodePath.join(xdgConfig, "chromium", "NativeMessagingHosts"),
      NodePath.join(xdgConfig, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts"),
      "/etc/opt/chrome/native-messaging-hosts",
      "/etc/chromium/native-messaging-hosts",
    );
  } else if (platform === "win32") {
    const localAppData = env["LOCALAPPDATA"]?.trim() || NodePath.join(homeDir, "AppData", "Local");
    dirs.push(
      NodePath.join(localAppData, "CoCode", "NativeMessagingHosts"),
      NodePath.join(localAppData, "Google", "Chrome", "User Data", "NativeMessagingHosts"),
    );
  }

  return dirs;
}

const NativeHostManifestSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  path: Schema.String,
  type: Schema.Literal("stdio"),
  allowed_origins: Schema.Array(Schema.String),
});
const decodeNativeHostManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(NativeHostManifestSchema),
);

interface ResolvedNativeMessagingHost {
  readonly hostName: string;
  readonly manifestPath: string;
  readonly executablePath: string;
}

const resolveNativeMessagingManifest = Effect.fn("DesktopNativeMessaging.resolveManifest")(
  function* (input: {
    readonly hostName: string;
    readonly allowedOrigin: string;
    readonly searchDirs: ReadonlyArray<string>;
    readonly platform: NodeJS.Platform;
  }): Effect.fn.Return<ResolvedNativeMessagingHost, BrowserExtensionError> {
    if (!isValidNativeMessagingHostName(input.hostName)) {
      return yield* new BrowserExtensionError({
        reason: "native-messaging-denied",
        detail: `Invalid native messaging host name "${input.hostName}".`,
      });
    }

    let sawForbiddenOrigin = false;

    for (const dir of input.searchDirs) {
      const manifestPath = NodePath.join(dir, `${input.hostName}.json`);
      const raw = yield* Effect.tryPromise({
        try: () => NodeFSP.readFile(manifestPath, "utf8"),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (raw === null) continue;

      const manifest = yield* Effect.try({
        try: () => decodeNativeHostManifest(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (manifest === null) continue;

      if (manifest.name !== input.hostName) continue;
      if (!manifest.allowed_origins.includes(input.allowedOrigin)) {
        sawForbiddenOrigin = true;
        continue;
      }

      const rawPath = manifest.path.trim();
      if (rawPath.length === 0) continue;
      if (input.platform !== "win32" && !NodePath.isAbsolute(rawPath)) {
        continue;
      }
      const executablePath = NodePath.isAbsolute(rawPath)
        ? rawPath
        : NodePath.resolve(NodePath.dirname(manifestPath), rawPath);

      const stat = yield* Effect.tryPromise({
        try: () => NodeFSP.stat(executablePath),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (stat === null || !stat.isFile()) {
        continue;
      }

      return {
        hostName: input.hostName,
        manifestPath,
        executablePath,
      };
    }

    return yield* new BrowserExtensionError({
      reason: "native-messaging-denied",
      detail: sawForbiddenOrigin
        ? `Native messaging host "${input.hostName}" does not authorize extension origin ${input.allowedOrigin}.`
        : `Specified native messaging host "${input.hostName}" not found.`,
    });
  },
);

interface LiveNativePort {
  readonly portId: string;
  readonly bindingKey: string;
  readonly extensionId: string;
  readonly hostName: string;
  readonly child: NodeChildProcess.ChildProcessWithoutNullStreams;
  readonly onMessage: (payload: unknown, portId: string) => void;
  readonly onDisconnect: (error: string | undefined, portId: string) => void;
  closed: boolean;
  lastActivityAtMs: number;
  killTimer: ReturnType<typeof setTimeout> | undefined;
  readonly exitPromise: Promise<void>;
}

export interface DesktopNativeMessagingOptions {
  readonly searchDirs?: ReadonlyArray<string>;
}

export class DesktopNativeMessaging extends Context.Service<
  DesktopNativeMessaging,
  {
    readonly connectPort: (input: {
      readonly bindingKey: string;
      readonly extensionId: string;
      readonly hostName: string;
      readonly onMessage: (payload: unknown, portId: string) => void;
      readonly onDisconnect: (error: string | undefined, portId: string) => void;
    }) => Effect.Effect<{ readonly portId: string }, BrowserExtensionError>;
    readonly postMessage: (
      portId: string,
      payload: unknown,
    ) => Effect.Effect<void, BrowserExtensionError>;
    readonly disconnectPort: (portId: string) => Effect.Effect<void>;
    readonly sendOneShot: (input: {
      readonly bindingKey: string;
      readonly extensionId: string;
      readonly hostName: string;
      readonly message: unknown;
      readonly timeoutMs?: number;
    }) => Effect.Effect<unknown, BrowserExtensionError>;
    readonly hasActiveActivity: (bindingKey: string, extensionId?: string) => boolean;
    readonly killForExtension: (bindingKey: string, extensionId: string) => Effect.Effect<void>;
    readonly killForBinding: (bindingKey: string) => Effect.Effect<void>;
    readonly killAll: Effect.Effect<void>;
  }
>()("@cocode/desktop/preview/DesktopNativeMessaging") {}

const terminateChildProcess = (port: LiveNativePort, errorMessage?: string): Promise<void> => {
  if (!port.closed) {
    port.closed = true;
    try {
      port.child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    try {
      port.child.kill("SIGTERM");
    } catch {
      // Child may already have exited.
    }
    if (port.child.exitCode === null && port.child.signalCode === null) {
      // oxlint-disable-next-line effecttsgo/global-timers -- Bounded SIGKILL fallback outside Effect runtime.
      port.killTimer = setTimeout(() => {
        try {
          if (port.child.exitCode === null && port.child.signalCode === null) {
            port.child.kill("SIGKILL");
          }
        } catch {
          // Ignore races with process exit.
        }
      }, NATIVE_MESSAGING_SIGKILL_GRACE_MS);
    }
    port.onDisconnect(errorMessage, port.portId);
  }
  return port.exitPromise;
};

export const make = Effect.fn("DesktopNativeMessaging.make")(function* (
  options: DesktopNativeMessagingOptions = {},
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  const nowMs = () => runSync(Clock.currentTimeMillis);
  const ports = new Map<string, LiveNativePort>();
  const inFlightOneShots = new Map<string, number>();

  const searchDirs =
    options.searchDirs ??
    defaultNativeMessagingSearchDirs(environment.platform, environment.homeDirectory, env);

  const cleanupPort = (port: LiveNativePort, errorMessage?: string): Promise<void> => {
    ports.delete(port.portId);
    return terminateChildProcess(port, errorMessage);
  };

  const connectPort = Effect.fn("DesktopNativeMessaging.connectPort")(function* (input: {
    readonly bindingKey: string;
    readonly extensionId: string;
    readonly hostName: string;
    readonly onMessage: (payload: unknown, portId: string) => void;
    readonly onDisconnect: (error: string | undefined, portId: string) => void;
  }) {
    const allowedOrigin = `chrome-extension://${input.extensionId}/`;
    const resolved = yield* resolveNativeMessagingManifest({
      hostName: input.hostName,
      allowedOrigin,
      searchDirs,
      platform: environment.platform,
    });

    const portId = NodeCrypto.randomUUID();
    const child = yield* Effect.try({
      try: () =>
        NodeChildProcess.spawn(resolved.executablePath, [allowedOrigin], {
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        }),
      catch: (cause) =>
        new BrowserExtensionError({
          reason: "runtime-error",
          detail: `Could not launch native messaging host "${input.hostName}".`,
          cause,
        }),
    });

    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    const startedAtMs = yield* Clock.currentTimeMillis;
    const port: LiveNativePort = {
      portId,
      bindingKey: input.bindingKey,
      extensionId: input.extensionId,
      hostName: input.hostName,
      child,
      onMessage: input.onMessage,
      onDisconnect: input.onDisconnect,
      closed: false,
      lastActivityAtMs: startedAtMs,
      killTimer: undefined,
      exitPromise,
    };
    ports.set(portId, port);

    const decoder = createNativeMessagingFrameDecoder(
      (payload) => {
        if (port.closed) return;
        port.lastActivityAtMs = nowMs();
        port.onMessage(payload, port.portId);
      },
      (detail) => {
        void cleanupPort(port, detail);
      },
    );

    child.stdout.on("data", (chunk: Buffer) => {
      decoder.push(chunk);
    });
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      void cleanupPort(
        port,
        error.code === "EPIPE"
          ? "Native host has exited."
          : `Native messaging write failed: ${error.message}`,
      );
    });
    child.stderr.resume();
    child.once("error", (error: Error) => {
      if (port.killTimer !== undefined) {
        clearTimeout(port.killTimer);
        port.killTimer = undefined;
      }
      resolveExit();
      void cleanupPort(port, `Native messaging host failed: ${error.message}`);
    });
    child.once("exit", (code, signal) => {
      if (port.killTimer !== undefined) {
        clearTimeout(port.killTimer);
        port.killTimer = undefined;
      }
      resolveExit();
      const reason = port.closed
        ? undefined
        : code === 0 && signal === null
          ? "Native host has exited."
          : `Native host exited unexpectedly (${signal ?? code ?? "unknown"}).`;
      ports.delete(portId);
      if (!port.closed) {
        port.closed = true;
        port.onDisconnect(reason, port.portId);
      }
    });

    return { portId };
  });

  const postMessage = Effect.fn("DesktopNativeMessaging.postMessage")(function* (
    portId: string,
    payload: unknown,
  ) {
    const port = ports.get(portId);
    if (port === undefined || port.closed) {
      return yield* new BrowserExtensionError({
        reason: "runtime-error",
        detail: "Native messaging port is disconnected.",
      });
    }
    const frame = yield* Effect.try({
      try: () => encodeNativeMessagingFrame(payload),
      catch: (cause) =>
        new BrowserExtensionError({
          reason: "runtime-error",
          detail: cause instanceof Error ? cause.message : "Invalid native messaging payload.",
          cause,
        }),
    });
    port.lastActivityAtMs = yield* Clock.currentTimeMillis;
    yield* Effect.try({
      try: () => {
        if (!port.child.stdin.writable || port.child.stdin.destroyed) {
          throw new Error("Native host stdin is closed.");
        }
        port.child.stdin.write(frame);
      },
      catch: (cause) =>
        new BrowserExtensionError({
          reason: "runtime-error",
          detail: "Native host has exited.",
          cause,
        }),
    });
  });

  const disconnectPort = Effect.fn("DesktopNativeMessaging.disconnectPort")(function* (
    portId: string,
  ) {
    const port = ports.get(portId);
    if (port === undefined) return;
    yield* Effect.promise(() => cleanupPort(port));
  });

  const sendOneShot = Effect.fn("DesktopNativeMessaging.sendOneShot")(function* (input: {
    readonly bindingKey: string;
    readonly extensionId: string;
    readonly hostName: string;
    readonly message: unknown;
    readonly timeoutMs?: number;
  }) {
    const activityKey = `${input.bindingKey}:${input.extensionId}`;
    inFlightOneShots.set(activityKey, (inFlightOneShots.get(activityKey) ?? 0) + 1);
    const reply = yield* Deferred.make<unknown, BrowserExtensionError>();
    let portId: string | undefined;

    return yield* Effect.gen(function* () {
      const connected = yield* connectPort({
        bindingKey: input.bindingKey,
        extensionId: input.extensionId,
        hostName: input.hostName,
        onMessage: (payload) => {
          runSync(Deferred.succeed(reply, payload));
        },
        onDisconnect: (error) => {
          runSync(
            Deferred.fail(
              reply,
              new BrowserExtensionError({
                reason: "runtime-error",
                detail: error ?? "Native host exited before responding.",
              }),
            ),
          );
        },
      });
      portId = connected.portId;
      yield* postMessage(portId, input.message);

      const timeoutMs = input.timeoutMs ?? NATIVE_MESSAGING_ONE_SHOT_TIMEOUT_MS;
      const result = yield* Deferred.await(reply).pipe(Effect.timeoutOption(timeoutMs));
      if (Option.isNone(result)) {
        return yield* new BrowserExtensionError({
          reason: "runtime-error",
          detail: `Native messaging host "${input.hostName}" timed out.`,
        });
      }
      return result.value;
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const remaining = (inFlightOneShots.get(activityKey) ?? 1) - 1;
          if (remaining <= 0) inFlightOneShots.delete(activityKey);
          else inFlightOneShots.set(activityKey, remaining);
          if (portId !== undefined) {
            yield* disconnectPort(portId);
          }
        }),
      ),
    );
  });

  const killMatching = Effect.fn("DesktopNativeMessaging.killMatching")(function* (
    predicate: (port: LiveNativePort) => boolean,
  ) {
    const targets = [...ports.values()].filter(predicate);
    if (targets.length === 0) return;
    yield* Effect.forEach(
      targets,
      (port) => Effect.promise(() => cleanupPort(port, "Extension stopped.")),
      { concurrency: "unbounded", discard: true },
    );
  });

  const killForExtension = Effect.fn("DesktopNativeMessaging.killForExtension")(function* (
    bindingKey: string,
    extensionId: string,
  ) {
    yield* killMatching(
      (port) => port.bindingKey === bindingKey && port.extensionId === extensionId,
    );
  });

  const killForBinding = Effect.fn("DesktopNativeMessaging.killForBinding")(function* (
    bindingKey: string,
  ) {
    yield* killMatching((port) => port.bindingKey === bindingKey);
  });

  const killAll = killMatching(() => true);

  yield* Effect.addFinalizer(() => killAll.pipe(Effect.ignore));

  return DesktopNativeMessaging.of({
    connectPort,
    postMessage,
    disconnectPort,
    sendOneShot,
    hasActiveActivity: (bindingKey, extensionId) => {
      if (extensionId !== undefined) {
        if ((inFlightOneShots.get(`${bindingKey}:${extensionId}`) ?? 0) > 0) return true;
      } else {
        for (const [key, count] of inFlightOneShots.entries()) {
          if (key.startsWith(`${bindingKey}:`) && count > 0) return true;
        }
      }
      const now = nowMs();
      for (const port of ports.values()) {
        if (port.closed || port.bindingKey !== bindingKey) continue;
        if (extensionId !== undefined && port.extensionId !== extensionId) continue;
        if (now - port.lastActivityAtMs <= NATIVE_MESSAGING_BLUR_SUPPRESS_WINDOW_MS) {
          return true;
        }
      }
      return false;
    },
    killForExtension,
    killForBinding,
    killAll,
  });
});

export const layer = Layer.effect(DesktopNativeMessaging, make());
