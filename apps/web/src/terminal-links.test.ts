import { describe, expect, it } from "vite-plus/test";

import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
  isTerminalUrl,
  resolveTerminalLinkTarget,
  type TerminalBufferLineLike,
} from "@cocode/terminal-ghostty/links";

function createBufferLine(text: string, isWrapped = false): TerminalBufferLineLike {
  return {
    isWrapped,
    translateToString: (trimRight = false) => (trimRight ? text.replace(/\s+$/u, "") : text),
  };
}

describe("extractTerminalLinks", () => {
  it.each([
    ["see https://example.com/foo(bar).", ["https://example.com/foo(bar)"]],
    ["(https://example.com)", ["https://example.com"]],
    ["**https://example.com**", ["https://example.com"]],
    ["[docs](https://example.com/a?b=1#c) more", ["https://example.com/a?b=1#c"]],
    ["on http://[::1]:3000/", ["http://[::1]:3000/"]],
    ["https://example.com/a。次", ["https://example.com/a"]],
  ])("finds the URLs in %j", (line, urls) => {
    const links = extractTerminalLinks(line);
    expect(links.map((link) => link.text)).toEqual(urls);
    expect(links.every((link) => link.kind === "url" && isTerminalUrl(link.text))).toBe(true);
  });

  it.each([
    ["modified:   src/config/url.zig", ["src/config/url.zig"]],
    ["Edit src/main.ts.", ["src/main.ts"]],
    ["Loading /usr/share/foo...", ["/usr/share/foo"]],
    ["cd ../..", ["../.."]],
    ["cat ~/.config/app `./b.txt`", ["~/.config/app", "./b.txt"]],
    ["(@scope/pkg/src/a.ts, docs/b.md)", ["@scope/pkg/src/a.ts", "docs/b.md"]],
    ["src/app/(home)/[[...slug]]/page.tsx", ["src/app/(home)/[[...slug]]/page.tsx"]],
    ["app/@modal/(.)photo/[id]/page.tsx:3:5", ["app/@modal/(.)photo/[id]/page.tsx:3:5"]],
    ["app/a/b/(..)(..)photo/page.tsx:3:5", ["app/a/b/(..)(..)photo/page.tsx:3:5"]],
    ["(.)[id]/page.tsx:3:5", ["(.)[id]/page.tsx:3:5", "/page.tsx:3:5"]],
    ["routes/$id.tsx", ["routes/$id.tsx"]],
    ["گزارش‌ها/界.md", ["گزارش‌ها/界.md"]],
    [String.raw`C:\repo\a.ts:3`, [String.raw`C:\repo\a.ts:3`]],
  ])("finds the paths in %j", (line, paths) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual(paths);
  });

  it.each([
    ["src/a.ts:3:7 - error", "src/a.ts:3:7"],
    ["src/a.ts:12:const x = 1", "src/a.ts:12"],
    ["src/a.ts:const x = 1", "src/a.ts"],
    ["src/a.ts(3,7): error", "src/a.ts:3:7"],
    ["a.ts:3:7: error", "a.ts:3:7"],
    ["a.cs(3,7): error", "a.cs:3:7"],
    ["    at main (/repo/a.js:2:9)", "/repo/a.js:2:9"],
    ["    at file:///repo/a%20b.mjs:2:9", "file:///repo/a%20b.mjs#L2C9"],
    ['  File "main.py", line 12, in f', "main.py:12"],
    ["./run.sh: line 3: foo", "./run.sh:3"],
    ["run.sh: line 3: foo", "run.sh:3"],
    ["in /srv/index.php on line 4", "/srv/index.php:4"],
  ])("reads the position next to the path in %j", (line, text) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual([text]);
  });

  it.each([
    ["open 'my dir/a.txt'", ["my dir/a.txt", "dir/a.txt"]],
    ["/My App/src/a.test.ts:3 bad", ["/My App/src/a.test.ts:3", "/My", "App/src/a.test.ts:3"]],
    [
      String.raw`C:\My App\a.ts:3 bad`,
      [String.raw`C:\My App\a.ts:3`, String.raw`C:\My`, String.raw`App\a.ts:3`],
    ],
    ["cp /bin/foo src/b.ts", ["/bin/foo src/b.ts", "/bin/foo", "src/b.ts"]],
  ])("offers the spaced path in %j before the paths inside it", (line, paths) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual(paths);
  });

  it.each(["// a comment", "s3://bucket/key.txt", "Node.js is fast", "at 12:30:45", "README"])(
    "finds no link in %j",
    (line) => {
      expect(extractTerminalLinks(line)).toEqual([]);
    },
  );

  it.each([
    "/Users/jane/My App/src/index.ts:12:7",
    "/tmp/Hello World/main.cjs:2:9",
    String.raw`C:\Users\Jane Doe\app\src\index.ts:12`,
    "C:/Work/My App/src/index.ts:12",
    "/Users/jane/My [App](v1)/src/index.ts:12",
  ])(
    "[control:sync-terminal-links-51094] offers the unquoted path %s first, though a folder name has a space",
    (text) => {
      for (const line of [
        text,
        `    at run (${text})`,
        `error at ${text}: failed`,
        `**${text}**`,
        `${text}。次へ`,
      ]) {
        const start = line.indexOf(text);
        expect(extractTerminalLinks(line)[0]).toEqual({
          kind: "path",
          text,
          start,
          end: start + text.length,
        });
      }
    },
  );

  it.each([
    ["Edited /tmp/dir/a.ts—the handler", "/tmp/dir/a.ts"],
    ["Edited ./src/a.ts–then ran tests", "./src/a.ts"],
    ["Failed at /tmp/dir/a.ts:12:5—see above", "/tmp/dir/a.ts:12:5"],
  ])(
    "[control:sync-terminal-links-52871] reads a path that runs into a dash in %j without the dash",
    (line, text) => {
      const start = line.indexOf(text);
      expect(extractTerminalLinks(line)).toEqual([
        { kind: "path", text, start, end: start + text.length },
      ]);
    },
  );

  it.each([
    ["'Smith, John.pdf'  notes.md", ["Smith, John.pdf"]],
    ['  File "Launch plan, v2!.py", line 3, in <module>', ["Launch plan, v2!.py:3"]],
    ["'Q&A notes/file.md'", ["Q&A notes/file.md", "notes/file.md"]],
    [
      'raise ValueError("Bad config, config/app.yaml:12 and src/a.ts")',
      ["Bad config, config/app.yaml:12 and src/a.ts", "config/app.yaml:12", "src/a.ts"],
    ],
    ['sh -c "cd app && ./run.sh"', ["cd app && ./run.sh", "./run.sh"]],
  ])(
    "[control:sync-terminal-links-53379] keeps a comma, ampersand or exclamation mark in the quoted name of %j and offers the paths inside it",
    (line, texts) => {
      expect(extractTerminalLinks(line).map((link) => link.text)).toEqual(texts);
    },
  );

  it("[control:sync-terminal-links-50485] finds separate URLs in a Markdown label and destination", () => {
    const label = "https://example.com/?q[0]=1";
    const destination = "https://example.com/wiki/Foo_(bar)";
    const line = `[see ${label}](${destination})`;
    const destinationStart = 7 + label.length;
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "url", text: label, start: 5, end: 5 + label.length },
      { kind: "url", text: destination, start: destinationStart, end: line.length - 1 },
    ]);
  });

  it.each([
    ["    at main (", "file:///tmp/esm/boom.mjs:2:9", ")", "file:///tmp/esm/boom.mjs#L2C9"],
    ["**", "file:///tmp/esm/boom.mjs:2:9", "**", "file:///tmp/esm/boom.mjs#L2C9"],
    ["render@", "file:///tmp/esm/boom.mjs:2:9", "", "file:///tmp/esm/boom.mjs#L2C9"],
    ["+", "file:///tmp/esm/boom.mjs:2:9", "", "file:///tmp/esm/boom.mjs#L2C9"],
  ])(
    "[control:sync-terminal-links-50584] opens the Node stack frame %s%s%s at its location",
    (prefix, frame, suffix, target) => {
      const links = extractTerminalLinks(`${prefix}${frame}${suffix}`);
      expect(links).toEqual([
        { kind: "path", text: target, start: prefix.length, end: prefix.length + frame.length },
      ]);
      expect(resolveTerminalLinkTarget(links[0]?.text ?? "", "/repo")).toBe(target);
    },
  );

  it.each([
    ["GET https://registry.npmjs.org/left-pad: 404", "https://registry.npmjs.org/left-pad"],
    ["see http://localhost:8080/a:b", "http://localhost:8080/a:b"],
  ])(
    "[control:sync-terminal-links-51540] drops only a colon that ends the URL in %s",
    (line, text) => {
      const start = line.indexOf(text);
      expect(extractTerminalLinks(line)).toEqual([
        { kind: "url", text, start, end: start + text.length },
      ]);
    },
  );

  it.each([
    ['grep -n "TODO" src/app.ts | grep -v "done"', ["src/app.ts"]],
    ["don't edit src/app.ts — it's generated", ["src/app.ts"]],
    [
      String.raw`copy "..\my dir\" "\\server\my share\" "My Folder\child\"`,
      ["..\\my dir\\", "\\\\server\\my share\\", "My Folder\\child\\", "..\\my", "Folder\\child"],
    ],
    [`echo '"' "/my folder/app.ts"`, ["/my folder/app.ts", "/my", "folder/app.ts"]],
    [`end of a wrapped string" then "src/my file.ts"`, ["src/my file.ts", "src/my"]],
  ])(
    "[control:sync-terminal-links-50210] pairs only the quotes that enclose a path in %s",
    (line, texts) => {
      expect(extractTerminalLinks(line).map((match) => match.text)).toEqual(texts);
    },
  );
});

describe("collectWrappedTerminalLinkLine", () => {
  it("reconstructs a wrapped line from any physical row", () => {
    const firstSegment = "see https://example.com/a";
    const secondSegment = "/bc?x=1";
    const lines = [
      createBufferLine("prompt> "),
      createBufferLine(firstSegment),
      createBufferLine(secondSegment, true),
      createBufferLine("done"),
    ];

    const fromFirstRow = collectWrappedTerminalLinkLine(2, (index) => lines[index]);
    const fromWrappedRow = collectWrappedTerminalLinkLine(3, (index) => lines[index]);

    expect(fromFirstRow).toEqual({
      text: `${firstSegment}${secondSegment}`,
      segments: [
        {
          bufferLineNumber: 2,
          text: firstSegment,
          startIndex: 0,
          endIndex: firstSegment.length,
        },
        {
          bufferLineNumber: 3,
          text: secondSegment,
          startIndex: firstSegment.length,
          endIndex: firstSegment.length + secondSegment.length,
        },
      ],
    });
    expect(fromWrappedRow).toEqual(fromFirstRow);
  });
});

describe("resolvePathLinkTarget", () => {
  it.each([["src/main.ts", "/repo/src/main.ts"]])(
    "[control:int-compiler-path-range] preserves a TypeScript compiler location on %s",
    (path, target) => {
      const text = `${path}(42,7)`;
      const links = extractTerminalLinks(`${text}: error TS2322: Type mismatch`);
      expect(links).toEqual([{ kind: "path", text: `${path}:42:7`, start: 0, end: path.length }]);
      expect(resolveTerminalLinkTarget(links[0]?.text ?? "", "/repo")).toBe(`${target}:42:7`);
    },
  );
});
