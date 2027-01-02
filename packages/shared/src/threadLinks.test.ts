import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { ScopedThreadRef } from "@cocode/contracts/environment";

import {
  bareThreadLinkHref,
  formatThreadLink,
  guessThreadLinkRef,
  hostedThreadLink,
  parseThreadLinkHref,
  replaceThreadLinks,
  threadLinkCandidates,
  threadLinkLabelText,
  threadLinkRefs,
} from "./threadLinks.ts";
import { relabelThreadLinks } from "./threadLinksCopy.ts";

import { parseMarkdownWithMath } from "./markdownMath.ts";
const ref = (environmentId: string, threadId = "chat-1") => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});
const v1 = (threadId: string) => ({ environmentId: null, threadId: ThreadId.make(threadId) });
const local = EnvironmentId.make("local");
const titlesIn =
  (titles: Record<string, Record<string, string>>) =>
  ({ environmentId, threadId }: ScopedThreadRef) =>
    titles[environmentId]?.[threadId];

describe("thread link destinations", () => {
  it("names a v1 link's thread in the message's environment, as written and then decoded", () => {
    expect(threadLinkCandidates(v1("provider%3A1"), local)).toEqual([
      ref("local", "provider%3A1"),
      ref("local", "provider:1"),
    ]);
  });

  it("opens a v2 link only in its own environment", () => {
    const there = ref("there", "a%3A1");
    expect(threadLinkCandidates(there, local)).toEqual([there, ref("there", "a:1")]);
    expect(guessThreadLinkRef(there, [ref("elsewhere", "a%3A1"), ref("elsewhere", "a:1")])).toBe(
      null,
    );
  });
});

describe("thread links", () => {
  it("takes the ids verbatim, percent escapes included", () => {
    expect(parseThreadLinkHref("cocode-thread://v1/mcp:1234")).toEqual(v1("mcp:1234"));
    expect(parseThreadLinkHref("cocode-thread://v1/thread:delegated-task:mcp%3A1")).toEqual(
      v1("thread:delegated-task:mcp%3A1"),
    );
    expect(parseThreadLinkHref("cocode-thread://v2/env-1/thread:a/b%3A1")).toEqual(
      ref("env-1", "thread:a/b%3A1"),
    );
  });

  it("rejects other links and an empty id", () => {
    expect(parseThreadLinkHref("https://code.comonad.co.uk")).toBeNull();
    expect(parseThreadLinkHref("cocode-thread://v1/")).toBeNull();
    expect(parseThreadLinkHref("cocode-thread://v1/ ")).toBeNull();
    expect(parseThreadLinkHref("cocode-thread://v2/env-1")).toBeNull();
    expect(parseThreadLinkHref("cocode-thread://v2/env-1/")).toBeNull();
    expect(parseThreadLinkHref("cocode-thread://v2//chat-1")).toBeNull();
  });

  it("titles a v2 link from its own environment and writes it with that title", () => {
    const title = titlesIn({ local: { t1: "Here" }, there: { t1: "There" } });
    expect(
      relabelThreadLinks(
        "<cocode-thread://v2/there/t1> and [old](cocode-thread://v2/local/t1)",
        local,
        title,
      ),
    ).toBe("[There](cocode-thread://v2/there/t1) and [Here](cocode-thread://v2/local/t1)");
  });

  it("[control:sync-fix-49897] round trips literal backslashes and markup in a thread title", () => {
    const title = String.raw`C:\*draft [x] snake\_case *em* C:\draft*notes*&copy;[x]`;
    const expected = String.raw`[C:&#92;&#42;draft \[x\] snake\\\_case \*em\* C:&#92;draft&#42;notes&#42;&#38;copy;&#91;x&#93;](cocode-thread://v2/there/t1)`;
    expect(formatThreadLink(ref("there", "t1"), title)).toBe(expected);
    expect(relabelThreadLinks(expected, local, () => "")).toBe(expected);
    expect(threadLinkRefs(expected, local)).toEqual([ref("there", "t1")]);
    for (const name of ["C:\\draft\\", "C:\\", "C:\\*draft\\"]) {
      const link = relabelThreadLinks("<cocode-thread://v2/there/t1>", local, () => name);
      expect(threadLinkRefs(link, local)).toEqual([ref("there", "t1")]);
      expect(relabelThreadLinks(link, local, () => "")).toBe(link);
    }
    expect(
      relabelThreadLinks("[R&amp;D *notes* `v2`](cocode-thread://v2/there/t1)", local, () => ""),
    ).toBe("[R\\&D notes v2](cocode-thread://v2/there/t1)");
  });

  it("[control:post-140-thread-link-title] preserves square brackets in a thread title", () => {
    expect(
      relabelThreadLinks(
        "See <cocode-thread://v2/local/t1>",
        local,
        () => "[Project] Set up API key",
      ),
    ).toBe(String.raw`See [\[Project\] Set up API key](cocode-thread://v2/local/t1)`);
  });

  it("recognizes bare thread URIs in prose without linking code or parts of other URLs", () => {
    const thread = ref("env-1", "thread:mcp:ns:review(1):0");
    expect(threadLinkRefs(bareThreadLinkHref(thread), local)).toEqual([thread]);
    expect(threadLinkRefs(`cocode-thread://v2/env-1/${thread.threadId}`, local)).toEqual([]);

    const emphasized = ref("env-1", "thread:mcp:ns:_review_:0");
    expect(threadLinkRefs(`See ${bareThreadLinkHref(emphasized)} for details.`, local)).toEqual([
      emphasized,
    ]);

    const uri = "cocode-thread://v2/env-1/thread:a/b.2";
    expect(threadLinkRefs(`_${uri}_ and ${uri}_`, local)).toEqual([
      ref("env-1", "thread:a/b.2"),
      ref("env-1", "thread:a/b.2_"),
    ]);
    expect(threadLinkRefs(`See (${uri}), then cocode-thread://v1/task:1.`, local)).toEqual([
      ref("env-1", "thread:a/b.2"),
      ref("local", "task:1"),
    ]);
    expect(replaceThreadLinks(`See(${uri})`, () => "linked")).toBe("See(linked)");
    expect(replaceThreadLinks(String.raw`See cocode-thread://v1/t1\!`, () => "linked")).toBe(
      String.raw`See linked\!`,
    );
    const examples = [
      "`" + uri + "`",
      `[${uri}](https://example.org)`,
      `[docs](https://example.org "${uri}")`,
      `[example](${uri} "a title")`,
      `\\[example](${uri}) and \\<${uri}>`,
      `<a href="https://example.org">${uri}</a>`,
      `<!-- ${uri} -->`,
      `https://example.org/?next=${uri}`,
      `https://example.org/?next=(${uri})`,
      `https://example.org/redirect(${uri})`,
      `${uri}?next=other`,
      String.raw`${uri}\?next=other`,
      String.raw`https://example.org/?next=${uri}\!`,
      "cocode-thread://v2/missing",
      "cocode-thread://v2//invalid",
      "other-cocode-thread://v2/env/id",
      "```",
      uri,
      "```",
    ].join("\n");
    expect(threadLinkRefs(examples, local)).toEqual([]);
    const reference = `[reference ${uri}][site]`;
    expect(threadLinkRefs(reference, local)).toEqual([ref("env-1", "thread:a/b.2")]);
    expect(
      threadLinkRefs(
        `${examples}\n${reference}\n\n[site]: https://example.org\n[unused]: ${uri}`,
        local,
      ),
    ).toEqual([]);
  });

  it("rewrites only the parser's link ranges and passes the authored label to the caller", () => {
    const label = "Release [draft] `a](b)`";
    const source = `\uFEFF> **[\u2605 ${label}]( <cocode-thread://v2/env/task(a)> )**\r\n> (cocode-thread://v1/a_b).\r\n`;
    expect(replaceThreadLinks(source, (link, text) => `{${text ?? link.threadId}}`)).toBe(
      `\uFEFF> **{\u2605 ${label}}**\r\n> ({a_b}).\r\n`,
    );
    expect(threadLinkRefs(String.raw`[a](cocode-thread://v1/foo\(a\)&amp;b)`, local)).toEqual([
      ref("local", "foo(a)&amp;b"),
    ]);
  });

  it("turns a v2 link it cannot resolve into plain text, never the raw link", () => {
    expect(
      relabelThreadLinks(
        "<cocode-thread://v2/there/t1>, <cocode-thread://v2/local/t1>, [Old title](cocode-thread://v2/there/t1)",
        local,
        () => undefined,
      ),
    ).toBe("Thread on another machine, Thread no longer available, Old title");
    expect(relabelThreadLinks("[Old](cocode-thread://v1/t1)", local, () => undefined)).toBe(
      "[Old](cocode-thread://v1/t1)",
    );
  });

  it("leaves links inside code spans and fences as written", () => {
    const markdown = [
      "Live [old](cocode-thread://v1/t1), literal `[old](cocode-thread://v1/t1)`.",
      "```md",
      "<cocode-thread://v2/local/t1>",
      "```",
      "After <cocode-thread://v2/local/t1>",
    ].join("\n");
    expect(relabelThreadLinks(markdown, local, () => "New")).toBe(
      [
        "Live [New](cocode-thread://v1/t1), literal `[old](cocode-thread://v1/t1)`.",
        "```md",
        "<cocode-thread://v2/local/t1>",
        "```",
        "After [New](cocode-thread://v2/local/t1)",
      ].join("\n"),
    );
    const nested = [
      "> > ```md",
      ">> <cocode-thread://v2/local/t1>",
      ">>```",
      "> > <cocode-thread://v2/local/t1>",
    ];
    expect(relabelThreadLinks(nested.join("\n"), local, () => "New")).toBe(
      [...nested.slice(0, 3), "> > [New](cocode-thread://v2/local/t1)"].join("\n"),
    );
    const deepNested = "> > > > > ```\n> > > > > <cocode-thread://v2/local/t1> ```";
    expect(relabelThreadLinks(deepNested, local, () => "New")).toBe(deepNested);
    const labels: Array<string | undefined> = [];
    const separated = "[Label\u2028> > example](cocode-thread://v1/t1)";
    expect(replaceThreadLinks(separated, (_link, label) => void labels.push(label))).toBe(
      separated,
    );
    expect(labels).toEqual(["Label\u2028> > example"]);
    for (const escaped of [
      "\\``<cocode-thread://v2/env-1/t1>`",
      "\\```<cocode-thread://v2/env-1/t1>``",
    ]) {
      expect(threadLinkRefs(escaped, local)).toEqual([]);
    }
    const indented = "    <cocode-thread://v2/local/demo>\n\nSee <cocode-thread://v2/local/prose>";
    expect(threadLinkRefs(indented, local)).toEqual([ref("local", "prose")]);
    expect(relabelThreadLinks(indented, local, () => "New")).toBe(
      "    <cocode-thread://v2/local/demo>\n\nSee [New](cocode-thread://v2/local/prose)",
    );
    expect(relabelThreadLinks("\t<cocode-thread://v2/local/demo>", local, () => "New")).toBe(
      "\t<cocode-thread://v2/local/demo>",
    );
    expect(relabelThreadLinks(">     <cocode-thread://v2/local/demo>", local, () => "New")).toBe(
      ">     <cocode-thread://v2/local/demo>",
    );
    expect(
      relabelThreadLinks("Intro\n    <cocode-thread://v2/local/prose>", local, () => "New"),
    ).toBe("Intro\n    [New](cocode-thread://v2/local/prose)");
    for (const eol of ["\n", "\r\n", "\r"]) {
      const unclosed = `Open \`tick${eol}${eol}See <cocode-thread://v2/local/t1> \``;
      expect(threadLinkRefs(unclosed, local)).toEqual([ref("local", "t1")]);
      const closed = `Open \`tick${eol}See <cocode-thread://v2/local/t1> \``;
      expect(threadLinkRefs(closed, local)).toEqual([]);
    }
    // Code spans and autolinks bind tighter than link brackets.
    for (const literal of [
      "See [label `](cocode-thread://v2/local/t1)`",
      "[see <https://example.com/a](cocode-thread://v2/local/t1)>",
    ]) {
      expect(relabelThreadLinks(literal, local, () => "New")).toBe(literal);
    }
    expect(
      relabelThreadLinks("Intro\n    <cocode-thread://v2/local/prose>", local, () => "New"),
    ).toBe("Intro\n    [New](cocode-thread://v2/local/prose)");
  });

  it("reads fences next to lists as Markdown does", () => {
    const link = (id: string) => `<cocode-thread://v2/local/${id}>`;
    const refs = (lines: string[]) =>
      threadLinkRefs(lines.join("\n"), local).map(({ threadId }) => threadId);
    expect(refs(["- See " + link("item"), "```", link("code"), "```", link("after")])).toEqual([
      "item",
      "after",
    ]);
    // A list item's own fence ends with the item, so the next column-one fence opens new code.
    expect(refs(["- ```", "  " + link("code"), link("prose"), "```", link("late")])).toEqual([
      "prose",
    ]);
    // An HTML block runs to the next blank line and takes the first fence marker with it.
    expect(refs(["<div>", "```", "</div>", "", "- " + link("item"), "```", link("code")])).toEqual([
      "item",
    ]);
  });

  it("lists the threads a message's links can name, outside code", () => {
    expect(
      threadLinkRefs(
        "<cocode-thread://v2/there/t1> [a](cocode-thread://v1/t%3A2) `<cocode-thread://v2/code/cocode>`",
        local,
      ),
    ).toEqual([ref("there", "t1"), ref("local", "t%3A2"), ref("local", "t:2")]);
  });

  it("lists a message's thread links on runtimes whose matchAll omits named groups, such as Hermes", () => {
    const matchAll = String.prototype.matchAll;
    using _hermes = vi.spyOn(String.prototype, "matchAll").mockImplementation(function (
      this: string,
      regexp: RegExp,
    ) {
      return matchAll.call(this, regexp).map((match) => {
        delete match.groups;
        return match;
      });
    });
    expect(
      threadLinkRefs("<cocode-thread://v2/local/t1> [a](cocode-thread://v2/there/t2)", local),
    ).toEqual([ref("local", "t1"), ref("there", "t2")]);
  });

  it("writes a titleless autolink that opens that exact thread", () => {
    const link = formatThreadLink(ref("env-1", "thread:delegated-task:mcp%3A1"));
    expect(link).toBe("<cocode-thread://v2/env-1/thread:delegated-task:mcp%3A1>");
    expect(parseThreadLinkHref(link.slice(1, -1))).toEqual(
      ref("env-1", "thread:delegated-task:mcp%3A1"),
    );
  });
});

describe("hosted thread links", () => {
  it("escapes every id character a sentence or path could claim, and reads it back", () => {
    const thread = ref("env.1", "thread:delegated/mcp%3A1.");
    const link = hostedThreadLink(thread);
    expect(link).toBe(
      "https://code.comonad.co.uk/threads/env%2E1/thread%3Adelegated%2Fmcp%253A1%2E",
    );
    expect(parseThreadLinkHref(link)).toEqual({ ...thread, hosted: true });
    expect(hostedThreadLink(thread, "https://preview.code.comonad.co.uk/")).toMatch(
      /^https:\/\/preview\.code\.comonad\.co\.uk\/threads\//,
    );

    const literal = ref("local", "task%3A1");
    const literalUrl = hostedThreadLink(literal);
    expect(literalUrl).toBe("https://code.comonad.co.uk/threads/local/task%253A1");
    expect(threadLinkCandidates(parseThreadLinkHref(literalUrl)!, local)).toEqual([literal]);
    expect(threadLinkRefs(literalUrl, local)).toEqual([literal]);
    expect(relabelThreadLinks(literalUrl, local, titlesIn({ local: { "task:1": "Other" } }))).toBe(
      "Thread no longer available",
    );
    expect(
      relabelThreadLinks(
        literalUrl,
        local,
        titlesIn({ local: { "task%3A1": "Literal", "task:1": "Other" } }),
      ),
    ).toBe("[Literal](cocode-thread://v2/local/task%3A1)");
  });

  it("reads only a bare thread path on the hosted app", () => {
    expect(parseThreadLinkHref("https://code.comonad.co.uk/threads/env-1/thread-1")).toEqual({
      ...ref("env-1", "thread-1"),
      hosted: true,
    });
    expect(parseThreadLinkHref("https://code.comonad.co.uk/threads/env.1/task.foo")).toEqual({
      ...ref("env.1", "task.foo"),
      hosted: true,
    });
    expect(parseThreadLinkHref("https://code.comonad.co.uk/threads/local/task.")).toBeNull();
    expect(
      parseThreadLinkHref("https://code.comonad.co.uk/threads/env-1/thread-1?prompt=go"),
    ).toBeNull();
    expect(
      parseThreadLinkHref("https://code.comonad.co.uk/threads/env-1/thread-1/extra"),
    ).toBeNull();
    expect(parseThreadLinkHref("https://code.comonad.co.uk/threads/env-1")).toBeNull();
    expect(parseThreadLinkHref("https://code.comonad.co.uk/env-1/thread-1")).toBeNull();
    expect(parseThreadLinkHref("https://evil.test/threads/env-1/thread-1")).toBeNull();
  });

  it("[control:sync-fix-52410] titles hosted links and keeps sentence punctuation", () => {
    const title = titlesIn({ there: { t1: "There" }, local: { "task.foo": "Dotted" } });
    expect(
      relabelThreadLinks(
        [
          "See https://code.comonad.co.uk/threads/there/t1.",
          String.raw`See https://code.comonad.co.uk/threads/there/t1\.`,
          "See https://code.comonad.co.uk/threads/local/task.foo.",
          "Did you check https://code.comonad.co.uk/threads/there/t1?",
          "(https://code.comonad.co.uk/threads/there/t1?)",
          "https://code.comonad.co.uk/threads/there/t1?.x",
          "[old](https://code.comonad.co.uk/threads/there/t1)",
          "<https://code.comonad.co.uk/threads/there/t1>",
          "`https://code.comonad.co.uk/threads/there/t1`",
          "https://code.comonad.co.uk/threads/there/t1?prompt=go",
          "https://code.comonad.co.uk/threads/local/task.foo?prompt=go",
          "https://code.comonad.co.uk/threads/local/task.foo/extra",
        ].join("\n"),
        local,
        title,
      ),
    ).toBe(
      [
        "See [There](cocode-thread://v2/there/t1).",
        String.raw`See [There](cocode-thread://v2/there/t1)\.`,
        "See [Dotted](cocode-thread://v2/local/task.foo).",
        "Did you check [There](cocode-thread://v2/there/t1)?",
        "([There](cocode-thread://v2/there/t1)?)",
        "https://code.comonad.co.uk/threads/there/t1?.x",
        "[There](cocode-thread://v2/there/t1)",
        "[There](cocode-thread://v2/there/t1)",
        "`https://code.comonad.co.uk/threads/there/t1`",
        "https://code.comonad.co.uk/threads/there/t1?prompt=go",
        "https://code.comonad.co.uk/threads/local/task.foo?prompt=go",
        "https://code.comonad.co.uk/threads/local/task.foo/extra",
      ].join("\n"),
    );
    expect(
      relabelThreadLinks("https://code.comonad.co.uk/threads/there/t1", local, () => undefined),
    ).toBe("Thread on another machine");
    expect(threadLinkRefs("Open https://code.comonad.co.uk/threads/there/t%3A1", local)).toEqual([
      ref("there", "t:1"),
    ]);
    expect(threadLinkRefs("https://code.comonad.co.uk/threads/local/task.foo", local)).toEqual([
      ref("local", "task.foo"),
    ]);
    expect(
      threadLinkRefs("https://code.comonad.co.uk/threads/local/task.foo?prompt=go", local),
    ).toEqual([]);
  });

  it("leaves a hosted link that is part of another link as written", () => {
    const hosted = "https://code.comonad.co.uk/threads/there/t1";
    const relabeled = "[There](cocode-thread://v2/there/t1)";
    const title = titlesIn({ there: { t1: "There" } });
    for (const [markdown, expected] of [
      [`https://example.com/?next=${hosted}`],
      [`[Example](https://example.com/?next=${hosted})`],
      [`[ ${hosted} ](https://example.com)`],
      [`[${hosted}](<https://example.com/a b> "Title")`],
      [`[${hosted}](cocode-thread://v2/local/id "Title")`],
      [`[a](https://example.com/x_(y)) ${hosted}`, `[a](https://example.com/x_(y)) ${relabeled}`],
      [`(${hosted}) **${hosted}**`, `(${relabeled}) **${relabeled}**`],
      [`[[[ [old](${hosted})`, `[[[ ${relabeled}`],
      [`\\\\[old](${hosted})`, `\\\\${relabeled}`],
      [`\\\\\\\\[old](${hosted})`, `\\\\\\\\${relabeled}`],
      [`\\[old](${hosted})`],
      [`\\[ ${hosted} ](https://example.com)`, `\\[ ${relabeled} ](https://example.com)`],
      ["\\[old](cocode-thread://v2/there/t1) \\<cocode-thread://v2/there/t1>"],
    ] as const) {
      expect(relabelThreadLinks(markdown, local, title)).toBe(expected ?? markdown);
      expect(threadLinkRefs(markdown, local)).toEqual(
        expected === undefined ? [] : [ref("there", "t1")],
      );
    }
  });
  it("[control:sync-fix-50322] leaves brackets inside code and autolinks to the Markdown parser", () => {
    for (const literal of [
      "See [label `](cocode-thread://v2/local/t1)`",
      "[see <https://example.com/a](cocode-thread://v2/local/t1)>",
    ]) {
      expect(relabelThreadLinks(literal, local, () => "New")).toBe(literal);
    }
    expect(
      relabelThreadLinks(
        "Note [x `a](b)` see <cocode-thread://v2/local/t1> in `src/app.ts`",
        local,
        () => "New",
      ),
    ).toBe("Note [x `a](b)` see [New](cocode-thread://v2/local/t1) in `src/app.ts`");
  });
  it("[control:sync-fix-52333] keeps a title's pipes and dollar signs literal in a table cell with math on", () => {
    const title = "Audit | Fix $x + 1$ bug";
    const link = formatThreadLink(ref("there", "t1"), title);
    const table = parseMarkdownWithMath(`| Thread | Status |\n| --- | --- |\n| ${link} | done |`);
    expect(table.children[0]).toMatchObject({
      type: "table",
      children: [
        {},
        {
          children: [
            { children: [{ type: "link", children: [{ type: "text", value: title }] }] },
            { children: [{ type: "text", value: "done" }] },
          ],
        },
      ],
    });
    expect(threadLinkLabelText(link.slice(1, link.indexOf("](")))).toBe(title);
  });
  it("[control:sync-fix-53366] keeps thread URLs in longer destinations and inside tag attributes intact", () => {
    const title = titlesIn({ there: { t1: "There" } });
    expect(
      relabelThreadLinks(
        [
          "https://code.comonad.co.uk/threads/local/mcp:launch:1234",
          "https://code.comonad.co.uk/threads/there/t1+extra https://code.comonad.co.uk/threads/there/t1&a=1",
          "https://code.comonad.co.uk/threads/there/t1;v=2 https://code.comonad.co.uk/threads/there/t1!v2",
          "[https://code.comonad.co.uk/threads/there/t1] https://code.comonad.co.uk/threads/there/t1。",
          'https://code.comonad.co.uk/threads/there/t1&amp; https://code.comonad.co.uk/threads/there/t1<a title="https://code.comonad.co.uk/threads/there/t1">x</a>',
          "“https://code.comonad.co.uk/threads/there/t1” https://code.comonad.co.uk/threads/there/t1’s https://code.comonad.co.uk/threads/there/t1… https://code.comonad.co.uk/threads/there/t1🎉",
        ].join("\n"),
        local,
        title,
      ),
    ).toBe(
      [
        "https://code.comonad.co.uk/threads/local/mcp:launch:1234",
        "https://code.comonad.co.uk/threads/there/t1+extra https://code.comonad.co.uk/threads/there/t1&a=1",
        "https://code.comonad.co.uk/threads/there/t1;v=2 https://code.comonad.co.uk/threads/there/t1!v2",
        "[[There](cocode-thread://v2/there/t1)] [There](cocode-thread://v2/there/t1)。",
        '[There](cocode-thread://v2/there/t1)&amp; [There](cocode-thread://v2/there/t1)<a title="https://code.comonad.co.uk/threads/there/t1">x</a>',
        "“[There](cocode-thread://v2/there/t1)” [There](cocode-thread://v2/there/t1)’s [There](cocode-thread://v2/there/t1)… [There](cocode-thread://v2/there/t1)🎉",
      ].join("\n"),
    );
    expect(
      threadLinkRefs("|a|\n|-|\n|https://code.comonad.co.uk/threads/local/t1|", local),
    ).toEqual([ref("local", "t1")]);
  });
  it("[control:sync-fix-53431] reads either thread route on an app origin, and nothing else there", () => {
    const origins = ["https://cocode.example.com:8443"];
    const uuid = "0b9f6c1e-3d52-4c7a-9e18-5f2a7d40c6b3";
    for (const [path, environmentId] of [
      ["/threads/env-1/thread-1", "env-1"],
      [`/${uuid}/thread-1`, uuid],
    ]) {
      expect(parseThreadLinkHref(`https://cocode.example.com:8443${path}`, origins)).toEqual({
        environmentId,
        threadId: "thread-1",
        hosted: true,
      });
      expect(parseThreadLinkHref(`https://cocode.example.com:8443${path}`)).toBeNull();
      expect(parseThreadLinkHref(`https://cocode.example.com:9443${path}`, origins)).toBeNull();
      expect(parseThreadLinkHref(`https://cocode.example.com:8443${path}?x=1`, origins)).toBeNull();
    }
    const exact = parseThreadLinkHref(`https://cocode.example.com:8443/${uuid}/a%253A1`, origins);
    expect(exact && threadLinkCandidates(exact, local)).toEqual([ref(uuid, "a%3A1")]);
    for (const path of [
      "/api/environment",
      "/settings/about",
      "/draft/draft-1",
      "/build-shelf/Reader-a1b2.apk",
      "/build-shelf/manual",
      `/${uuid}/b/c`,
      "/a/b/c",
      "/projects/demo",
      "/attachments/image",
      "/mcp/apps",
      "/threads/only-env",
    ]) {
      expect(parseThreadLinkHref(`https://cocode.example.com:8443${path}`, origins)).toBeNull();
    }
  });

  it("resolves thread links after script punctuation that ends another URL", () => {
    const title = titlesIn({ e1: { t1: "One", t2: "Two", "thread:_review_:0": "Review" } });
    const relabel = (markdown: string) => relabelThreadLinks(markdown, local, title);
    const one = "https://code.comonad.co.uk/threads/e1/t1";
    const two = "https://code.comonad.co.uk/threads/e1/t2";
    for (const [source, expected] of [
      [
        `请看${one}、${two}。`,
        "请看[One](cocode-thread://v2/e1/t1)、[Two](cocode-thread://v2/e1/t2)。",
      ],
      [
        `见www.example.com/a.b（${two}）`,
        "见www.example.com/a.b（[Two](cocode-thread://v2/e1/t2)）",
      ],
      [
        `انظر https://example.com،${two}؟`,
        "انظر https://example.com،[Two](cocode-thread://v2/e1/t2)؟",
      ],
      [
        `**https://example.com**、${two}`,
        "**https://example.com**、[Two](cocode-thread://v2/e1/t2)",
      ],
      [
        "https://example.com、cocode-thread://v2/e1/thread:_review_:0。",
        "https://example.com、[Review](cocode-thread://v2/e1/thread:_review_:0)。",
      ],
      // A definition switches to the full document grammar.
      [
        `> https://example.com、${two}\n\n[ref]: https://example.org`,
        "> https://example.com、[Two](cocode-thread://v2/e1/t2)\n\n[ref]: https://example.org",
      ],
    ] as const) {
      expect(relabel(source)).toBe(expected);
    }
    // Code stays as written. Renderers keep a non-ASCII URL whole, so a link inside it stays too.
    for (const source of [
      `https://example.com、\`${two}\``,
      `https://example.com/中文、${two}。`,
    ]) {
      expect(relabel(source)).toBe(source);
    }
  });
});
