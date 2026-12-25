import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeEvents from "node:events";
import * as NodeNet from "node:net";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MessageId, RuntimeRequestId, ThreadId, TurnItemId } from "@cocode/contracts/baseSchemas";
import type { StoredThreadAttachmentKey } from "@cocode/contracts/chatAttachment";
import * as HostProcess from "@cocode/shared/HostProcess";
import { readImageDimensions } from "@cocode/shared/imageDimensions";
import { withoutAttachments } from "@cocode/shared/threadAttachments";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeDynamicToolItem,
  makeMessage,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import {
  blackOneBitPng,
  picture,
  nearestPaletteColorAt,
  plainPicture,
  visibleColors,
} from "../../testkit/pictures.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AttachmentPreview from "./AttachmentPreview.ts";

const layerStores = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  NodeServices.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const layerTest = AttachmentPreview.layer.pipe(Layer.provideMerge(layerStores));

const threadId = ThreadId.make("thread-previews");
const shotAt = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const shotKey = (itemId: string, index = 0) => `tool-image:${index}:${itemId}` as const;
const makeShot = (itemId: string, count = 1) =>
  makeDynamicToolItem(threadId, TurnItemId.make(itemId), shotAt, {
    output: {
      content: Array.from({ length: count }, (_, index) => ({
        type: "image",
        mimeType: "image/png",
        data: Buffer.from(`picture ${index}`).toString("base64"),
      })),
    },
  });

const saveShots = Effect.fn("saveShots")(function* (...shots: ReturnType<typeof makeShot>[]) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* projections.apply(threadCreatedEvent("event:thread", makeThread(threadId, shotAt)));
  for (const shot of shots) {
    yield* projections.apply(turnItemUpdatedEvent(`event:${shot.id}`, shot));
  }
});

const removeShot = Effect.fn("removeShot")(function* (
  shot: ReturnType<typeof makeShot>,
  key: StoredThreadAttachmentKey,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const emptied = withoutAttachments(shot, new Set([key]));
  if ("role" in emptied) return yield* Effect.die("A tool item stays a tool item.");
  yield* projections.apply(turnItemUpdatedEvent(`event:${shot.id}:removed`, emptied));
});

const previewOf = Effect.fn("previewOf")(function* (
  key: StoredThreadAttachmentKey,
  read: Effect.Effect<Uint8Array>,
) {
  const previews = yield* AttachmentPreview.AttachmentPreview;
  return yield* previews.previewAttachment({
    threadId,
    key,
    original: { revision: "first", read },
  });
});

const preview = (key: StoredThreadAttachmentKey, original: Uint8Array) =>
  previewOf(key, Effect.succeed(original));

const storedKeys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly entry_key: string }>`
    SELECT entry_key FROM thread_attachment_previews ORDER BY entry_key
  `;
  return rows.map((row) => row.entry_key);
});

const HOLD_EACH_MESSAGE = `
import * as net from "node:net";
const on = process.on.bind(process);
process.on = (event, listener) => {
  if (event !== "message") return on(event, listener);
  const socket = net.connect(Number(process.env.DECODER_GATE_PORT), "127.0.0.1");
  let held;
  socket.on("data", (verdict) => {
    if (String(verdict) === "crash") process.exit(1);
    if (String(verdict) === "hang") for (;;);
    listener(held);
  });
  return on("message", (message) => {
    held = message;
    socket.write(String(process.pid));
  });
};
`;

interface HeldPicture {
  readonly processId: number;
  readonly answer: (verdict: "decode" | "hang" | "crash") => Effect.Effect<void>;
  readonly processEnded: Effect.Effect<void>;
}

const makeDecoderGate = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-decoder-gate-" });
  const hook = path.join(directory, "hold.mjs");
  yield* fs.writeFileString(hook, HOLD_EACH_MESSAGE);
  const held = yield* Queue.unbounded<HeldPicture>();
  const endedProcesses = new Map<unknown, Deferred.Deferred<void>>();
  const watchProcess = (message: unknown) => {
    if (!Predicate.isObject(message)) return;
    const child = message.process;
    if (!(child instanceof NodeEvents.EventEmitter)) return;
    const ended = Deferred.makeUnsafe<void>();
    child.once("spawn", () => "pid" in child && endedProcesses.set(child.pid, ended));
    child.once("close", () => Deferred.doneUnsafe(ended, Effect.void));
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => NodeDiagnosticsChannel.subscribe("child_process", watchProcess)),
    () => Effect.sync(() => NodeDiagnosticsChannel.unsubscribe("child_process", watchProcess)),
  );
  const server = NodeNet.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (data) => {
      const processId = Number(String(data));
      const ended = endedProcesses.get(processId);
      if (ended === undefined) throw new Error("The gate knows each decoder process.");
      Queue.offerUnsafe(held, {
        processId,
        answer: (verdict) => Effect.sync(() => socket.write(verdict)),
        processEnded: Deferred.await(ended),
      });
    });
  });
  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () => Effect.sync(() => server.close()),
  );
  const address = server.address();
  if (address === null || typeof address === "string") {
    return yield* Effect.die("The gate listens on a port.");
  }
  const environment = yield* HostProcess.Environment;
  return {
    held: Queue.take(held),
    layer: Layer.fresh(AttachmentPreview.layer).pipe(
      Layer.provide(
        Layer.succeed(HostProcess.Environment, {
          ...environment,
          DECODER_GATE_PORT: String(address.port),
          NODE_OPTIONS: `--import=${NodeURL.pathToFileURL(hook).href}`,
        }),
      ),
    ),
  };
});

it.effect("stores one small picture and gives it back without a new decode", () =>
  Effect.gen(function* () {
    yield* saveShots(makeShot("opaque"), makeShot("glass"));
    const opaque = yield* preview(shotKey("opaque"), plainPicture(1_200, 600, "red"));
    const glass = yield* preview(shotKey("glass"), plainPicture(300, 700, "glass"));
    if (opaque._tag !== "Preview" || glass._tag !== "Preview") {
      return yield* Effect.die("Both pictures have a preview.");
    }
    expect(opaque.mimeType).toBe("image/jpeg");
    expect(readImageDimensions(opaque.bytes)).toEqual({ width: 480, height: 240 });
    expect(nearestPaletteColorAt(opaque.bytes, 100, 100)).toBe("red");
    expect(glass.mimeType).toBe("image/webp");
    expect(readImageDimensions(glass.bytes)).toEqual({ width: 206, height: 480 });
    expect(nearestPaletteColorAt(glass.bytes, 100, 100)).toBe("glass");

    expect(yield* preview(shotKey("opaque"), new Uint8Array())).toEqual(opaque);
    expect(yield* storedKeys).toEqual([shotKey("glass"), shotKey("opaque")]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "previews a picture only for the thread that holds it, also in the answer to a question",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const file = (id: string, type: "image" | "file") =>
        ({ type, id, name: `${id}.png`, mimeType: "image/png", sizeBytes: 3 }) as const;
      yield* saveShots(makeShot("shot"));
      yield* projections.apply(
        messageUpdatedEvent(
          "event:sent",
          makeMessage(threadId, MessageId.make("sent"), shotAt, {
            role: "user",
            attachments: [file("sent-picture", "image"), file("sent-document", "file")],
          }),
        ),
      );
      yield* projections.apply(
        turnItemUpdatedEvent(
          "event:answer",
          makeTurnItem(threadId, TurnItemId.make("answer"), shotAt, {
            type: "user_input_request",
            requestId: RuntimeRequestId.make("request"),
            questions: [],
            questionAnswer: {
              requestId: "request",
              answers: {},
              attachmentsByQuestionId: { which: [file("answer-picture", "image")] },
            },
          }),
        ),
      );
      const picture = plainPicture(600, 600, "red");
      const keys = [
        "attachment:answer-picture",
        "attachment:sent-picture",
        shotKey("shot"),
      ] as const;
      const previews = yield* AttachmentPreview.AttachmentPreview;
      for (const key of keys) {
        expect(yield* preview(key, picture)).toMatchObject({ _tag: "Preview" });
        expect(
          yield* previews.previewAttachment({
            threadId: ThreadId.make("thread-other"),
            key,
            original: { revision: "first", read: Effect.succeed(picture) },
          }),
        ).toEqual({ _tag: "NotFound" });
      }
      expect(yield* preview("attachment:sent-document", picture)).toEqual({ _tag: "NotFound" });
      expect(yield* preview("attachment:picture", picture)).toEqual({ _tag: "NotFound" });
      expect(yield* storedKeys).toEqual(keys);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the color of an edge beside transparent pixels", () =>
  Effect.gen(function* () {
    yield* saveShots(makeShot("stripes"));
    const stripes = picture(960, 480, (x) => (x % 6 < 3 ? "white" : "clear")).get_bytes();
    const made = yield* preview(shotKey("stripes"), stripes);
    if (made._tag !== "Preview") return yield* Effect.die("The stripes have a preview.");
    expect(made.mimeType).toBe("image/webp");
    expect(visibleColors(made.bytes)).toEqual(["255,255,255"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("puts a transparent picture with a lot of detail on gray, to keep it small", () =>
  Effect.gen(function* () {
    yield* saveShots(makeShot("window"));
    const speckles = ["red", "green", "blue", "white"] as const;
    const isShadow = (x: number, y: number) => Math.min(x, y, 479 - x, 479 - y) < 40;
    const window = picture(480, 480, (x, y) =>
      isShadow(x, y) ? "clear" : (speckles[(x * x * 7 + y * y * 13 + x * y) % 4] ?? "red"),
    ).get_bytes();
    const made = yield* preview(shotKey("window"), window);
    if (made._tag !== "Preview") return yield* Effect.die("The window has a preview.");
    expect(made.mimeType).toBe("image/jpeg");
    expect(readImageDimensions(made.bytes)).toEqual({ width: 480, height: 480 });
    expect(nearestPaletteColorAt(made.bytes, 10, 10)).toBe("gray");
  }).pipe(Effect.provide(layerTest)),
);

const withOrientation = (jpeg: Uint8Array, orientation: number) => {
  const exif = Buffer.concat([
    Buffer.from("Exif\0\0", "latin1"),
    Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01]),
    Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation]),
    Buffer.alloc(6),
  ]);
  return Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from([0xff, 0xe1, 0x00, exif.length + 2]),
    exif,
    jpeg.subarray(2),
  ]);
};

it.effect.each([
  { orientation: 1, size: [480, 320], corners: ["red", "green", "blue", "white"] },
  { orientation: 2, size: [480, 320], corners: ["green", "red", "white", "blue"] },
  { orientation: 3, size: [480, 320], corners: ["white", "blue", "green", "red"] },
  { orientation: 4, size: [480, 320], corners: ["blue", "white", "red", "green"] },
  { orientation: 5, size: [320, 480], corners: ["red", "blue", "green", "white"] },
  { orientation: 6, size: [320, 480], corners: ["blue", "red", "white", "green"] },
  { orientation: 7, size: [320, 480], corners: ["white", "green", "blue", "red"] },
  { orientation: 8, size: [320, 480], corners: ["green", "white", "red", "blue"] },
])("turns a phone photo with EXIF orientation $orientation upright", (photo) =>
  Effect.gen(function* () {
    yield* saveShots(makeShot("photo"));
    const stored = picture(960, 640, (x, y) =>
      y < 320 ? (x < 480 ? "red" : "green") : x < 480 ? "blue" : "white",
    ).get_bytes_jpeg(90);
    const made = yield* preview(shotKey("photo"), withOrientation(stored, photo.orientation));
    if (made._tag !== "Preview") return yield* Effect.die("The photo has a preview.");
    const [width = 0, height = 0] = photo.size;
    expect(readImageDimensions(made.bytes)).toEqual({ width, height });
    expect([
      nearestPaletteColorAt(made.bytes, 20, 20),
      nearestPaletteColorAt(made.bytes, width - 20, 20),
      nearestPaletteColorAt(made.bytes, 20, height - 20),
      nearestPaletteColorAt(made.bytes, width - 20, height - 20),
    ]).toEqual(photo.corners);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("makes no preview of a picture that it cannot or must not decode", () =>
  Effect.gen(function* () {
    const names = ["24-megapixels", "over-24-megapixels", "vector", "cut"];
    yield* saveShots(...names.map((name) => makeShot(name)));
    const whole = plainPicture(600, 600, "green");
    const vector = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="http://127.0.0.1/x.png"/></svg>',
    );
    expect(yield* preview(shotKey("24-megapixels"), blackOneBitPng(6_000, 4_000))).toMatchObject({
      _tag: "Preview",
    });
    expect(yield* preview(shotKey("over-24-megapixels"), blackOneBitPng(6_001, 4_000))).toEqual({
      _tag: "NoPreview",
    });
    expect(yield* preview(shotKey("vector"), vector)).toEqual({ _tag: "NoPreview" });
    expect(yield* preview(shotKey("cut"), whole.subarray(0, 200))).toEqual({ _tag: "NoPreview" });
    expect(yield* storedKeys).toEqual([shotKey("24-megapixels")]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("[control:attachments-preview-race] a delete during a decode leaves no preview", () =>
  Effect.gen(function* () {
    const gate = yield* makeDecoderGate;
    const deleted = makeShot("deleted");
    const sibling = makeShot("sibling", 2);
    yield* saveShots(deleted, sibling);
    const sendPicture = Effect.fn("sendPicture")(function* (id: string) {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sent = makeMessage(threadId, MessageId.make("sent"), shotAt, {
        role: "user",
        attachments: [{ type: "image", id, name: id, mimeType: "image/png", sizeBytes: 1 }],
      });
      yield* projections.apply(messageUpdatedEvent(`event:sent:${id}`, sent));
    });
    yield* sendPicture("one");
    yield* Effect.gen(function* () {
      const picture = plainPicture(600, 600, "red");
      const ask = preview(shotKey("deleted"), picture).pipe(Effect.forkChild);
      const ofDeleted = [yield* ask, yield* ask];
      const whileDeleted = yield* gate.held;
      yield* removeShot(deleted, shotKey("deleted"));
      yield* whileDeleted.answer("decode");
      const answers = yield* Effect.raceFirst(
        Effect.forEach(ofDeleted, Fiber.join),
        Effect.as(gate.held, "decoded again"),
      );
      expect(answers).toEqual([{ _tag: "NotFound" }, { _tag: "NotFound" }]);

      const ofSibling = yield* preview(shotKey("sibling", 1), picture).pipe(Effect.forkChild);
      const whileSiblingDeleted = yield* gate.held;
      yield* removeShot(sibling, shotKey("sibling", 0));
      yield* whileSiblingDeleted.answer("decode");
      expect(yield* Fiber.join(ofSibling)).toMatchObject({ _tag: "Preview" });

      const ofSwapped = yield* preview("attachment:one", picture).pipe(Effect.forkChild);
      const whileSwapped = yield* gate.held;
      yield* sendPicture("two");
      yield* whileSwapped.answer("decode");
      expect(yield* Fiber.join(ofSwapped)).toEqual({ _tag: "NotFound" });
      expect(yield* storedKeys).toEqual([]);
    }).pipe(Effect.provide(gate.layer));
  }).pipe(Effect.provide(layerStores)),
);

it.effect(
  "[control:attachments-preview-timeout] a decoder or a read that never returns does not block the next preview",
  () =>
    Effect.gen(function* () {
      const gate = yield* makeDecoderGate;
      const testEnds = yield* Deferred.make<Uint8Array>();
      const names = ["stuck-1", "stuck-2", "next", "unread-1", "unread-2", "last"];
      yield* saveShots(...names.map((name) => makeShot(name)));
      yield* Effect.gen(function* () {
        const picture = plainPicture(600, 600, "red");
        const stuck = yield* Effect.forEach(["stuck-1", "stuck-2"], (name) =>
          preview(shotKey(name), picture).pipe(Effect.forkChild),
        );
        for (const held of [yield* gate.held, yield* gate.held]) yield* held.answer("hang");
        const next = yield* preview(shotKey("next"), picture).pipe(Effect.forkChild);
        yield* TestClock.adjust("15 seconds");
        yield* (yield* gate.held).answer("decode");
        expect(yield* Fiber.join(next)).toMatchObject({ _tag: "Preview" });
        expect(yield* Effect.forEach(stuck, Fiber.join)).toEqual([
          { _tag: "NoPreview" },
          { _tag: "NoPreview" },
        ]);
        expect(yield* storedKeys).toEqual([shotKey("next")]);
        expect(yield* preview(shotKey("stuck-1"), picture)).toEqual({ _tag: "NoPreview" });

        const reads = yield* Queue.unbounded<void>();
        const stalledRead = Effect.uninterruptible(
          Effect.andThen(Queue.offer(reads, undefined), Deferred.await(testEnds)),
        );
        const unread = yield* Effect.forEach(["unread-1", "unread-2"], (name) =>
          previewOf(shotKey(name), stalledRead).pipe(Effect.forkChild),
        );
        yield* Queue.takeN(reads, 2);
        const last = yield* preview(shotKey("last"), picture).pipe(Effect.forkChild);
        yield* TestClock.adjust("15 seconds");
        yield* (yield* gate.held).answer("decode");
        expect(yield* Fiber.join(last)).toMatchObject({ _tag: "Preview" });
        expect(yield* Effect.forEach(unread, Fiber.join)).toEqual([
          { _tag: "NoPreview" },
          { _tag: "NoPreview" },
        ]);
      }).pipe(
        Effect.ensuring(Deferred.succeed(testEnds, new Uint8Array())),
        Effect.provide(gate.layer),
      );
    }).pipe(Effect.provide(layerStores)),
);

it.effect("decodes a picture once for all its clients, also when the first one leaves", () =>
  Effect.gen(function* () {
    const gate = yield* makeDecoderGate;
    yield* saveShots(makeShot("shared"));
    yield* Effect.gen(function* () {
      const ask = preview(shotKey("shared"), plainPicture(600, 600, "red")).pipe(Effect.forkChild);
      const leaves = yield* ask;
      const decoding = yield* gate.held;
      yield* Fiber.interrupt(leaves);
      const clients = [yield* ask, yield* ask];
      yield* decoding.answer("decode");
      const shown = yield* Effect.raceFirst(
        Effect.forEach(clients, Fiber.join),
        Effect.as(gate.held, "decoded again"),
      );
      expect(shown).toMatchObject([{ _tag: "Preview" }, { _tag: "Preview" }]);
    }).pipe(Effect.provide(gate.layer));
  }).pipe(Effect.provide(layerStores)),
);

it.effect("does not read a waiting picture that no client wants any more", () =>
  Effect.gen(function* () {
    const gate = yield* makeDecoderGate;
    const names = ["busy-1", "busy-2", "left-1", "left-2", "left-3", "visible"];
    yield* saveShots(...names.map((name) => makeShot(name)));
    yield* Effect.gen(function* () {
      const picture = plainPicture(600, 600, "red");
      const busy = yield* Effect.forEach(["busy-1", "busy-2"], (name) =>
        preview(shotKey(name), picture).pipe(Effect.forkChild),
      );
      const decoding = [yield* gate.held, yield* gate.held];
      const read: Array<string> = [];
      const left = yield* Effect.forEach(["left-1", "left-2", "left-3"], (name) =>
        previewOf(
          shotKey(name),
          Effect.sync(() => {
            read.push(name);
            return picture;
          }),
        ).pipe(Effect.forkChild({ startImmediately: true })),
      );
      yield* Fiber.interruptAll(left);
      const visible = yield* preview(shotKey("visible"), picture).pipe(Effect.forkChild);
      yield* Effect.forEach(decoding, ({ answer }) => answer("decode"));
      yield* gate.held.pipe(
        Effect.flatMap(({ answer }) => answer("decode")),
        Effect.forever,
        Effect.forkChild,
      );
      expect(yield* Fiber.join(visible)).toMatchObject({ _tag: "Preview" });
      expect(yield* Effect.forEach(busy, Fiber.join)).toMatchObject([
        { _tag: "Preview" },
        { _tag: "Preview" },
      ]);
      expect(read).toEqual([]);
    }).pipe(Effect.provide(gate.layer));
  }).pipe(Effect.provide(layerStores)),
);

it.effect("makes the next preview in a new process after one crashed, also while it was idle", () =>
  Effect.gen(function* () {
    const gate = yield* makeDecoderGate;
    yield* saveShots(makeShot("crashes"), makeShot("first"), makeShot("second"));
    yield* Effect.gen(function* () {
      const answerNext = Effect.fn(function* (name: string, verdict: "decode" | "crash") {
        const held = yield* gate.held.pipe(
          Effect.tap(({ answer }) => answer(verdict)),
          Effect.forkChild,
        );
        const made = yield* preview(shotKey(name), plainPicture(600, 600, "red"));
        return { made, held };
      });
      const crashed = yield* answerNext("crashes", "crash");
      expect(crashed.made).toEqual({ _tag: "NoPreview" });
      const first = yield* answerNext("first", "decode");
      expect(first.made).toMatchObject({ _tag: "Preview" });

      const idle = yield* Fiber.join(first.held);
      yield* idle.answer("crash");
      yield* idle.processEnded;
      const second = yield* answerNext("second", "decode");
      expect(second.made).toMatchObject({ _tag: "Preview" });
    }).pipe(Effect.provide(gate.layer));
  }).pipe(Effect.provide(layerStores)),
);

it.effect("uses one decoder process for a batch and ends it when it is idle", () =>
  Effect.gen(function* () {
    const gate = yield* makeDecoderGate;
    yield* saveShots(makeShot("first"), makeShot("second"));
    yield* Effect.gen(function* () {
      const processes = yield* Effect.forEach(["first", "second"], (name) =>
        Effect.gen(function* () {
          const made = yield* preview(shotKey(name), plainPicture(600, 600, "red")).pipe(
            Effect.forkChild,
          );
          const held = yield* gate.held;
          yield* held.answer("decode");
          expect(yield* Fiber.join(made)).toMatchObject({ _tag: "Preview" });
          return held;
        }),
      );
      expect(new Set(processes.map(({ processId }) => processId)).size).toBe(1);
      yield* TestClock.adjust("1 minute");
      yield* Effect.forEach(processes, ({ processEnded }) => processEnded);
    }).pipe(Effect.provide(gate.layer));
  }).pipe(Effect.provide(layerStores)),
);
