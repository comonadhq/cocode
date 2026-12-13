import { expect, it } from "vite-plus/test";

import { notebookStreamText } from "./notebookOutput.ts";

it.each([
  ["10%\b\b\b20%\b\b\b30%", "30%"],
  ["10%\u001b[3D20%", "20%"],
  ["Processing…\r\u001b[2KDone", "Done"],
  ["Status: waiting\r\u001b[9G\u001b[Kdone", "Status: done"],
  ["Status: waiting\u001b[7D\u001b[Kdone", "Status: done"],
  ["Status: waiting\u001b[1;9f\u001b[Kdone", "Status: done"],
  ["\u009b31mStatus: waiting\r\u009b9G\u009bKdone", "Status: done"],
  ["HELLO\u001b[s\u001b[1G\u001b[KX\u001b[u!", "X    !"],
  ["def\u001b[F\u001b[Kdone", "done"],
  ["A\u001b[31ḿ\u001b[K", "Á"],
  ["界界界\rABC\rX\u001b[KDone", "XDone"],
  ["界界界\rABC\rX\u001b[1K!", " !C 界"],
  ["keep\u001b]0;\u009b2K\u0007end", "keepend"],
  ["keep\u001b]0;\u001b[2K\u0007end", "    end"],
  ["界".repeat(8_000) + "\rX".repeat(5_000) + "\r\u001b[2KDone", "Done"],
  ["á".repeat(110_000) + "\u001b[K".repeat(110_000) + "\r\u001b[2KDone", "Done"],
  [
    "a".repeat(1_000_000) + "\u001b[1K".repeat(1_000_000) + "\r" + "a".repeat(1_000_000),
    "a".repeat(1_000_000),
  ],
  ["a" + "\u001b[999999C\u001b[2Kb\u001b[1G".repeat(100_000), "a" + "b".repeat(100_000)],
])("[control:sync-fix-51914] replays horizontal notebook edits (%#)", (input, expected) => {
  expect(notebookStreamText(input)).toBe(expected);
});

it("bounds cursor padding across many short notebook lines", () => {
  const input = "\u001b[999999999C\u001b[Kb\n\u009b999999999G\u009bKc\n".repeat(200);
  const output = notebookStreamText(input);
  expect(output.length).toBeLessThanOrEqual(input.length + 400);
  expect(
    output
      .trim()
      .split("\n")
      .map((line) => line.trimStart()),
  ).toEqual(Array.from({ length: 200 }, () => ["b", "c"]).flat());
});

it("[control:sync-fix-52494] removes character set and cursor escapes in saved output", () => {
  expect(notebookStreamText("\u001b[1mbold\u001b(B\u001b[m text\n")).toBe("bold text\n");
  expect(notebookStreamText("\u001b8\ra\n")).toBe("a\n");
});
