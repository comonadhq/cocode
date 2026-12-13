import { TerminalWriteInput } from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import { createTerminalInputWriter } from "./terminalInputWriter";

const isWriteInput = Schema.is(TerminalWriteInput);
const fitsWrite = (data: string) => isWriteInput({ threadId: "t", terminalId: "default", data });

/** A `send` whose calls stay pending until the test settles them. */
function heldSend() {
  type Framing = Pick<TerminalWriteInput, "bracketedPaste" | "plainWrite">;
  const sent: Array<{
    readonly chunk: string;
    readonly framing: Framing | undefined;
    readonly settle: (ok: boolean) => void;
  }> = [];
  const waiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  return {
    sent,
    chunks: () => sent.map(({ chunk }) => chunk),
    /** Resolves once `count` chunks have been sent. */
    sends: (count: number) =>
      new Promise<void>((resolve) => {
        if (sent.length >= count) resolve();
        else waiters.push({ count, resolve });
      }),
    send: (chunk: string, framing?: Framing) =>
      new Promise<boolean>((settle) => {
        sent.push({ chunk, framing, settle });
        for (const waiter of waiters) if (sent.length >= waiter.count) waiter.resolve();
      }),
  };
}

describe("createTerminalInputWriter", () => {
  const line = '  {"file":"src/日本語.ts","message":"Review 🧑🏽‍💻 café changes"},\n';
  const paste = (length: number) =>
    line.repeat(Math.ceil(length / line.length)).slice(0, length - 1) + "\n";

  it("delivers a bracketed paste over the limit as writes the server accepts", async () => {
    const data = `\x1b[200~${paste(100_000)}\x1b[201~`;
    const sent: string[] = [];
    await createTerminalInputWriter()(data, async (chunk) => {
      sent.push(chunk);
      return true;
    });

    expect(sent).toHaveLength(2);
    expect(sent.every(fitsWrite)).toBe(true);
    expect(sent.join("")).toBe(data);
  });

  it("sends one chunk per round trip and holds later input behind a split write", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    const [first, second] = [large.slice(0, 65_536), large.slice(65_536)];

    void write("a", send);
    const pasted = write(large, send);
    void write("b", send);
    void write("c", send);
    expect(chunks()).toEqual(["a"]);
    requirePresent(sent[0]).settle(true);
    await sends(2);
    expect(chunks()).toEqual(["a", first]);

    requirePresent(sent[1]).settle(true);
    await sends(3);
    expect(chunks()).toEqual(["a", first, second]);
    requirePresent(sent[2]).settle(true);
    await pasted;
    await sends(4);
    expect(chunks()).toEqual(["a", first, second, "b"]);
    requirePresent(sent[3]).settle(true);
    await sends(5);
    expect(chunks()).toEqual(["a", first, second, "b", "c"]);
  });

  it("dispatches small writes without waiting for acknowledgements and queues a paste behind them", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();
    const inputs = Array.from({ length: 32 }, (_, index) => `key-${index}`);
    const smallWrites = inputs.map((data) => write(data, send));
    expect(chunks()).toEqual(inputs);

    const large = "p".repeat(70_000);
    const pasted = write(large, send);
    const after = write("after", send);
    // Finishing newer sends first must not let queued input overtake the oldest write.
    for (let index = inputs.length - 1; index > 0; index--)
      requirePresent(sent[index]).settle(true);
    await Promise.all(smallWrites.slice(1));
    expect(sent).toHaveLength(32);
    requirePresent(sent[0]).settle(true);
    await sends(33);
    expect(requirePresent(sent[32]).chunk).toBe(large.slice(0, 65_536));
    requirePresent(sent[32]).settle(true);
    await sends(34);
    expect(requirePresent(sent[33]).chunk).toBe(large.slice(65_536));
    requirePresent(sent[33]).settle(true);
    await pasted;
    await sends(35);
    expect(requirePresent(sent[34]).chunk).toBe("after");
    requirePresent(sent[34]).settle(true);
    await after;
  });

  it("[control:sync-fix-51810] cancels a split write and queued Enter on raw and Kitty interrupts", async () => {
    for (const { control, bracketed } of [
      { control: "\x1b[99;5u", bracketed: false },
      { control: "\x1b[100:68;197:1;100u", bracketed: true },
      { control: "\x03", bracketed: false },
      { control: "\x04", bracketed: true },
    ]) {
      const write = createTerminalInputWriter();
      const { sent, chunks, sends, send } = heldSend();
      const text = "p".repeat(140_000);
      const large = bracketed ? `\x1b[200~${text}\x1b[201~` : text;
      const pasted = write(large, send);
      const enter = write("\r", send);
      const interrupt = write(control, send);
      const next = write("next", send);
      expect(chunks()).toEqual([large.slice(0, 65_536), control]);
      requirePresent(sent[1]).settle(true);
      await interrupt;
      requirePresent(sent[0]).settle(true);
      await sends(3);
      expect(sent[2]).toMatchObject(
        bracketed
          ? { chunk: "\x1b[201~", framing: { bracketedPaste: "abort" } }
          : { chunk: "", framing: { plainWrite: "abort" } },
      );
      requirePresent(sent[2]).settle(true);
      await Promise.all([pasted, enter]);
      await sends(4);
      expect(chunks().slice(3)).toEqual(["next"]);
      requirePresent(sent[3]).settle(true);
      await next;
    }
  });

  it("[control:sync-fix-51810-keys] queues Kitty repeats, releases and other modifiers after the paste", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();
    const large = "p".repeat(70_000);
    const pasted = write(large, send);
    const keys = "\x1b[99;5:2u\x1b[100;5:3u\x1b[99;6u";
    const keypress = write(keys, send);
    expect(chunks()).toEqual([large.slice(0, 65536)]);
    requirePresent(sent[0]).settle(true);
    await sends(2);
    requirePresent(sent[1]).settle(true);
    await pasted;
    await sends(3);
    expect(chunks()).toEqual([large.slice(0, 65536), large.slice(65536), keys]);
    requirePresent(sent[2]).settle(true);
    await keypress;
  });

  it("closes an interrupted bracketed paste before later input", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();
    const large = `\x1b[200~${"p".repeat(140_000)}\x1b[201~`;
    const pasted = write(large, send);
    const after = write("after", send);
    requirePresent(sent[0]).settle(true);
    await sends(2);
    requirePresent(sent[1]).settle(false);
    await sends(3);
    expect(chunks()).toEqual([large.slice(0, 65_536), large.slice(65_536, 131_072), "\x1b[201~"]);
    requirePresent(sent[2]).settle(false);
    await pasted;
    await sends(4);
    expect(requirePresent(sent[3]).chunk).toBe("\x1b[201~");
    requirePresent(sent[3]).settle(true);
    await sends(5);
    expect(requirePresent(sent[4]).chunk).toBe("after");
    requirePresent(sent[4]).settle(true);
    await after;
  });

  it("drops the rest of a split write after a failed chunk and keeps later input", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();

    const pasted = write("q".repeat(140_000), send);
    void write("next", send);
    requirePresent(sent[0]).settle(false);
    await sends(2);
    sent[1]!.settle(true);
    await pasted;
    await sends(3);

    expect(chunks()).toEqual(["q".repeat(65_536), "", "next"]);
    expect(sent.map(({ framing }) => framing)).toEqual([
      { plainWrite: "start" },
      { plainWrite: "abort" },
      undefined,
    ]);
  });
  it("[control:sync-fix-48490-write] reports an interrupted split write once a chunk was dispatched", async () => {
    const write = createTerminalInputWriter();
    const { sent, send } = heldSend();
    const interrupted = vi.fn();
    const recover = vi.fn(async () => true);

    void write("first", send);
    const unstarted = write("p".repeat(70_000), async () => "not-dispatched", recover, interrupted);
    requirePresent(sent[0]).settle(true);
    await unstarted;
    expect(interrupted).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();

    let chunkIndex = 0;
    const partial = write(
      "q".repeat(70_000),
      async () => (chunkIndex++ === 0 ? true : "not-dispatched"),
      recover,
      interrupted,
    );
    await partial;
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledWith(false);
  });
});
