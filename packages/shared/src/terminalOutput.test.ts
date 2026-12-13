import { describe, expect, it } from "vite-plus/test";

import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  normalizeTerminalOutput,
  TERMINAL_PALETTES,
  terminalOutputCollapseRedraws,
  terminalOutputPlainText,
  terminalOutputResumeText,
  terminalOutputReplayLineEdits,
  terminalOutputSpans,
  type TerminalOutputState,
} from "./terminalOutput.ts";

function feed(chunks: ReadonlyArray<string>, maxChars?: number): TerminalOutputState {
  return chunks.reduce(
    (state, chunk) => appendTerminalOutput(state, chunk, maxChars),
    EMPTY_TERMINAL_OUTPUT,
  );
}

describe("terminalOutputCollapseRedraws", () => {
  it.each([
    ["12345\r进度", "进度5"],
    ["a界b\rXY", "XY b"],
    ["e\u0301a\rZ", "Za"],
  ])("uses terminal columns for a saved redraw: %j", (input, expected) => {
    expect(terminalOutputCollapseRedraws(input)).toBe(expected);
  });
});

it("[control:sync-tear-terminal] preserves the accent on the previous cell in saved output", () => {
  expect(terminalOutputReplayLineEdits("e\u001b[K\u0301X\u001b[2GY")).toBe("e\u0301Y");
  expect(terminalOutputReplayLineEdits("e\u001b[K\u0301X\rA")).toBe("AX");
});

describe("appendTerminalOutput", () => {
  it("keeps only the latest frame of a carriage-return progress bar", () => {
    expect(feed(["[1/3]", "\r[2/3]", "\r[3/3] done\nnext"]).text).toBe("[3/3] done\nnext");
  });

  it.each([
    ["wide character overwritten at its first cell", "😀\u001b[1Gx", "x "],
    ["wide character overwritten at its last cell", "界a\u001b[2GZ", " Za"],
    ["wide character followed by a cursor step", "界a\u001b[3GZ", "界Z"],
    ["narrow character encoded as a surrogate pair", "𐐀a\u001b[2GZ", "𐐀Z"],
    ["base and combining mark kept together", "e\u0301a\u001b[2GZ", "e\u0301Z"],
    ["styled combining mark erased with its base", "e\u001b[31m\u0301a\rZ", "Za"],
    ["carriage return over a wide cell", "a界b\rXY", "XY b"],
    ["combining mark after erasure to the right", "e\u001b[K\u0301X\u001b[2GY", "e\u0301Y"],
    ["erase through the right half", "界a\u001b[2G\u001b[K", " "],
    ["erase through the left half", "界a\u001b[1G\u001b[1K", "  a"],
  ])("uses terminal columns for a %s", (_description, input, expected) => {
    expect(terminalOutputPlainText(feed([input]).text)).toBe(expected);
    for (let cut = 1; cut < input.length; cut += 1) {
      const prefix = feed([input.slice(0, cut)]);
      const suffix = input.slice(cut);
      expect(terminalOutputPlainText(appendTerminalOutput(prefix, suffix).text)).toBe(expected);
      expect(terminalOutputPlainText(feed([terminalOutputResumeText(prefix), suffix]).text)).toBe(
        expected,
      );
    }
  });

  it("[control:int-terminal-unicode-cell] preserves both ANSI spans when overwriting after a wide character", () => {
    const state = feed(["\u001b[31m界", "\u001b[32ma", "\u001b[3GZ"]);
    expect(terminalOutputSpans(state.text, TERMINAL_PALETTES.dark)).toEqual([
      { text: "界", style: { color: TERMINAL_PALETTES.dark[1] } },
      { text: "Z", style: { color: TERMINAL_PALETTES.dark[2] } },
    ]);
  });

  it("redraws several lines in place when the cursor moves up", () => {
    const frames = [
      "layer a: 10%\nlayer b: 10%\n",
      "\u001b[2A\u001b[2Klayer a: 60%\n\u001b[2Klayer b: 40%\n",
      "\u001b[2A\u001b[2Klayer a: done\n\u001b[2Klayer b: done\n",
    ];
    expect(feed(frames).text).toBe("layer a: done\nlayer b: done\n");
  });

  it("treats CRLF as one newline even when the pair is split across chunks", () => {
    const state = feed(["one\r", "\ntwo\r\n"]);
    expect(state.text).toBe("one\ntwo\n");
    expect(state.pending).toBe("");
  });

  it("[control:sync-fix-53425] breaks a line on vertical tab and form feed", () => {
    expect(feed(["one\u000btwo\u000cthree"]).text).toBe("one\ntwo\nthree");
    expect(feed(["a\u001b[3\u000c1mb"]).text).toBe("a\n\u001b[0;31mb\u001b[0m");
  });

  it("holds an escape sequence split across chunks until it finishes", () => {
    const first = appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, "red: \u001b[3");
    expect(first.text).toBe("red: ");
    expect(feed(["red: \u001b[3", "1mR\u001b[0m"]).text).toBe("red: \u001b[0;31mR\u001b[0m");
    expect(
      terminalOutputSpans(feed(["\u001b[38:2::12:", "34:56mR"]).text, TERMINAL_PALETTES.dark),
    ).toEqual([{ text: "R", style: { color: "rgb(12,34,56)" } }]);
  });

  it("keeps a bounded tail that starts on a fresh line", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `line ${index}`).join("\n");
    const state = feed([lines], 1_000);
    expect(state.truncated).toBe(true);
    expect(state.text.length).toBeLessThanOrEqual(1_000);
    expect(state.text.startsWith("line ")).toBe(true);
    expect(state.text.endsWith("line 1999")).toBe(true);
    expect(feed(["abcdefgh\nij\nklmnop"], 8).text).toBe("klmnop");
    expect(feed(["abcdefgh\nijk\nlmnop"], 8).text).toBe("jk\nlmnop");
  });

  it("stays bounded across many appends of huge output, including one endless line", () => {
    let state = EMPTY_TERMINAL_OUTPUT;
    for (let index = 0; index < 5_000; index += 1) {
      state = appendTerminalOutput(state, "y\n".repeat(200), 4_096);
    }
    expect(state.text.length).toBeLessThanOrEqual(4_096);
    expect(state.truncated).toBe(true);
    for (let index = 0; index < 1_000; index += 1) {
      state = appendTerminalOutput(state, ".".repeat(100), 4_096);
    }
    expect(state.text.length).toBeLessThanOrEqual(4_096);
    expect(state.text.endsWith(".")).toBe(true);
  });

  it("keeps Unicode tails complete and restores saved columns after trimming", () => {
    const source = feed(["界界e\u0301\u001b7ab"], 4);
    expect(source.text).toBe("e\u0301ab");
    expect(source.screen.col).toBe(3);
    expect(source.screen.saved?.col).toBe(1);
    expect(appendTerminalOutput(source, "\u001b8Z", 4).text).toBe("e\u0301Zb");
    expect(feed([terminalOutputResumeText(source), "\u001b8Z"], 4).text).toBe("e\u0301Zb");
    expect(feed(["𐐀a"], 2).text).toBe("a");
    expect(feed(["e\u0301ab"], 3).text).toBe("ab");

    const wide = feed(["界".repeat(40_000), "\u001b7"]);
    expect(wide.screen.col).toBe(80_000);
    expect(feed([terminalOutputResumeText(wide)]).screen.saved?.col).toBe(80_000);
  });

  it("hides a long string sequence's payload however it is split into chunks", () => {
    const input = `a\u001b]0;${"t".repeat(100)}\u0007b`;
    expect(feed([input]).text).toBe("ab");
    expect(feed(["a\u001b]0;", "t".repeat(100), "\u0007b"]).text).toBe("ab");
    expect(feed([`a\u001b]0;${"t".repeat(80)}`, "\u001b", "\\b"]).text).toBe("ab");
  });

  it("drops an escape sequence that never terminates and resumes after it", () => {
    expect(feed(["ok\u001b]", "x".repeat(200), "\nafter"]).text).toBe("ok\nafter");
    expect(feed(["ok\u001b]0;title\u001b", "\u001b[31mred"]).text).toBe(
      "ok\u001b[0;31mred\u001b[0m",
    );
    for (const input of ["a\u001b[1;\u001b[32mb\u001b[0m", "a\u001b[\u001b[32mb"]) {
      expect(normalizeTerminalOutput(input).text).toBe("a\u001b[0;32mb\u001b[0m");
      for (let cut = 1; cut < input.length; cut += 1) {
        expect(feed([input.slice(0, cut), input.slice(cut)]).text).toBe("a\u001b[0;32mb\u001b[0m");
      }
    }
  });
});

describe("appendTerminalOutput edge cases from review", () => {
  const boldRed = { color: TERMINAL_PALETTES.dark[1], fontWeight: "600" } as const;

  it("keeps the whole window within the tail when every line is long", () => {
    const long = `${"x".repeat(900)}\n`;
    const state = feed([long.repeat(64)], 4_096);
    const windowChars = state.screen.lines.reduce(
      (total, line) => total + line.reduce((sum, run) => sum + run.text.length, 0),
      0,
    );
    expect(windowChars).toBeLessThanOrEqual(4_096);
    expect(state.text.length).toBeLessThanOrEqual(4_096);
  });
});

describe("appendTerminalOutput under adversarial output", () => {
  it("drops escape sequences with intermediate bytes without printing their final byte", () => {
    for (const sequence of ["#8", "#6", "%G", " F", "-A", ".A", "(%5", "(B"]) {
      const input = `a\u001b${sequence}b`;
      expect(feed([input]).text).toBe("ab");
      for (let cut = 1; cut < input.length; cut += 1) {
        expect(feed([input.slice(0, cut), input.slice(cut)]).text).toBe("ab");
      }
    }
    for (const [interrupted, expected] of [
      ["a\u001b#\u001b[31mb", feed(["a\u001b[31mb"]).text],
      ["a\u001b#\n8b", "a\n8b"],
    ] as const) {
      for (let cut = 0; cut < interrupted.length; cut += 1) {
        expect(feed([interrupted.slice(0, cut), interrupted.slice(cut)]).text).toBe(expected);
      }
    }
  });

  it("gives the same result however the output is split into chunks", () => {
    const input =
      "abcdef\rX\u001b[31mred\u001b[0m\nnext line\r\u001b[2Kdone\n" +
      "\u001b[1;31mbold red\u001b[mplain\u001b[38:2::12:34:56mrgb\u001b[0m\n" +
      "\u001b[1;31mbold red again\u001b[mplain again\u001b[38:2::12:34:56mrgb again\u001b[0m";
    for (const maxChars of [3, 1_024]) {
      const whole = feed([input], maxChars).text;
      for (let cut = 1; cut < input.length; cut += 1) {
        expect(feed([input.slice(0, cut), input.slice(cut)], maxChars).text).toBe(whole);
      }
    }
    expect(feed(["abcdef", "\rX"], 3).text).toBe(feed(["abcdef\rX"], 3).text);
  });
});

describe("terminalOutputResumeText", () => {
  it("lets a viewer that starts from it apply later chunks exactly as the source does", () => {
    const chunks = [
      "a: 1%\nb: 1%\n",
      "\u001b[2A\u001b[2K\u001b[33ma: 5",
      "0%\u001b[0",
      "m\n\u001b[2Kb: 50%\n",
    ];
    const source = feed(chunks.slice(0, 3));
    const viewer = appendTerminalOutput(
      appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, terminalOutputResumeText(source)),
      chunks[3]!,
    );
    expect(viewer.text).toBe(feed(chunks).text);
    expect(terminalOutputPlainText(viewer.text)).toBe("a: 50%\nb: 50%\n");
  });
});

describe("terminalOutputResumeText with a saved cursor or trimmed output", () => {
  it("restores a cursor saved before the resync", () => {
    const source = feed(["abc\u001b7def"]);
    const viewer = appendTerminalOutput(
      appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, terminalOutputResumeText(source)),
      "\u001b8X",
    );
    expect(viewer.text).toBe("abcXef");
  });

  it("stays on the right line when early output was trimmed away", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
    const source = feed([lines, "\u001b[1A\rLINE"], 120);
    const viewer = appendTerminalOutput(
      appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, terminalOutputResumeText(source), 120),
      " edited",
      120,
    );
    expect(viewer.text).toBe(appendTerminalOutput(source, " edited", 120).text);
  });
});

describe("terminalOutputSpans", () => {
  it("collapses the rest into plain text past the span limit", () => {
    const text = normalizeTerminalOutput("\u001b[31mx\u001b[32my".repeat(50)).text;
    const spans = terminalOutputSpans(text, TERMINAL_PALETTES.light, 10);
    expect(spans.length).toBe(11);
    expect(spans.at(-1)?.style).toBeNull();
    expect(spans.map((span) => span.text).join("")).toBe("xy".repeat(50));
  });
});
