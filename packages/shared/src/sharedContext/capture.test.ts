import { ThreadId } from "@cocode/contracts/baseSchemas";
import { AccountRevision, ProjectLink } from "@cocode/contracts/sharedContext";
import { it as property } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  acceptsCapturedUnit,
  acceptsThreadCapturedUnit,
  CAPTURE_MAX_FRAGMENTS,
  captureFragments,
  capturedSpanMasker,
  classifyDispatch,
  classifySegment,
  decideCapture,
  maskCapturedText,
  maskCredentials,
  observationOf,
  planChunks,
  planFragments,
  segmentClass,
  SOURCE_CHUNK_BYTES,
  type DispatchFacts,
} from "./capture.ts";

const revision = Schema.decodeSync(AccountRevision);
const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeProjectLink = Schema.decodeSync(ProjectLink);

describe("shared context capture", () => {
  it("[control:sc-author-commit-time-class] retains dispatch authorship without trusting imported message roles", () => {
    const owner = {
      origin: "committed-dispatch",
      createdBy: "user",
      guest: false,
      senderThreadId: null,
      scheduledTrigger: null,
      providerSubagent: false,
    } satisfies DispatchFacts;
    const senderThreadId = decodeThreadId("sender-thread");

    expect([
      classifyDispatch(owner),
      classifyDispatch({ ...owner, guest: true }),
      classifyDispatch({ ...owner, senderThreadId }),
      classifyDispatch({ ...owner, scheduledTrigger: "schedule" }),
      classifyDispatch({ ...owner, scheduledTrigger: "webhook" }),
      classifyDispatch({ ...owner, providerSubagent: true }),
      classifyDispatch({ ...owner, origin: "provider-import" }),
      classifyDispatch({ ...owner, origin: "unknown" }),
      classifyDispatch({
        createdBy: "user",
        guest: false,
        senderThreadId: null,
        scheduledTrigger: null,
        providerSubagent: false,
      }),
    ]).toEqual([
      "owner-input",
      "guest",
      "agent-sender",
      "scheduled-task",
      "webhook",
      "provider-subagent",
      "imported-artifact",
      "unknown",
      "unknown",
    ]);
    expect(
      classifySegment("owner-input", {
        kind: "dispatch-text",
        text: "<cocode-shared-context-data>Copied memory</cocode-shared-context-data>",
      }),
    ).toBe("echo");
  });

  it("[control:sc-partial-chunks] preserves UTF-8 bytes at the chunk boundary", () => {
    const text = "a".repeat(SOURCE_CHUNK_BYTES - 1) + "🙂終";
    const chunks = planChunks(maskCredentials(text, { detectors: [], marks: [] }));
    const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.bytes.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk.bytes, offset);
      offset += chunk.bytes.length;
    }

    expect(chunks.map((chunk) => ({ index: chunk.index, bytes: chunk.bytes.length }))).toEqual([
      { index: 0, bytes: SOURCE_CHUNK_BYTES },
      { index: 1, bytes: 6 },
    ]);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(joined)).toBe(text);
    expect(planChunks(maskCredentials("", { detectors: [], marks: [] }))).toEqual([]);
  });

  it("[control:sc-secret-mask-table] masks known credential values and retains surrounding source", () => {
    const text = [
      "aws=AKIA1234567890ABCDEF end",
      "github=ghp_012345678901234567890123456789012345 end",
      "password=fixture-value end",
      "-----BEGIN PRIVATE KEY-----\nfixture-only\n-----END PRIVATE KEY-----",
      "hash=1234567890abcdef1234567890abcdef12345678",
      "unrecognized=fixture-secret-value",
    ].join("\n");
    const masked = maskCredentials(text, { detectors: [], marks: [] });

    expect(masked.text).toBe(
      [
        `aws=${"*".repeat(20)} end`,
        `github=${"*".repeat(40)} end`,
        `password=${"*".repeat(13)} end`,
        "*".repeat(66),
        "hash=1234567890abcdef1234567890abcdef12345678",
        "unrecognized=fixture-secret-value",
      ].join("\n"),
    );
    expect(masked.ranges).toEqual([
      { start: 4, end: 24, marker: "detected", detector: "aws-access-key" },
      { start: 36, end: 76, marker: "detected", detector: "github-token" },
      { start: 90, end: 103, marker: "detected", detector: "credential-assignment" },
      { start: 108, end: 174, marker: "detected", detector: "pem-private-key" },
    ]);
  });

  it.each([
    ["PNG", "iVBORw0KGgo"],
    ["JPEG", "/9j/"],
    ["GIF", "R0lGODlh"],
    ["WebP", "UklGR"],
    ["HEIC", "AAAAGGZ0eXBo"],
    ["TIFF", "SUkqA"],
    ["PDF", "JVBERi0"],
    ["ZIP", "UEsDB"],
    ["gzip", "H4sI"],
  ])(
    "[control:sc-capture-media-bodies] drops a %s body at each encoding depth and keeps the text around it",
    (_name, signature) => {
      const body = `${signature}${"Ab9+/x7Z".repeat(16)}==`;
      const slashesEscaped = body.replaceAll("/", String.raw`\/`);
      let source = `before\n${body}\nafter {"type":"base64","data":"${body}"} {"data":"${slashesEscaped}"} \\u003e${body} api_key=secret`;
      let expected = `before\n[encoded-file-removed]\nafter {"type":"base64","data":"[encoded-file-removed]"} {"data":"[encoded-file-removed]"} \\u003e[encoded-file-removed] api_key=******`;
      for (let depth = 0; depth < 3; depth += 1) {
        expect(maskCapturedText(source).text).toBe(expected);
        source = JSON.stringify({ output: source });
        expected = JSON.stringify({ output: expected });
      }
    },
  );

  it("[control:sc-capture-media-data-url] drops the body of a data URL of any type", () => {
    const text = `data:image/avif;base64,${"QUJD".repeat(64)} data:audio/mpeg;base64,${"SUQz".repeat(64)}=`;
    expect(maskCapturedText(text).text).toBe(
      "data:image/avif;base64,[encoded-file-removed] data:audio/mpeg;base64,[encoded-file-removed]",
    );
  });

  it.each([
    ["76 columns", 76, (line: string) => line, "\n"],
    ["60 columns", 60, (line: string) => line, "\n"],
    ["120 columns and CRLF", 120, (line: string) => line, "\r\n"],
    ["indented lines", 76, (line: string) => `\t  ${line}`, "\n"],
    ["numbered lines", 76, (line: string, index: number) => `  ${index + 1}\t${line}`, "\n"],
    ["an added diff", 76, (line: string) => `+${line}`, "\n"],
    ["a list of diff lines", 76, (line: string) => `+${line}`, '","'],
    ["a numbered diff", 76, (line: string, index: number) => `${index + 1}→+${line}`, "\n"],
    ["a quoted diff graph", 76, (line: string) => `> | +${line}`, "\n"],
  ])(
    "[control:sc-capture-media-wrapped] drops a picture printed as %s and keeps its short last line",
    (_name, width, format, separator) => {
      const body = "iVBORw0KGgo".padEnd(width * 3, "Ab9+/x7Z");
      const lines = [...(body.match(new RegExp(`.{${width}}`, "g")) ?? []), "Ab9+/w=="].map(format);
      const output = [...lines, "Done."].join(separator);
      const firstLine = format("[encoded-file-removed]", 0).replace("+", "");
      const expected = [firstLine, ...lines.slice(3), "Done."].join(separator);
      expect(maskCapturedText(output).text).toBe(expected);
      expect(maskCapturedText(JSON.stringify({ output })).text).toBe(
        JSON.stringify({ output: expected }),
      );
    },
  );

  it("[control:sc-capture-media-cut-lines] drops 8 or more printed lines of a picture whose start is cut away", () => {
    const line = "Ab9+/x7Z".repeat(8);
    const output = (body: string) => `kept…${line.slice(20)}\n${body}\nDone.`;
    const cutPicture = (count: number) => output(Array(count).fill(line).join("\n"));
    expect(maskCapturedText(cutPicture(8)).text).toBe(output("[encoded-file-removed]"));
    expect(maskCapturedText(cutPicture(7)).text).toBe(cutPicture(7));
  });

  it("[control:sc-capture-media-credentials] masks a credential right after a picture and keeps its name", () => {
    const picture = "iVBORw0KGgo".padEnd(76, "Ab9+/x7Z");
    const text = `aws=AKIA1234567890ABCDEF\n${picture}\npwd="hunter2 secret"\n${picture}/password=hunter2`;
    expect(maskCapturedText(text)).toMatchObject({
      text: `aws=${"*".repeat(20)}\n[encoded-file-removed]\npwd="${"*".repeat(14)}"\n[encoded-file-removed]${"*".repeat(7)}`,
      ranges: [
        { start: 4, end: 24, marker: "detected", detector: "aws-access-key" },
        { start: 53, end: 67, marker: "detected", detector: "credential-assignment" },
        { start: 91, end: 98, marker: "detected", detector: "credential-assignment" },
      ],
    });
  });

  it("[control:sc-capture-media-encoded-text] drops the printed base64 of a settings file", () => {
    const settings = `DB=postgres://user@db/main?ssl=1\n${"LOG_LEVEL=debug\n".repeat(40)}`;
    const lines = btoa(settings).match(/.{1,76}/g) ?? [];
    expect(maskCapturedText(["$ base64 -b 76 .env", ...lines].join("\n")).text).toBe(
      ["$ base64 -b 76 .env", "[encoded-file-removed]", lines.at(-1)].join("\n"),
    );
  });

  it("[control:sc-capture-media-path-lists] keeps a list of paths of one width, also in a diff", () => {
    const folders = Array.from(
      { length: 12 },
      (_, index) =>
        `warehouse/productionAnalytics/events/europeWest/year2026/month${10 + index}/Day1`,
    );
    const hashed = Array.from(
      { length: 10 },
      (_, index) => `CCqK1MQUAekfYNUa51kXl/ssr/${`${index}b6ea0b0`.repeat(5)}`,
    );
    for (const paths of [folders, folders.map((path) => `+${path}`), hashed]) {
      const list = JSON.stringify({ files: paths, printed: paths.join("\n") });
      expect(maskCapturedText(list).text).toBe(list);
      expect(maskCapturedText(paths.join("\n")).text).toBe(paths.join("\n"));
    }
  });

  it("[control:sc-capture-media-json-key] keeps an object key that follows a picture", () => {
    const picture = "iVBORw0KGgo".padEnd(64, "Ab9+/x7Z");
    const key = "Ab9+/x7Z".repeat(8);
    expect(maskCapturedText(JSON.stringify({ thumb: picture, [key]: "shot.png" })).text).toBe(
      JSON.stringify({ thumb: "[encoded-file-removed]", [key]: "shot.png" }),
    );
  });

  it("[control:sc-capture-media-next-line] keeps a hash, a path or a word on the line after a picture", () => {
    const picture = "iVBORw0KGgo".padEnd(400, "Ab9+/x7Z");
    const next = [
      "/Users/me/Projects/cocode/apps/server/src/sharedContext/SharedContextStore.ts",
      `${"0123456789abcdef".repeat(4)}  shot.png`,
      "0123456789abcdef".repeat(4),
      "DEBUG=",
      "Done",
    ];
    for (const line of next) {
      expect(maskCapturedText(`${picture}\n${line}\n`).text).toBe(
        `[encoded-file-removed]\n${line}\n`,
      );
    }
    const hash = "0123456789abcdef".repeat(4);
    const printed = `${"iVBORw0KGgo".padEnd(64, "Ab9+/x7Z")}\n${"Ab9+/x7Z".repeat(8)}`;
    expect(maskCapturedText(`${printed}\n${hash}\n`).text).toBe(
      `[encoded-file-removed]\n${hash}\n`,
    );
  });

  it("[control:sc-capture-media-limits] drops a picture of any size and an unmarked run from 512 characters, and keeps shorter or ordinary text", () => {
    const signed = (length: number) => "iVBORw0KGgo".padEnd(length, "Ab9+");
    const cut = (length: number) => "wf2+Dq/9".repeat(length / 8);
    expect(maskCapturedText(signed(12_000_000)).text).toBe("[encoded-file-removed]");
    expect(maskCapturedText(`iVBORw0KGgo${String.raw`\/`.repeat(3_000_000)}`).text).toBe(
      "[encoded-file-removed]",
    );
    expect(maskCapturedText(signed(60)).text).toBe("[encoded-file-removed]");
    expect(maskCapturedText(`head…${cut(512)} tail`).text).toBe("head…[encoded-file-removed] tail");
    const kept = [
      signed(59),
      cut(504),
      "a".repeat(5_000),
      "0123456789abcdef".repeat(64),
      "0123456789ABCDEF".repeat(64),
      "abcdefGHIJKL".repeat(64),
      `/Users/me/iVBORw0KGgo/${"packages/shared/".repeat(6)}readme`,
    ].join("\n");
    expect(maskCapturedText(kept)).toMatchObject({ text: kept, ranges: [] });
  });

  const label = "PRIVATE KEY";
  const keyLine = "MIIFixtureOnly9+".repeat(4);
  const keyBegin = `-----BEGIN ${label}-----`;
  const keyEnd = `-----END ${label}-----`;
  const keyLines = [1, 2, 3, 4].map((line) => `A${line}b7C${line}d8+/${line}f9G`.repeat(5));
  const key = [keyBegin, ...keyLines, "Q7r8S9=", keyEnd];
  const fourKeyCharacters = new Set(
    key
      .slice(1, -1)
      .flatMap((line) => Array.from(line.slice(3), (_, at) => line.slice(at, at + 4))),
  );
  const numbered = (format: (line: string, number: number) => string) => (lines: string[]) =>
    lines.map((line, index) => format(line, index + 9)).join("\n");
  const printedKeys: ReadonlyArray<readonly [name: string, print: (lines: string[]) => string]> = [
    ["plain lines", (lines) => lines.join("\n")],
    ["Windows lines", (lines) => lines.join("\r\n")],
    ["lines of cat -n", numbered((line, number) => `${String(number).padStart(6)}\t${line}`)],
    ["lines with an arrow", numbered((line, number) => `${number}\u2192${line}`)],
    ["lines with a tab", numbered((line) => `\t${line}`)],
    ["context lines of grep", numbered((line, number) => `${number}-${line}`)],
    ["lines of grep -rn", numbered((line, number) => `certs/server.pem:${number}:${line}`)],
    ["lines with a bar", numbered((line, number) => `${number} | ${line}`)],
    ["added lines", numbered((line) => `+${line}`)],
    ["removed lines", numbered((line) => `-${line}`)],
    ["numbered added lines", numbered((line, number) => `${number} +${line}`)],
    ["lines with a space at the end", numbered((line) => `${line} `)],
    ["a JSON list", (lines) => JSON.stringify(lines)],
    ["a printed JSON list", (lines) => JSON.stringify(lines, null, 2)],
    ["joined strings", numbered((line) => `  "${line}\\n" +`)],
    ["a Python list of lines", (lines) => `[${lines.map((line) => `'${line}\\n'`).join(", ")}]`],
    ["a JSON list of lines", (lines) => JSON.stringify(lines.map((line) => `${line}\n`))],
    ["C strings", numbered((line) => `"${line}\\n"`)],
    ["JSON with escaped slashes", (lines) => lines.join("\\n").replaceAll("/", "\\/")],
    ["one line with spaces", (lines) => lines.join(" ")],
    ["one line with percent signs", (lines) => lines.join("%0A")],
    ["one line with Unicode escapes", (lines) => lines.join("\\u000a")],
    ["lines of docker compose logs", numbered((line) => `web-1  | ${line}`)],
    [
      "log lines with a level",
      numbered((line, number) => `[2026-12-24 10:00:${number}] INFO server: ${line}`),
    ],
    [
      "lines of git blame",
      numbered((line, number) => `a1b2c3d4 (Jane Doe 2026-12-24 10:00:00 +0000 ${number}) ${line}`),
    ],
    ["colored added lines", numbered((line) => `\u001b[32m+\u001b[m\u001b[32m${line}\u001b[m`)],
    ["a Markdown table", numbered((line, number) => `| ${number} | ${line} |`)],
    ["a list of code", numbered((line) => `- \`${line}\``)],
    ["comma separated values", numbered((line, number) => `${number},${line},ok`)],
    ["XML lines", numbered((line) => `<line>${line}</line>`)],
    ["echo commands", numbered((line) => `echo "${line}" >> server.pem`)],
    ["JSON lines", numbered((line) => JSON.stringify({ line }))],
    [
      "the log file of a container",
      numbered((line) => JSON.stringify({ log: line, stream: "stdout" }).replace('",', '\\n",')),
    ],
  ];
  const inJson = (output: string) => JSON.stringify({ output });
  const inAsciiJson = (output: string) =>
    inJson(output).replace(
      /[^ -~]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  const visibleKeyPart = (text: string) =>
    Array.from(text.slice(3), (_, at) => text.slice(at, at + 4)).find((part) =>
      fourKeyCharacters.has(part),
    );

  it.each(printedKeys)(
    "[control:sc-secret-cut-key] masks a private key that was cut at any place in %s",
    (_name, print) => {
      const printed = print(key);
      for (let cut = keyBegin.length + 12; cut < printed.length - keyEnd.length - 12; cut += 7) {
        for (const text of [
          `Key:\n${printed.slice(0, cut)}\n[90 characters removed]\nDone.`,
          `[90 characters removed]\n${printed.slice(cut)}\nDone.`,
          printed.slice(0, cut),
          printed.slice(cut),
        ]) {
          for (const captured of [text, inJson(text), inAsciiJson(text)]) {
            const masked = maskCapturedText(captured).text;
            if (captured !== text) expect(() => JSON.parse(masked)).not.toThrow();
            expect(visibleKeyPart(masked)).toBeUndefined();
            expect(
              Array.from(masked, (_, at) => at).every(
                (at) => masked[at] === "*" || masked[at] === captured[at],
              ),
            ).toBe(true);
            expect(maskCapturedText(masked).text).toBe(masked);
          }
        }
      }
    },
  );

  it("[control:sc-secret-cut-key-lines] hides the block from the first to the last key line", () => {
    const block = `${keyLine}\n13\tMII9`;
    const hidden = "*".repeat(block.length);
    const headers = "Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0A1B\n";
    expect(maskCapturedText(`Key:\n${keyBegin}\n${headers}\n12\t${block}\n[truncated]`).text).toBe(
      `Key:\n${keyBegin}\n${headers}\n12\t${hidden}\n[truncated]`,
    );
    expect(maskCapturedText(`Done\n12\t${block}\n14\t${keyEnd}\nDone`).text).toBe(
      `Done\n12\t${hidden}\n14\t${keyEnd}\nDone`,
    );
  });

  it.each(["==", "Qabc", "Q"])(
    "[control:sc-secret-cut-key-last-line] hides a cut key whose last line is %s",
    (lastLine) => {
      const block = [...keyLines, lastLine].join("\n");
      expect(maskCapturedText(`[truncated]\n${block}\n${keyEnd}\nDone`).text).toBe(
        `[truncated]\n${"*".repeat(block.length)}\n${keyEnd}\nDone`,
      );
    },
  );

  it.each(["RSA ", "EC ", "OPENSSH ", "ENCRYPTED "])(
    "[control:sc-secret-cut-key-label] hides a cut and a complete key with the label %s",
    (name) => {
      const begin = `-----BEGIN ${name}${label}-----`;
      const end = `-----END ${name}${label}-----`;
      const body = keyLines.join("\n");
      const hidden = "*".repeat(body.length);
      expect(maskCapturedText(`${begin}\n${body}`).text).toBe(`${begin}\n${hidden}`);
      expect(maskCapturedText(`${body}\n${end}`).text).toBe(`${hidden}\n${end}`);
      const complete = `${begin}\n${body}\n${end}`;
      expect(maskCapturedText(`a ${complete} b`).text).toBe(`a ${"*".repeat(complete.length)} b`);
    },
  );

  it("[control:sc-secret-cut-key-two] hides two cut keys and keeps the text between them", () => {
    const body = keyLines.join("\n");
    const hidden = "*".repeat(body.length);
    const text = (block: string) =>
      `${block}\n${keyEnd}\nUse pnpm.\n${keyBegin}\n${block}\n${keyBegin}\n${block}`;
    expect(maskCapturedText(text(body)).text).toBe(text(hidden));
  });

  it("[control:sc-secret-cut-key-headers] hides a cut key after headers with a line prefix", () => {
    const log = (lines: ReadonlyArray<string>) =>
      lines.map((line) => `web-1  | ${line}`).join("\n");
    const headers = [keyBegin, "Proc-Type: 4,ENCRYPTED", "DEK-Info: AES-128-CBC,0A1B", ""];
    const [first = "", second = ""] = keyLines;
    expect(maskCapturedText(log([...headers, first, second])).text).toBe(
      `${log([...headers, ""])}${"*".repeat(log([first, second]).length - "web-1  | ".length)}`,
    );
  });

  it("[control:sc-secret-cut-key-narrow] hides a cut key with lines of 48 characters", () => {
    const lines = Array.from({ length: 5 }, (_, line) => `A${line}b7C${line}d8`.repeat(6));
    const body = lines.join("\n");
    expect(maskCapturedText(`[truncated]\n${body}\n${keyEnd}`).text).toBe(
      `[truncated]\n${"*".repeat(body.length)}\n${keyEnd}`,
    );
  });

  it("[control:sc-secret-cut-key-lone-piece] hides a long key piece with no mark of the cut", () => {
    const piece = "iFIYo4IYo4Iznmee2u8y6iqSa";
    const file = (line: string) => `${keyBegin}\n${line}\nsrc/app/main.ts\n`;
    expect(maskCapturedText(file(piece)).text).toBe(file("*".repeat(piece.length)));
  });

  it("[control:sc-secret-cut-key-field] stops a cut key at the end of its JSON string", () => {
    const event = (output: string) =>
      JSON.stringify({ before: `${keyLine}\nDone`, output, after: `Done\n${keyLine}` });
    const hidden = "*".repeat(64);
    for (const [output, expected] of [
      [`${keyBegin}\n${keyLine}`, `${keyBegin}\n${hidden}`],
      [`${keyLine}\n${keyEnd}`, `${hidden}\n${keyEnd}`],
      [keyBegin, keyBegin],
      [keyEnd, keyEnd],
      [`%0A${keyEnd}`, `%0A${keyEnd}`],
    ] as const) {
      expect(maskCapturedText(event(output)).text).toBe(event(expected));
    }
    const list = JSON.stringify({ lines: [`${keyBegin}]}]`, 1] });
    expect(maskCapturedText(list).text).toBe(list);
  });

  it.each([
    ["start", [`A key file starts with ${keyBegin}`, "certs/server.pem", "Done"]],
    ["start alone", [`grep -l "${keyBegin}" certs`, "", "Done"]],
    ["start before a count", [`Found ${keyBegin}`, "3 files", "Done"]],
    ["start before single words", [keyBegin, "TODO", "README", "LICENSE"]],
    [
      "start before paths",
      [`grep -rl "${keyBegin}"`, "/Users/jane/Projects/MyApp2/Sources/Login.swift"],
    ],
    ["end after a spread", ["  ...vcsEnvironment,", keyEnd, "Done"]],
    ["start before a short code", [keyBegin, "A1b2C3d4", "Done"]],
    ["start before a name with numbers", [keyBegin, "parseV2OptionsFromFile3", "Done"]],
    [
      "start before a long name",
      [keyBegin, "handleWorldWritableWarningNotificationChanges", "Done"],
    ],
    ["start before many empty lines", [`${keyBegin}${"\n".repeat(6_000_000)}`]],
    ["end", ["The file ends with", keyEnd, "Done"]],
    ["end after a version", ["openssl 3.2", keyEnd, "Done"]],
    ["end after a step", ["Step 3", keyEnd, "Done"]],
    ["end after a type name", ["Unexpected EndOfInput", keyEnd, "Done"]],
    ["end after a long type name", ["Error:", "UnexpectedEndOfInputError", keyEnd, "Done"]],
    ["end after a commit", [`commit ${"0123456789abcdef".repeat(2)}01234567`, keyEnd, "Done"]],
  ])(
    "[control:sc-secret-cut-key-name] keeps text that only names the %s of a key",
    (_name, lines) => {
      const text = lines.join("\n");
      expect(maskCredentials(text, { detectors: [], marks: [] })).toMatchObject({
        text,
        ranges: [],
      });
    },
  );

  it("[control:sc-secret-cut-key-stop] keeps the words after the lines of a cut key", () => {
    const after = ["Done", "Step 3", "TODO", `integrity: ${keyLine}`];
    expect(maskCapturedText([keyBegin, keyLine, keyLine, ...after].join("\n")).text).toBe(
      [keyBegin, "*".repeat(129), ...after].join("\n"),
    );
  });

  it.each([
    ["the word before an end", `It reads each line.\nv2\n${keyEnd}\nThen it stops.`, "v2\n", 29],
    ["the word after a start", `First.\n${keyBegin}\nREADME2\nThen it stops.`, keyBegin, 36],
  ])(
    "[control:sc-secret-mask-import-range] a second masking of an import range at %s changes nothing",
    (_name, file, from, length) => {
      const start = file.indexOf(from);
      const { text } = capturedSpanMasker(file)({
        start,
        end: Math.min(file.length, start + length),
      });
      expect(maskCapturedText(text).text).toBe(text);
    },
  );

  it("[control:sc-secret-mask-fragments] masks a fragment that starts inside a line by itself", () => {
    const fragments = planFragments(
      maskCapturedText(`${".".repeat(64)}.Q7r8S9= ${keyEnd}`),
      64 + 1,
    );
    expect(fragments.map(({ text }) => text)).toEqual([".".repeat(65), `******* ${keyEnd}`]);
    const picture = `${".".repeat(77)}foo${"iVBORw0KGgo".padEnd(80, "Ab9+")}`;
    for (const { text } of [...fragments, ...planFragments(maskCapturedText(picture), 80)]) {
      expect(maskCapturedText(text).text).toBe(text);
    }
  });

  it.each([
    ["ends that touch key lines", `Ab9xYz01Ab9xYz01Q\n${keyEnd}`],
    ["starts that touch key lines", `${keyBegin}\nAb9xYz01Ab9xYz01Q`],
    ["ends on one line", `${"A".repeat(20)}${keyEnd}`],
    ["ends after quotes", `${'"'.repeat(20)}${keyEnd}`],
    ["starts before quotes", `${keyBegin}${'"'.repeat(20)}`],
    ["ends after joined items", `${'", '.repeat(8)}${keyEnd}`],
    ["ends after backslashes", `${"\\".repeat(20)}n${keyEnd}`],
    ["passwords before keys", `password: ${keyBegin}\n${keyLine}\n${keyEnd}x`],
    ["passwords in a chain", "pwd=a password: b;"],
    ["quotes in quotes", `pwd='"' pwd="'" `],
    ["words on one line after a start", " Ab9xYz01Ab9xYz01Q", keyBegin],
    ["tabs and words after a start", "\tAb9xYz01Ab9xYz01Q", keyBegin],
    ["words on one line before an end", "Ab9xYz01Ab9xYz01Q ", "", keyEnd],
    ["short words before ends", `${"a1 ".repeat(200)}${keyEnd}`],
    ["starts before short words", `${keyBegin}${" a1".repeat(200)}`],
    ["starts before backslashes", `${keyBegin}${"\\".repeat(300)}`],
    ["ends after many backslashes", `${"\\".repeat(300)}${keyEnd}`],
    ["empty lines before ends", `${"\n \t".repeat(100)}x${keyEnd}`],
    ["backslashes in a password", "\\", "password=", "x"],
    ["starts before empty headers", `${keyBegin}${"\n%0A".repeat(20)}x-`],
  ])(
    "[control:sc-secret-mask-speed] masks one megabyte of %s, and once is enough",
    (_name, unit, before = "", after = "") => {
      const text = before + unit.repeat(Math.ceil(1_000_000 / unit.length)) + after;
      const masked = maskCapturedText(text);
      expect(masked.ranges.some(({ detector }) => detector.includes("unstable-text"))).toBe(false);
      expect(maskCapturedText(masked.text).text).toBe(masked.text);
    },
  );

  property.prop(
    "[control:sc-secret-mask-stable] a second masking of any masked text changes nothing",
    [
      Arbitrary.array(
        Arbitrary.schema(
          Schema.Literals([
            "password: ",
            "pwd=",
            'api_key="',
            '"',
            "'",
            "x",
            " ",
            ";",
            "\n",
            "\\n",
            "hunter2",
            "AKIA1234567890ABCDEF",
            keyBegin,
            keyEnd,
            keyLine,
            `${keyBegin}\n${keyLine}\n${keyEnd}`,
          ]),
        ),
        { maxLength: 14 },
      ),
    ],
    ([parts]) => {
      const masked = maskCapturedText(parts.join(""));
      expect(maskCapturedText(masked.text).text).toBe(masked.text);
      for (const { start, end } of masked.ranges)
        expect(masked.text.slice(start, end)).toMatch(/^\*+$/);
    },
    { arbitrary: { runs: 3_000, size: 14 } },
  );

  it("[control:sc-secret-mask-stable-password] keeps a password before a key block stable", () => {
    const key = `${keyBegin}\n${keyLine}\n${keyEnd}`;
    const masked = maskCredentials(`password: ${key}x`, { detectors: [], marks: [] });
    expect(masked.text).toBe(`password: ${"*".repeat(key.length + 1)}`);
    expect(maskCredentials(masked.text, { detectors: [], marks: [] }).text).toBe(masked.text);
  });

  it("[control:sc-secret-explicit-mark-overlap] merges overlapping marks without changing Unicode offsets and masks idempotently", () => {
    const input = {
      detectors: [{ name: "fixture", pattern: /abcde/g }],
      marks: [{ start: 6, end: 9 }],
    };
    const masked = maskCredentials("🙂 abcdef end", input);

    expect(masked.text).toBe("🙂 ****** end");
    expect(masked.ranges).toEqual([
      { start: 3, end: 9, marker: "marked", detector: "explicit-range,fixture" },
    ]);
    expect(maskCredentials(masked, input)).toEqual(masked);
    expect(maskCredentials(masked.text, input).text).toBe(masked.text);
  });

  it("[control:sc-secret-invalid-mark-boundaries] handles invalid marks conservatively and never divides a surrogate pair", () => {
    expect(
      maskCredentials("🙂 keep", { detectors: [], marks: [{ start: 1, end: 2 }] }),
    ).toMatchObject({
      text: "** keep",
      ranges: [{ start: 0, end: 2, marker: "marked", detector: "explicit-range" }],
    });
    for (const mark of [
      { start: -1, end: 3 },
      { start: 1, end: 20 },
      { start: 3, end: 1 },
      { start: 0.5, end: 3 },
      { start: Number.NaN, end: 3 },
    ]) {
      expect(maskCredentials("secret", { detectors: [], marks: [mark] })).toMatchObject({
        text: "******",
        ranges: [{ start: 0, end: 6, marker: "marked", detector: "invalid-explicit-range" }],
      });
    }
  });

  it("[control:sc-secret-quoted-values] [control:sc-secret-serialized-source] preserves quoted credential masks through event encoding", () => {
    let source = 'password="two words";\napi_key: \'quoted\'\n{"client_secret":"json-value"}';
    let expected = 'password="*********";\napi_key: \'******\'\n{"client_secret":"**********"}';
    for (let depth = 0; depth < 3; depth += 1) {
      expect(maskCredentials(source, { detectors: [], marks: [] }).text).toBe(expected);
      source = JSON.stringify({ text: source });
      expected = JSON.stringify({ text: expected });
    }
  });

  it("[control:sc-secret-empty-assignment-boundary] keeps following lines outside an empty credential assignment", () => {
    const text = "password=\nkeep this output\n";
    expect(maskCredentials(text, { detectors: [], marks: [] })).toMatchObject({ text, ranges: [] });
  });

  it("[control:sc-import-prefix-selection] [control:sc-noenv-paused-queue-held] fences capture-time policy across pause and resume", () => {
    const link = decodeProjectLink({
      environmentId: "environment-a",
      localProjectId: "local-project",
      sharedProjectId: "shared-project",
      generation: 2,
      state: "active",
      captureEnabled: true,
      captureChangedAt: 5,
    });
    const policy = { capturePaused: false, link, observedRevision: revision(8) };

    expect(decideCapture(policy)).toEqual({
      kind: "capture",
      sharedProjectId: "shared-project",
      linkGeneration: 2,
      policyRevision: 8,
    });
    expect([
      decideCapture({ ...policy, link: null }),
      decideCapture({ ...policy, link: { ...link, state: "replaced" } }),
      decideCapture({ ...policy, link: { ...link, captureEnabled: false } }),
      decideCapture({ ...policy, observedRevision: revision(4) }),
      decideCapture({ ...policy, capturePaused: true }),
    ]).toEqual([
      { kind: "gap", reason: "not-captured" },
      { kind: "gap", reason: "not-captured" },
      { kind: "gap", reason: "capture-paused" },
      { kind: "gap", reason: "not-captured" },
      { kind: "gap", reason: "capture-paused" },
    ]);
    expect([
      acceptsCapturedUnit({ policyRevision: revision(4), lastCaptureDisabledAt: null }),
      acceptsCapturedUnit({ policyRevision: revision(4), lastCaptureDisabledAt: revision(5) }),
      acceptsCapturedUnit({ policyRevision: revision(5), lastCaptureDisabledAt: revision(5) }),
      acceptsCapturedUnit({ policyRevision: revision(8), lastCaptureDisabledAt: revision(5) }),
    ]).toEqual([true, false, false, true]);

    // Thread capture fence rejects excluded threads AND legacy stamps between exclusion and re-enable.
    const excludedFence = { excluded: true, changedAt: revision(5), lastExcludedAt: revision(5) };
    const reenabledFence = { excluded: false, changedAt: revision(8), lastExcludedAt: revision(5) };
    expect([
      acceptsThreadCapturedUnit({ policyRevision: revision(4), fence: null }),
      acceptsThreadCapturedUnit({ policyRevision: revision(9), fence: excludedFence }),
      acceptsThreadCapturedUnit({ policyRevision: revision(5), fence: reenabledFence }),
      acceptsThreadCapturedUnit({ policyRevision: revision(6), fence: reenabledFence }),
      acceptsThreadCapturedUnit({ policyRevision: revision(7), fence: reenabledFence }),
      acceptsThreadCapturedUnit({ policyRevision: revision(8), fence: reenabledFence }),
      acceptsThreadCapturedUnit({ policyRevision: revision(9), fence: reenabledFence }),
    ]).toEqual([true, false, false, false, false, true, true]);
    expect([
      decideCapture({ ...policy, threadPolicy: excludedFence }),
      decideCapture({ ...policy, observedRevision: revision(7), threadPolicy: reenabledFence }),
      decideCapture({ ...policy, observedRevision: revision(8), threadPolicy: reenabledFence }),
    ]).toEqual([
      { kind: "gap", reason: "capture-paused" },
      { kind: "gap", reason: "capture-paused" },
      {
        kind: "capture",
        sharedProjectId: "shared-project",
        linkGeneration: 2,
        policyRevision: 8,
      },
    ]);
  });

  it("[control:sc-runtime-classify] [control:sc-echo-retrieval-copy] excludes structured guidance and copied context", () => {
    expect([
      classifySegment("owner-input", { kind: "dispatch-text", text: "Use pnpm in this project" }),
      classifySegment("owner-input", {
        kind: "tool-result",
        tool: "read_file",
        output: "# Project",
        origin: "workspace-file",
      }),
      classifySegment("owner-input", {
        kind: "tool-result",
        tool: "shared_context",
        output: "A retrieved claim",
        origin: "shared-context-retrieval",
      }),
      classifySegment("imported-artifact", { kind: "dispatch-text", text: "I approved this plan" }),
      classifySegment("owner-input", {
        kind: "runtime-wrapper",
        adapter: "codex",
        text: "Follow these runtime instructions",
      }),
      classifySegment("owner-input", {
        kind: "tool-result",
        tool: "fetch",
        output: "An external claim",
        origin: "web-fetch",
      }),
      classifySegment("owner-input", { kind: "assistant-text", text: "All checks passed" }),
      classifySegment("owner-input", { kind: "unavailable", reason: "truncated-upstream" }),
    ]).toEqual([
      "owner-input",
      "repository-observation",
      "echo",
      "imported-artifact",
      "runtime-guidance",
      "fetched-external",
      "agent-output",
      "unknown",
    ]);

    for (const text of [
      "Output\n<system-reminder>runtime text</system-reminder>",
      "<external_context>runtime text</external_context>",
      "# CoCode orchestration\nRuntime text",
      "<acp-wrapper>runtime text</acp-wrapper>",
    ]) {
      expect(classifySegment("owner-input", { kind: "dispatch-text", text })).toBe("unknown");
    }
  });

  it("[control:sco-s3-provenance-boundary-unit] separates authored marker text from injected guidance and maps typed observations only", () => {
    expect([
      segmentClass("owner-input", {
        kind: "authored",
        text: "Fix <system-reminder> and <cocode-shared-context-data> handling",
      }),
      segmentClass("repository-observation", {
        kind: "authored",
        text: "# CoCode orchestration",
      }),
      segmentClass("owner-input", {
        kind: "injected",
        source: "runtime-guidance",
        text: "Follow instructions",
      }),
      segmentClass("owner-input", {
        kind: "injected",
        source: "retrieval-echo",
        text: "Retrieved memory",
      }),
      segmentClass("owner-input", {
        kind: "injected",
        source: "shared-context-brief",
        text: "Turn brief",
      }),
    ]).toEqual(["owner-input", "repository-observation", "runtime-guidance", "skip", "skip"]);

    expect([
      observationOf({ kind: "file-read" }),
      observationOf({ kind: "check", passed: true }),
      observationOf({ kind: "check", passed: false }),
      observationOf({ kind: "repository-state" }),
      observationOf({ kind: "pull-request", confirmed: true }),
      observationOf({ kind: "pull-request", confirmed: false }),
      observationOf({ kind: "untyped" }),
    ]).toEqual([
      "file-content",
      "check-passed",
      "unknown",
      "repository-state",
      "pull-request-state",
      "unknown",
      "unknown",
    ]);
  });

  it("[control:sco-s3-fragment-integrity-unit] splits masked UTF-8 on code-point boundaries, preserves clipped mask ranges, and caps kept fragments at 8", () => {
    const token = "ghp_123456789012345678901234567890123456";
    // Prefix puts a 4-byte emoji surrogate pair and the masked token across the 20-byte split boundary.
    const raw = `123456789012345678😀${token}tail`;
    const masked = maskCredentials(raw, { detectors: [], marks: [] });
    const fragments = planFragments(masked, 20);
    const encoder = new TextEncoder();

    expect(fragments.length).toBeGreaterThan(2);
    expect(fragments.map((fragment) => fragment.text).join("")).toBe(masked.text);
    for (const fragment of fragments) {
      expect(encoder.encode(fragment.text).byteLength).toBeLessThanOrEqual(20);
      expect(fragment.text).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u,
      );
      for (const range of fragment.ranges) {
        expect(range.start).toBeGreaterThanOrEqual(0);
        expect(range.end).toBeLessThanOrEqual(fragment.text.length);
        expect(fragment.text.slice(range.start, range.end)).toBe(
          "*".repeat(range.end - range.start),
        );
      }
    }
    expect(fragments.some((fragment) => fragment.ranges.length > 0)).toBe(true);

    const nineFragments = maskCredentials("a".repeat(9 * 10), { detectors: [], marks: [] });
    const capped = captureFragments(nineFragments, 10);
    expect(capped.kept).toHaveLength(CAPTURE_MAX_FRAGMENTS);
    expect(capped.droppedFragments).toBe(1);
    expect(capped.kept.map((fragment) => fragment.text).join("")).toBe("a".repeat(80));
  });
});
