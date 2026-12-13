import { PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE } from "@cocode/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  answerPreviewFileChooser,
  type PreviewFilePrompt,
  createPreviewStreamClient,
  type PreviewStreamControl,
} from "./serverBrowserStream.ts";

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static current: FakeSocket;
  readyState = 1;
  binaryType = "";
  readonly sent: string[] = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.current = this;
  }
  send(value: string) {
    this.sent.push(value);
  }
  close() {
    this.readyState = 3;
  }
  message(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  control(value: PreviewStreamControl) {
    this.message(JSON.stringify({ type: "control", ...value }));
  }
}

const target = {
  access: {
    httpBase: "http://preview.test/api/preview-stream",
    wsBase: "ws://preview.test/api/preview-stream",
    query: {},
    credentials: true,
  },
  threadId: "thread",
  tabId: "tab",
  maxWidth: 800,
  maxHeight: 600,
};

it("[control:sync-fix-51341] keeps a rejected file prompt available and ignores late replies to older prompts", async () => {
  const chooser = { multiple: false, accept: ".csv", uploadUrl: "/files", credentials: false };
  const first = { chooser, busy: false };
  let prompt: PreviewFilePrompt = first;
  const update = (change: (current: PreviewFilePrompt) => PreviewFilePrompt) => {
    prompt = change(prompt);
  };
  const send = Promise.withResolvers<void>();
  const submission = answerPreviewFileChooser(prompt, update, () => send.promise);
  expect(prompt).toEqual({ chooser, busy: true });
  const duplicate = vi.fn(async () => {});
  await answerPreviewFileChooser(prompt, update, duplicate);
  expect(duplicate).not.toHaveBeenCalled();
  const failure = new Error("Too large");
  send.reject(failure);
  await expect(submission).rejects.toBe(failure);
  expect(prompt).toBe(first);
  await answerPreviewFileChooser(prompt, update, async () => {});
  expect(prompt).toBeNull();

  prompt = first;
  const pending = Promise.withResolvers<void>();
  const previous = answerPreviewFileChooser(prompt, update, () => pending.promise);
  const replacement = { chooser: { ...chooser, uploadUrl: "/next" }, busy: false };
  prompt = replacement;
  pending.resolve();
  await previous;
  expect(prompt).toBe(replacement);
});

describe("preview stream control", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
  afterEach(() => vi.unstubAllGlobals());
  it("[control:sync-fix-50651] reports why the browser cannot start and does not reconnect", () => {
    vi.useFakeTimers();
    try {
      const onUnavailable = vi.fn();
      const onUnauthorized = vi.fn();
      createPreviewStreamClient(target, {
        onFrame: vi.fn(),
        onControl: vi.fn(),
        onViewport: vi.fn(),
        onConnectedChange: vi.fn(),
        onUnauthorized,
        onUnavailable,
      });
      const socket = FakeSocket.current;
      const reason =
        "CoCode is installing its headless browser (unpacking). Try again in a minute.";
      socket.message(JSON.stringify({ type: "unavailable", message: reason }));
      socket.dispatchEvent(
        Object.assign(new Event("close"), {
          code: PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
          reason: "truncated",
        }),
      );
      vi.advanceTimersByTime(10_000);
      expect(onUnavailable).toHaveBeenCalledWith(reason);
      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(FakeSocket.current).toBe(socket);
    } finally {
      vi.useRealTimers();
    }
  });

  const connect = () => {
    const onFrame = vi.fn();
    const onControl = vi.fn();
    const client = createPreviewStreamClient(target, {
      onFrame,
      onControl,
      onViewport: vi.fn(),
      onConnectedChange: vi.fn(),
      onUnauthorized: vi.fn(),
    });
    return { client, socket: FakeSocket.current, onFrame, onControl };
  };
  const agent: PreviewStreamControl = {
    canOperate: true,
    controller: "agent",
    generation: 1,
    dialog: null,
  };

  it("[control:sync-fix-52822] updates the cap only after server confirmation", () => {
    vi.useFakeTimers();
    try {
      const { client, socket } = connect();
      socket.control(agent);
      expect(client.setFrameCap(1200, 900)).toBe(false);
      expect(socket.sent).toEqual([]);

      socket.message(JSON.stringify({ type: "frameCapSupported" }));
      expect(client.setFrameCap(1600, 1200)).toBe(true);
      expect(socket.sent).toEqual(['{"type":"frameCap","maxWidth":1600,"maxHeight":1200}']);
      expect(client.setFrameCap(1600, 1200)).toBe(true);
      expect(socket.sent).toHaveLength(1);

      socket.dispatchEvent(Object.assign(new Event("close"), { code: 1012 }));
      vi.advanceTimersByTime(500);
      const params = new URL(FakeSocket.current.url).searchParams;
      expect([params.get("maxWidth"), params.get("maxHeight")]).toEqual(["1600", "1200"]);
      expect(client.setFrameCap(1800, 1300)).toBe(false);
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps read-only frames flowing while refusing takeover and every mutation", () => {
    const { client, socket, onFrame } = connect();
    socket.control({ ...agent, canOperate: false });
    const frame = new ArrayBuffer(3);
    socket.message(frame);
    expect(onFrame).toHaveBeenCalledWith(frame);
    expect(client.send({ type: "takeControl" })).toBe(false);
    expect(client.send({ type: "resize", width: 390, height: 844 })).toBe(false);
    expect(client.send({ type: "reload" })).toBe(false);
    expect(socket.sent).toEqual(['{"type":"ack"}']);
    client.stop();
  });

  it("revokes input immediately on release and exposes pending dialog state", () => {
    const { client, socket, onControl } = connect();
    const owned = {
      ...agent,
      controller: "you" as const,
      dialog: { type: "prompt", message: "Name?", defaultValue: "initial" },
    };
    socket.control(owned);
    expect(onControl).toHaveBeenLastCalledWith(owned);
    expect(client.send({ type: "dialog", accept: true, promptText: "answer" })).toBe(true);
    expect(client.send({ type: "releaseControl" })).toBe(true);
    socket.control({ ...agent, generation: 2 });
    expect(client.send({ type: "text", text: "late input" })).toBe(false);
    expect(client.send({ type: "dialog", accept: false })).toBe(false);
    client.stop();
  });
  it("[control:sync-fix-48490-wire] negotiates pause separately from frame caps and acknowledges legacy frames", () => {
    const { client, socket, onFrame } = connect();
    const first = new ArrayBuffer(12);
    const second = new ArrayBuffer(14);
    const latest = new ArrayBuffer(16);
    socket.message(first);
    client.setPaused(true);
    socket.message(second);
    socket.message(latest);
    socket.message(new ArrayBuffer(0));
    expect(onFrame.mock.calls).toEqual([[first]]);
    expect(socket.sent).toEqual(Array(4).fill('{"type":"ack"}'));
    client.setPaused(false);
    expect(onFrame.mock.calls).toEqual([[first], [latest]]);
    socket.message('{"type":"pauseSupported"}');
    client.setPaused(true);
    client.setPaused(true);
    expect(client.setFrameCap(1200, 800)).toBe(false);
    socket.message('{"type":"frameCapSupported"}');
    expect(client.setFrameCap(1220, 800)).toBe(true);
    client.setPaused(false);
    expect(socket.sent.slice(4)).toEqual([
      '{"type":"pause"}',
      '{"type":"frameCap","maxWidth":1220,"maxHeight":800}',
      '{"type":"resume"}',
    ]);
    client.stop();
  });
  it("[control:sync-fix-48490-retry] discards a hidden frame on reconnect and rechecks server support", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, onFrame } = connect();
      socket.message('{"type":"pauseSupported"}');
      client.setPaused(true);
      socket.message(new ArrayBuffer(10));
      socket.dispatchEvent(Object.assign(new Event("close"), { code: 1012 }));
      vi.advanceTimersByTime(500);
      const fresh = FakeSocket.current;
      expect(fresh).not.toBe(socket);
      expect(new URL(fresh.url).searchParams.get("paused")).toBe("true");
      client.setPaused(false);
      fresh.dispatchEvent(new Event("open"));
      expect(fresh.sent).toEqual([]);
      expect(onFrame).not.toHaveBeenCalled();
      fresh.message('{"type":"pauseSupported"}');
      expect(fresh.sent).toEqual(['{"type":"resume"}']);
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });
  it("[control:sync-fix-48490-dialog-wire] drops a malformed dialog instance and preserves a legacy challenge", () => {
    const { socket, onControl, client } = connect();
    const dialog = { type: "prompt", message: "Prompt", defaultValue: "initial" };
    socket.message(
      JSON.stringify({ type: "control", ...agent, dialog: { ...dialog, dialogId: 24 } }),
    );
    socket.control({ ...agent, dialog });
    socket.control({ ...agent, dialog: { ...dialog, dialogId: "d" } });
    expect(onControl.mock.calls).toEqual([
      [{ ...agent, dialog }],
      [{ ...agent, dialog: { ...dialog, dialogId: "d" } }],
    ]);
    client.stop();
  });
});

describe("preview stream downloads", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
  afterEach(() => vi.unstubAllGlobals());

  it("offers a download at a URL carrying the stream's ticket", () => {
    const onDownload = vi.fn();
    createPreviewStreamClient(
      {
        ...target,
        access: { ...target.access, query: { wsTicket: "ticket" }, credentials: false },
      },
      {
        onFrame: vi.fn(),
        onDownload,
        onViewport: vi.fn(),
        onConnectedChange: vi.fn(),
        onUnauthorized: vi.fn(),
      },
    );
    FakeSocket.current.message(
      JSON.stringify({ type: "download", id: "d1", fileName: "a b.csv", sizeBytes: 3 }),
    );
    expect(onDownload).toHaveBeenCalledExactlyOnceWith({
      fileName: "a b.csv",
      sizeBytes: 3,
      url: "http://preview.test/api/preview-stream/download?threadId=thread&tabId=tab&id=d1&wsTicket=ticket",
    });
  });
});
