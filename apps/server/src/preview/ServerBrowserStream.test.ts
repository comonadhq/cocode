import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthSessionId,
  PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE,
  PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
  PreviewStreamHostSetup,
  type AuthEnvironmentScope,
} from "@cocode/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewBrowserHost from "./PreviewBrowserHost.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import { makePreviewFrameQueue, routeLayer } from "./ServerBrowserStream.ts";

const platformLayer = NodeHttpPlatform.layer.pipe(Layer.provideMerge(NodeServices.layer));

const makeAuth = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  error?: EnvironmentAuth.ServerAuthCredentialError,
  awaitInvalidation: SessionStore.SessionStore["Service"]["awaitInvalidation"] = () => Effect.never,
) => {
  const requests: string[] = [];
  const layer = Layer.mock(EnvironmentAuth.EnvironmentAuth, {
    authenticateWebSocketUpgrade: (request) => {
      requests.push(request.url);
      return error
        ? Effect.fail(error)
        : Effect.succeed({
            sessionId: AuthSessionId.make("stream-test"),
            subject: "stream-test",
            method: "bearer-access-token",
            scopes,
          });
    },
  });
  return {
    layer: Layer.merge(
      layer,
      Layer.mock(SessionStore.SessionStore, {
        cookieName: "test",
        legacyCookieName: undefined,
        awaitInvalidation,
      }),
    ),
    requests,
  };
};

const mutations = [
  { type: "resize", width: 390, height: 844 },
  { type: "mouse", action: "down", x: 10, y: 10, button: "left", buttons: 1 },
  { type: "key", action: "down", key: "Enter" },
  { type: "text", text: "reader must not type" },
  { type: "wheel", deltaY: 100 },
  { type: "navigate", url: "https://example.com" },
  { type: "history", delta: -1 },
  { type: "reload" },
  { type: "stopLoading" },
  { type: "probe", x: 10, y: 10 },
  { type: "takeControl" },
  { type: "releaseControl" },
  { type: "dialog", accept: true },
  { type: "viewport", setting: { _tag: "fill" } },
];

it.effect.each([
  { hasOperateScope: false, interactive: true },
  { hasOperateScope: true, interactive: true },
  { hasOperateScope: true, interactive: false },
])("[control:sync-fix-52822-wire] resizes under policy (%s)", ({ hasOperateScope, interactive }) =>
  Effect.gen(function* () {
    const canOperate = hasOperateScope && interactive;
    const scopes = hasOperateScope
      ? [AuthOrchestrationReadScope, AuthPreviewOperateScope]
      : [AuthOrchestrationReadScope];
    const auth = makeAuth(scopes);
    const inputs: unknown[] = [];
    const caps = yield* Queue.unbounded<readonly [number, number]>();
    const attachments: Parameters<ServerBrowser.ServerBrowser["Service"]["attachViewer"]>[0][] = [];
    const delivered = Promise.withResolvers<void>();
    const frame = new Uint8Array([255, 216, 255, 217]);
    const output = yield* Queue.make<ServerBrowser.ServerBrowserViewerOutput>();
    yield* Queue.offer(output, { _tag: "viewport", width: 1280, height: 800 });
    yield* Queue.offerAll(output, [
      { _tag: "frame", data: frame, ack: Effect.void },
      { _tag: "frame", data: frame, ack: Effect.void },
    ]);
    const browser = ServerBrowser.ServerBrowser.of({
      clearProfile: () => Effect.void,
      profileReporter: Effect.succeed(() => Effect.void),
      listProfiles: Effect.succeed({ profiles: [], defaultProfileId: "default" }),
      listExtensions: () => Effect.succeed({ extensions: [] }),
      stageExtension: () => Effect.die("unused"),
      installExtension: () => Effect.die("unused"),
      setExtensionEnabled: () => Effect.die("unused"),
      uninstallExtension: () => Effect.void,
      updateExtension: () => Effect.die("unused"),
      openPreview: () => Effect.die("unused"),
      openDownload: () => Effect.succeedNone,
      answerFileChooser: () => Effect.succeed(false),
      attachViewer: (input) =>
        Effect.sync(() => {
          attachments.push(input);
          return {
            output,
            setFrameCap: (width, height) => Queue.offer(caps, [width, height]).pipe(Effect.asVoid),
            input: (message) =>
              Effect.sync(() => {
                if (inputs.push(message) > mutations.length) delivered.resolve();
              }),
          };
        }),
    });
    const services = yield* Layer.build(
      HttpRouter.serve(
        routeLayer.pipe(
          Layer.provide(Layer.succeed(ServerBrowser.ServerBrowser, browser)),
          Layer.provide(platformLayer),
        ),
        { disableListenLog: true },
      ).pipe(Layer.provideMerge(NodeHttpServer.layerTest), Layer.provide(auth.layer)),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http/, "ws");
    const resource = `/api/preview-stream/ws?threadId=thread&tabId=tab&wsTicket=one-use-ticket${interactive ? "" : "&interactive=false"}`;
    const received = Promise.withResolvers<void>();
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => new WebSocket(`${origin}${resource}`)),
      (socket) => Effect.sync(() => socket.close()),
    );
    socket.binaryType = "arraybuffer";
    const viewports: unknown[] = [];
    const frames: Uint8Array[] = [];
    socket.addEventListener("error", () => received.reject(new Error("stream failed")));
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        viewports.push(JSON.parse(event.data));
        return;
      }
      const data = new Uint8Array(event.data as ArrayBuffer);
      // The empty message ahead of the first frame times the link; viewers only ack it.
      if (data.byteLength === 0) return socket.send(JSON.stringify({ type: "ack" }));
      frames.push(data);
      if (frames.length === 2) return received.resolve();
      for (const message of mutations) socket.send(JSON.stringify(message));
      socket.send("malformed input");
      socket.send(JSON.stringify({ type: "ack" }));
    });
    // The second frame waits for the ack that follows every mutation: a barrier without sleeps.
    yield* Effect.promise(() => received.promise);
    // Input is forked, so a viewer allowed to operate also waits for the last of it.
    if (canOperate) yield* Effect.promise(() => delivered.promise);
    expect(frames).toEqual([frame, frame]);
    expect(viewports).toEqual([
      { type: "frameCapSupported" },
      { type: "viewport", width: 1280, height: 800 },
    ]);
    socket.send(JSON.stringify({ type: "frameCap", maxWidth: 0, maxHeight: 1 }));
    socket.send(JSON.stringify({ type: "frameCap", maxWidth: 1600, maxHeight: 9000 }));
    expect(yield* Queue.take(caps)).toEqual([1600, 4320]);

    expect(inputs).toEqual(canOperate ? [...mutations, null] : []);
    expect(attachments).toEqual([
      {
        threadId: "thread",
        tabId: "tab",
        maxWidth: 1280,
        maxHeight: 800,
        quality: 70,
        canOperate,
      },
    ]);
    expect(auth.requests).toEqual([resource]);
  }),
);

it.effect("sends replies ahead of stale frames and only the newest frame after an ack", () =>
  Effect.gen(function* () {
    const output = yield* Queue.make<ServerBrowser.ServerBrowserViewerOutput>();
    const released: number[] = [];
    const invalidated = yield* Deferred.make<void>();
    const frame = (id: number): ServerBrowser.ServerBrowserViewerOutput => ({
      _tag: "frame",
      data: new Uint8Array([id]),
      ack: Effect.sync(() => {
        released.push(id);
        onRelease();
      }),
    });
    // Chromium acks are forked, so they can land after the viewer has the next message.
    let onRelease = () => {};
    const releasedCount = (count: number) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            onRelease = () => {
              if (released.length >= count) resolve();
            };
            onRelease();
          }),
      );
    const browser = ServerBrowser.ServerBrowser.of({
      clearProfile: () => Effect.void,
      profileReporter: Effect.succeed(() => Effect.void),
      listProfiles: Effect.succeed({ profiles: [], defaultProfileId: "default" }),
      listExtensions: () => Effect.succeed({ extensions: [] }),
      stageExtension: () => Effect.die("unused"),
      installExtension: () => Effect.die("unused"),
      setExtensionEnabled: () => Effect.die("unused"),
      uninstallExtension: () => Effect.void,
      updateExtension: () => Effect.die("unused"),
      openPreview: () => Effect.die("unused"),
      openDownload: () => Effect.succeedNone,
      answerFileChooser: () => Effect.succeed(false),
      attachViewer: () =>
        Effect.succeed({ output, setFrameCap: () => Effect.void, input: () => Effect.void }),
    });
    const services = yield* Layer.build(
      HttpRouter.serve(
        routeLayer.pipe(
          Layer.provide(Layer.succeed(ServerBrowser.ServerBrowser, browser)),
          Layer.provide(platformLayer),
        ),
        { disableListenLog: true },
      ).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(
          makeAuth([AuthOrchestrationReadScope], undefined, () => Deferred.await(invalidated))
            .layer,
        ),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http/, "ws");
    const received: Array<number | string> = [];
    let next = Promise.withResolvers<void>();
    const socket = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocket(
            `${origin}/api/preview-stream/ws?threadId=thread&tabId=tab&wsTicket=one-use-ticket`,
          ),
      ),
      (socket) => Effect.sync(() => socket.close()),
    );
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string" && (event.data as ArrayBuffer).byteLength === 0) return;
      if (event.data === '{"type":"frameCapSupported"}') return;
      received.push(
        typeof event.data === "string"
          ? JSON.parse(event.data).type
          : new Uint8Array(event.data as ArrayBuffer)[0]!,
      );
      next.resolve();
    });

    yield* Queue.offer(output, frame(1));
    yield* Effect.promise(() => next.promise);
    next = Promise.withResolvers();
    yield* Queue.offerAll(output, [
      frame(2),
      frame(3),
      frame(4),
      { _tag: "probe", x: 0, y: 0, editable: false },
    ]);
    yield* Effect.promise(() => next.promise);
    expect(received).toEqual([1, "probe"]);
    yield* releasedCount(2);
    expect(released).toEqual([2, 3]);

    // The first ack answers the empty message sent ahead of frame 1 and gives the link's
    // latency; the second answers frame 1, and only then is Chromium released for it.
    const ackProbeAndFrame = () => {
      socket.send(JSON.stringify({ type: "ack" }));
      socket.send(JSON.stringify({ type: "ack" }));
    };
    next = Promise.withResolvers();
    ackProbeAndFrame();
    yield* Effect.promise(() => next.promise);
    expect(received).toEqual([1, "probe", 4]);
    yield* releasedCount(3);
    expect(released).toEqual([2, 3, 1]);

    // Two frames in a row came back as fast as the empty message ahead of them, so the
    // link takes up to six frames unacked and Chromium is released as each is sent. The
    // frame waiting behind them is replaced by a newer one, never sent after it.
    ackProbeAndFrame();
    yield* releasedCount(4);
    const receivedCount = (count: number) =>
      Effect.promise(async () => {
        while (received.length < count) {
          next = Promise.withResolvers();
          await next.promise;
        }
      });
    yield* Queue.offerAll(output, [
      ...[5, 6, 7, 8, 9, 10, 11, 12].map(frame),
      { _tag: "probe", x: 0, y: 0, editable: false },
    ]);
    yield* receivedCount(10);
    expect(received).toEqual([1, "probe", 4, 5, 6, 7, 8, 9, 10, "probe"]);
    yield* releasedCount(11);
    expect(released).toEqual([2, 3, 1, 4, 5, 6, 7, 8, 9, 10, 11]);
    ackProbeAndFrame();
    yield* receivedCount(11);
    expect(received).toEqual([1, "probe", 4, 5, 6, 7, 8, 9, 10, "probe", 12]);

    const closed = new Promise<void>((resolve) =>
      socket.addEventListener("close", () => resolve(), { once: true }),
    );
    yield* Deferred.succeed(invalidated, undefined);
    yield* Effect.promise(() => closed);
  }),
);

it.effect.each([
  { scopes: [], error: undefined, status: 403 },
  { scopes: [AuthOrchestrationOperateScope], error: undefined, status: 403 },
  { scopes: [], error: new EnvironmentAuth.ServerAuthMissingCredentialError({}), status: 401 },
])("rejects unauthorized stream connections before attaching a viewer (%s)", (testCase) =>
  Effect.gen(function* () {
    const auth = makeAuth(testCase.scopes, testCase.error);
    let attachments = 0;
    const browser = ServerBrowser.ServerBrowser.of({
      clearProfile: () => Effect.void,
      profileReporter: Effect.succeed(() => Effect.void),
      listProfiles: Effect.succeed({ profiles: [], defaultProfileId: "default" }),
      listExtensions: () => Effect.succeed({ extensions: [] }),
      stageExtension: () => Effect.die("unused"),
      installExtension: () => Effect.die("unused"),
      setExtensionEnabled: () => Effect.die("unused"),
      uninstallExtension: () => Effect.void,
      updateExtension: () => Effect.die("unused"),
      openPreview: () => Effect.die("unused"),
      openDownload: () => Effect.succeedNone,
      answerFileChooser: () => Effect.succeed(false),
      attachViewer: () => {
        attachments++;
        return Effect.die("unauthorized viewer must not attach");
      },
    });
    const handler = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          routeLayer.pipe(
            Layer.provide(Layer.succeed(ServerBrowser.ServerBrowser, browser)),
            Layer.provide(platformLayer),
            Layer.provideMerge(auth.layer),
          ),
          { disableLogger: true },
        ),
      ),
      ({ dispose }) => Effect.promise(dispose),
    );
    const response = yield* Effect.promise(() =>
      handler.handler(
        new Request("http://cocode.test/api/preview-stream/ws?threadId=thread&tabId=tab", {
          headers: { upgrade: "websocket" },
        }),
      ),
    );
    expect(response.status).toBe(testCase.status);
    expect(attachments).toBe(0);
  }),
);

it.effect("serves a tab's download only to an authorized session", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = `${yield* fs.makeTempDirectoryScoped({ prefix: "cocode-download-" })}/file`;
    yield* fs.writeFileString(path, "report contents");
    const requests: Array<unknown> = [];
    const browser = ServerBrowser.ServerBrowser.of({
      clearProfile: () => Effect.void,
      profileReporter: Effect.succeed(() => Effect.void),
      listProfiles: Effect.succeed({ profiles: [], defaultProfileId: "default" }),
      listExtensions: () => Effect.succeed({ extensions: [] }),
      stageExtension: () => Effect.die("unused"),
      installExtension: () => Effect.die("unused"),
      setExtensionEnabled: () => Effect.die("unused"),
      uninstallExtension: () => Effect.void,
      updateExtension: () => Effect.die("unused"),
      openPreview: () => Effect.die("unused"),
      openDownload: (input) =>
        Effect.sync(() => {
          requests.push(input);
          return input.downloadId === "download-1"
            ? Option.some({ path, fileName: "Q3 report.csv" })
            : Option.none();
        }),
      answerFileChooser: () => Effect.succeed(false),
      attachViewer: () => Effect.die("unused"),
    });
    const serve = (scopes: ReadonlyArray<AuthEnvironmentScope>, url: string) =>
      Effect.gen(function* () {
        const handler = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              routeLayer.pipe(
                Layer.provide(Layer.succeed(ServerBrowser.ServerBrowser, browser)),
                Layer.provide(platformLayer),
                Layer.provideMerge(makeAuth(scopes, undefined).layer),
              ),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        );
        return yield* Effect.promise(() => handler.handler(new Request(url)));
      });
    const base = "http://cocode.test/api/preview-stream/download?threadId=thread&tabId=tab";
    const denied = yield* serve([], `${base}&id=download-1`);
    expect(denied.status).toBe(403);
    expect(requests).toEqual([]);
    const response = yield* serve([AuthOrchestrationReadScope], `${base}&id=download-1`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="Q3 report.csv"',
    );
    expect(yield* Effect.promise(() => response.text())).toBe("report contents");
    const missing = yield* serve([AuthOrchestrationReadScope], `${base}&id=other`);
    expect(missing.status).toBe(404);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("passes uploaded files to the page's open picker and needs operate scope", () =>
  Effect.gen(function* () {
    const answers: Array<{
      chooserId: string;
      files: Array<{ name: string; mimeType: string; text: string }>;
    }> = [];
    const browser = ServerBrowser.ServerBrowser.of({
      clearProfile: () => Effect.void,
      profileReporter: Effect.succeed(() => Effect.void),
      listProfiles: Effect.succeed({ profiles: [], defaultProfileId: "default" }),
      listExtensions: () => Effect.succeed({ extensions: [] }),
      stageExtension: () => Effect.die("unused"),
      installExtension: () => Effect.die("unused"),
      setExtensionEnabled: () => Effect.die("unused"),
      uninstallExtension: () => Effect.void,
      updateExtension: () => Effect.die("unused"),
      openPreview: () => Effect.die("unused"),
      openDownload: () => Effect.succeedNone,
      answerFileChooser: (input) =>
        Effect.sync(() => {
          answers.push({
            chooserId: input.chooserId,
            files: input.files.map((file) => ({
              name: file.name,
              mimeType: file.mimeType,
              text: file.buffer.toString(),
            })),
          });
          return input.chooserId === "chooser-1";
        }),
      attachViewer: () => Effect.die("unused"),
    });
    const upload = (
      scopes: ReadonlyArray<AuthEnvironmentScope>,
      chooser: string,
      files: ReadonlyArray<File> = [new File(["hello"], "notes.txt", { type: "text/plain" })],
    ) =>
      Effect.gen(function* () {
        const handler = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              routeLayer.pipe(
                Layer.provide(Layer.succeed(ServerBrowser.ServerBrowser, browser)),
                Layer.provide(platformLayer),
                Layer.provideMerge(makeAuth(scopes, undefined).layer),
              ),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        );
        const body = new FormData();
        for (const file of files) body.append("file", file);
        return yield* Effect.promise(() =>
          handler.handler(
            new Request(
              `http://cocode.test/api/preview-stream/upload?threadId=thread&tabId=tab&chooser=${chooser}`,
              { method: "POST", body },
            ),
          ),
        );
      });
    expect((yield* upload([AuthOrchestrationReadScope], "chooser-1")).status).toBe(403);
    expect(answers).toEqual([]);
    expect((yield* upload([AuthOrchestrationOperateScope], "chooser-1")).status).toBe(403);
    expect((yield* upload([AuthPreviewOperateScope], "chooser-1")).status).toBe(204);
    expect(
      (yield* upload([AuthPreviewOperateScope], "chooser-1", [
        new File(['{"ok":true}'], "config.json", { type: "application/json" }),
      ])).status,
    ).toBe(204);
    expect(answers).toEqual([
      {
        chooserId: "chooser-1",
        files: [{ name: "notes.txt", mimeType: "text/plain", text: "hello" }],
      },
      {
        chooserId: "chooser-1",
        files: [{ name: "config.json", mimeType: "application/json", text: '{"ok":true}' }],
      },
    ]);
    expect((yield* upload([AuthPreviewOperateScope], "stale")).status).toBe(409);
  }),
);

const decodeHostSetup = Schema.decodeUnknownEffect(Schema.fromJsonString(PreviewStreamHostSetup));

it.effect.each([
  {
    error: new PreviewBrowserHost.PreviewBrowserSandboxError({
      setupCommand: "sudo cocode browser setup",
    }),
    title: "tells viewers how to set up the sandbox",
    need: "sandbox",
  },
  {
    error: new PreviewBrowserHost.PreviewBrowserLibrariesError({
      setupCommand: "sudo cocode browser setup",
      libraries: ["libnss3.so"],
    }),
    title: "tells viewers how to install host libraries",
    need: "libraries",
  },
  {
    title: "[control:sync-fix-50651-wire] sends the full launch error before closing the stream",
    need: "unavailable",
    error: new PreviewBrowser.PreviewBrowserInstallError({ detail: "Missing files. ".repeat(15) }),
  },
])("$title", ({ error, need }) =>
  Effect.gen(function* () {
    const browser = ServerBrowser.ServerBrowser.of({
      clearProfile: () => Effect.void,
      profileReporter: Effect.succeed(() => Effect.void),
      listProfiles: Effect.succeed({ profiles: [], defaultProfileId: "default" }),
      listExtensions: () => Effect.succeed({ extensions: [] }),
      stageExtension: () => Effect.die("unused"),
      installExtension: () => Effect.die("unused"),
      setExtensionEnabled: () => Effect.die("unused"),
      uninstallExtension: () => Effect.void,
      updateExtension: () => Effect.die("unused"),
      openPreview: () => Effect.die("unused"),
      openDownload: () => Effect.succeedNone,
      answerFileChooser: () => Effect.succeed(false),
      attachViewer: () => Effect.fail(new ServerBrowser.ServerBrowserLaunchError({ cause: error })),
    });
    const services = yield* Layer.build(
      HttpRouter.serve(
        routeLayer.pipe(
          Layer.provide(Layer.succeed(ServerBrowser.ServerBrowser, browser)),
          Layer.provide(platformLayer),
        ),
        { disableListenLog: true },
      ).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(makeAuth([AuthOrchestrationReadScope]).layer),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http/, "ws");
    const messages: unknown[] = [];
    const closed = Promise.withResolvers<{ code: number; reason: string }>();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const socket = new WebSocket(
          `${origin}/api/preview-stream/ws?threadId=thread&tabId=tab&wsTicket=one-use-ticket`,
        );
        socket.addEventListener("message", (event) => messages.push(event.data));
        socket.addEventListener("error", () =>
          closed.resolve({ code: 1006, reason: "upgrade failed" }),
        );
        socket.addEventListener("close", (event) =>
          closed.resolve({ code: event.code, reason: event.reason }),
        );
        return socket;
      }),
      (socket) => Effect.sync(() => socket.close()),
    );
    const { code, reason } = yield* Effect.promise(() => closed.promise);
    if (need === "unavailable") {
      expect(messages).toEqual([JSON.stringify({ type: "unavailable", message: error.message })]);
      expect(code).toBe(PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE);
      expect(reason).toBe("CoCode's headless browser is not available.");
      return;
    }
    expect(code).toBe(PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE);
    expect(yield* decodeHostSetup(reason)).toEqual({
      need,
      command: "sudo cocode browser setup",
    });
  }),
);

it.effect(
  "[control:sync-fix-48490-viewer] keeps the latest paused image and releases each capture once per viewer",
  () =>
    Effect.gen(function* () {
      const acks: number[] = [];
      const frame = (
        id: number,
      ): Extract<ServerBrowser.ServerBrowserViewerOutput, { _tag: "frame" }> => ({
        _tag: "frame",
        data: new Uint8Array([id]),
        ack: Effect.sync(() => {
          acks.push(id);
        }),
      });
      const hidden = makePreviewFrameQueue(true);
      const visible = makePreviewFrameQueue(false);
      yield* hidden.offer(frame(1));
      yield* visible.offer(frame(2));
      expect(hidden.take(true)).toBeNull();
      const other = visible.take(true);
      expect(other?.data).toEqual(new Uint8Array([2]));
      if (other) yield* other.ack;
      yield* hidden.offer(frame(3));
      expect(acks).toEqual([1, 2, 3]);
      yield* hidden.setPaused(false);
      expect(hidden.take(false)).toBeNull();
      const resumed = hidden.take(true);
      expect(resumed?.data).toEqual(new Uint8Array([3]));
      if (resumed) yield* resumed.ack;
      expect(hidden.take(true)).toBeNull();
      yield* hidden.offer(frame(4));
      yield* hidden.offer(frame(5));
      yield* hidden.setPaused(true);
      yield* hidden.setPaused(true);
      expect(hidden.take(true)).toBeNull();
      yield* hidden.offer(frame(6));
      yield* hidden.setPaused(false);
      expect(hidden.take(true)?.data).toEqual(new Uint8Array([6]));
      expect(acks).toEqual([1, 2, 3, 4, 5, 6]);
    }),
);
