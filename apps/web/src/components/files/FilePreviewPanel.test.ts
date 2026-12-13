import JSZip from "jszip";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { openRtf, openNotebook, openDocument } from "./extendedDocumentPreview";
import { openEpub } from "./epubPreview";
import type { ScopedThreadRef } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import { remapFileCommentAnnotations } from "./fileCommentAnnotations";
import { resolveEditorSelectedLineRange } from "./FileSelectionToolbar";
import {
  resolveFilePreviewPath,
  shouldShowFileExplorer,
  workspaceAssetResource,
} from "./filePreviewMode";

describe("file comment annotations", () => {
  it("keeps an annotation range attached when Pierre remaps its anchor line", () => {
    expect(
      remapFileCommentAnnotations([
        {
          lineNumber: 20,
          metadata: {
            entries: [
              {
                id: "comment-1",
                kind: "comment",
                startLine: 7,
                endLine: 16,
                text: "Keep this guarded.",
              },
            ],
          },
        },
      ]),
    ).toEqual([
      {
        lineNumber: 20,
        metadata: {
          entries: [
            {
              id: "comment-1",
              kind: "comment",
              startLine: 11,
              endLine: 20,
              text: "Keep this guarded.",
            },
          ],
        },
      },
    ]);
  });
});

describe("resolveFilePreviewPath", () => {
  it.each([
    ["/repo/project", null],
    ["/repo/project/", null],
    [".", null],
    [null, null],
    ["/repo/project/src", "/repo/project/src"],
    ["/repo/project/src/main.ts", "/repo/project/src/main.ts"],
    ["src/main.ts", "src/main.ts"],
    ["/repo/project-other", "/repo/project-other"],
  ])("opens %s in the appropriate workspace surface", (path, expected) => {
    const relativePath = resolveFilePreviewPath(path, "/repo/project");
    expect(relativePath).toBe(expected);
    if (expected === null) {
      expect(
        shouldShowFileExplorer({ relativePath, explorerOpen: false, attachmentOpen: false }),
      ).toBe(true);
    }
  });
});

describe("workspaceAssetResource", () => {
  const input = {
    kind: "workspace-file" as const,
    threadRef: {
      environmentId: "env" as ScopedThreadRef["environmentId"],
      threadId: "thread-1" as ScopedThreadRef["threadId"],
    },
    workspaceRoot: "/repo",
    absolutePath: "/repo/docs/index.html",
  };

  // regression: #21067 images outside the workspace load through the host media resource
  it("serves a file outside the workspace as host media and keeps workspace files on workspace access", () => {
    expect(
      workspaceAssetResource({ ...input, absolutePath: "/tmp/screenshots/shot.png", draft: false }),
    ).toEqual({ _tag: "media-file", threadId: "thread-1", path: "/tmp/screenshots/shot.png" });
    expect(workspaceAssetResource({ ...input, draft: false })).toEqual({
      _tag: "workspace-file",
      threadId: "thread-1",
      path: "/repo/docs/index.html",
    });
  });

  it("names the workspace root for a draft, which the server cannot resolve from a thread", () => {
    expect(workspaceAssetResource({ ...input, draft: true })).toEqual({
      _tag: "draft-workspace-file",
      cwd: "/repo",
      path: "/repo/docs/index.html",
    });
    expect(
      workspaceAssetResource({ ...input, absolutePath: "/tmp/screenshots/shot.png", draft: true }),
    ).toEqual({ _tag: "draft-workspace-file", cwd: "/repo", path: "/tmp/screenshots/shot.png" });
  });
});

describe("document preview contents", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).buffer;

  it.each([
    ["a zero-width no-break", String.raw`{\rtf1\ansi kit 42-\zwnbo A}`, "kit 42-\u2060A"],
    [
      "an inherited code page",
      String.raw`{\rtf1\ansi{\fonttbl{\f0\fcharset1 A;}}\ansicpg1251\f0 \'cf\'f0\'e8}`,
      "При",
    ],
    [
      "a reset font charset",
      String.raw`{\rtf1\ansi{\fonttbl{\f0\fcharset204\fcharset1 A;}}\ansicpg1250\f0 \'e8}`,
      "č",
    ],
    [
      "an explicit ANSI font",
      String.raw`{\rtf1\ansi\ansicpg1251{\fonttbl{\f0\fcharset0 A;}}\f0 \'cf\'f0\'e8}`,
      "Ïðè",
    ],
    ["control symbols", String.raw`{\rtf1 Jean\_Luc\-X\~Y}`, "Jean\u2011Luc\u00adX\u00a0Y"],
    [
      "named spaces, joiners and direction marks",
      String.raw`{\rtf1 A\tab B\emspace C\enspace D\qmspace E\zwj F\zwnj G\zwbo H\ltrmark I\rtlmark J}`,
      "A\tB\u2003C\u2002D\u2005E\u200dF\u200cG\u200bH\u200eI\u200fJ",
    ],
    ["a Unicode fallback", String.raw`{\rtf1 Jean\u8209\_Luc}`, "Jean\u2011Luc"],
    [
      "visible text around hidden character formatting",
      String.raw`{\rtf1 A{\v hidden{\v0 B}hidden}C\v hidden\v0 D\v hidden\plain E}`,
      "ABCDE",
    ],
    ["a tracked replacement", String.raw`{\rtf1 aaa{\deleted bbb}{\revised BBB}ccc}`, "aaaBBBccc"],
    [
      "text after a deletion reset",
      String.raw`{\rtf1 A\deleted old\deleted0 B\deleted old\plain C}`,
      "ABC",
    ],
    [
      "text around a deleted Unicode span",
      String.raw`{\rtf1 A{\deleted\uc1\u945\deleted0 old}B}`,
      "AB",
    ],
    [
      "nested table cells",
      String.raw`{\rtf1\ansi\trowd\cellx3000\pard\intbl\itap2 Inner A\nestcell\pard\intbl\itap2 Inner B\nestcell{\*\nesttableprops\trowd\cellx1500\cellx3000\nestrow}\pard\intbl\itap1\cell\row}`,
      "Inner A\tInner B\t",
    ],
  ])("[control:sync-rtf-51667] keeps the text of %s", (_name, source, expected) => {
    const result = openRtf(bytes(source));
    if (result.type !== "document") throw new Error("Expected document");
    expect(requirePresent(result.pages[0]).html.replaceAll(/<[^>]*>/g, "")).toBe(expected);
  });

  it("[control:sync-rtf-50846] decodes Mac Cyrillic RTF text with the Microsoft CP10007 mapping", () => {
    const macCyrillic = String.raw`\'8f\'f0\'e8 \'a2\'b6\'ff`;
    for (const source of [
      String.raw`{\rtf1\ansi\ansicpg10007 ${macCyrillic}}`,
      String.raw`{\rtf1\ansi{\fonttbl{\f0\fcharset89 Mac;}}\f0 ${macCyrillic}}`,
      String.raw`{\rtf1\ansi{\fonttbl{\f0\cpg10007 Mac;}}\f0 ${macCyrillic}}`,
    ]) {
      const result = openRtf(bytes(source));
      if (result.type !== "document") throw new Error("Expected document");
      expect(requirePresent(result.pages[0]).html).toBe("<p data-rtf-whitespace>При ¢∂¤</p>");
    }
  });

  it("[control:sync-rtf-51853] keeps a UTF-8 U+FEFF that starts a formatted run", () => {
    for (const source of [
      String.raw`{\rtf1\ansi\ansicpg65001 A{\b \'ef\'bb\'bfB}}`,
      String.raw`{\rtf1\ansi{\fonttbl{\f0\cpg65001 U;}}\f0 A{\b \'ef\'bb\'bfB}}`,
      String.raw`{\rtf1\ansi\ansicpg65001{\fonttbl{\f0\fcharset1 U;}}\f0 A{\b \'ef\'bb\'bfB}}`,
    ]) {
      const result = openRtf(bytes(source));
      if (result.type !== "document") throw new Error("Expected document");
      expect(requirePresent(result.pages[0]).html).toBe(
        "<p data-rtf-whitespace>A<strong>\uFEFFB</strong></p>",
      );
    }
  });

  it("shows RTF footnotes after the page text", () => {
    // LibreOffice Writer marks the footnote destination with \*; Word does not.
    const libreOffice = String.raw`{\rtf1\ansi{\pard The north region}{{\super \chftn{\*\footnote \chftn\pard\plain \s24\fi-340\li340{
\tab Hold the obsolete value apart.}
}}
}{
 is ready.}
\par }`;
    const word = String.raw`{\rtf1\ansi\pard The shipment left.{\cs16\super \chftn }{\footnote \pard\plain \s15 {\cs16\super \chftn } Inspect the seals.} Finance booked revenue.\par}`;
    const html = (source: string) => {
      const result = openRtf(bytes(source));
      if (result.type !== "document") throw new Error("Expected document");
      return result.pages[0]!.html;
    };
    expect(html(libreOffice)).toBe(
      "<p data-rtf-whitespace>The north region<sup>1</sup> is ready.<br></p><hr><p data-rtf-whitespace><sup>1</sup>\tHold the obsolete value apart.</p>",
    );
    expect(html(word)).toBe(
      "<p data-rtf-whitespace>The shipment left.<sup>1</sup> Finance booked revenue.<br></p><hr><p data-rtf-whitespace><sup>1</sup> Inspect the seals.</p>",
    );
  });

  it("decodes rich text formatting and Unicode without showing hidden destinations", () => {
    const result = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\fonttbl{\f0 Hidden font;}}Hello \b bold\b0\par Unicode: \u945?{\*\unknown hidden\_\emspace\zwj}{\field{\*\fldinst HYPERLINK "https://example.com"}{\fldrslt visible}}}`,
      ),
    );
    expect(result.type).toBe("document");
    if (result.type !== "document") throw new Error("Expected document");
    const html = result.pages[0]!.html;
    expect(html.replaceAll(/<[^>]*>/g, "")).toBe("Hello boldUnicode: αvisible");
    expect(html).toContain("<strong>");
    expect(html).not.toContain("https:");
    const styled = openRtf(
      bytes(
        "{\\rtf1\\ansi\\b \\uc0\\u55357 \\u56960  Launch\\b0  \\i\\uc1\\u-10187?\\u-8904?\\i0}",
      ),
    );
    if (styled.type !== "document") throw new Error("Expected document");
    expect(styled.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><strong>🚀 Launch</strong> <em>𝔸</em></p>",
    );
    const fallbacks = openRtf(bytes("{\\rtf1\\b\\uc1\\u-10179\\_\\uc0\\u-8576 }"));
    if (fallbacks.type !== "document") throw new Error("Expected document");
    expect(fallbacks.pages[0]!.html).toBe("<p data-rtf-whitespace><strong>🚀</strong></p>");
    const escapedBreak = openRtf(bytes("{\\rtf1\\b A\\u66\\\nC\\par D}"));
    if (escapedBreak.type !== "document") throw new Error("Expected document");
    expect(escapedBreak.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><strong>ABC</strong><br><strong>D</strong></p>",
    );
    const underlines = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\ul single} {\uldb double\uldb0  plain} {\ulw words} {\uld dotted} {\ulwave wave} {\ulc1 color}}`,
      ),
    );
    if (underlines.type !== "document") throw new Error("Expected document");
    expect(underlines.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><u>single</u> <u>double</u> plain <u>words</u> <u>dotted</u> <u>wave</u> color</p>",
    );
    const scripts = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\strike old} \strike on\strike0  off \striked1 dbl\striked0  plain x\super 2\nosupersub+H\sub 2\super+\nosupersub O {\sub scoped} \strike\super both\plain  reset}`,
      ),
    );
    if (scripts.type !== "document") throw new Error("Expected document");
    expect(scripts.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><s>old</s> <s>on</s> off <s>dbl</s> plain x<sup>2</sup>+H<sub>2</sub><sup>+</sup>O <sub>scoped</sub> <sup><s>both</s></sup> reset</p>",
    );
  });

  it("resolves scoped ODF namespaces and explicit spreadsheet whitespace", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><o:body><o:spreadsheet><t:table t:name="Accounts &amp; names"><t:table-row><t:table-cell><p xmlns="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:x="urn:oasis:names:tc:opendocument:xmlns:text:1.0">Acc<s x:c="0"/>ount<s/>Name<s x:c="3"/>A<tab/>B<line-break/>C &amp; <![CDATA[&amp;]]></p></t:table-cell></t:table-row></t:table></o:spreadsheet></o:body></o:document-content>',
    );
    const result = await openDocument(archive, "ods");
    if (result.type !== "ods") throw new Error("Expected workbook");
    expect(result.sheets[0]!.name).toBe("Accounts & names");
    expect(requirePresent(result.sheets[0]).rows[0]).toEqual(["Account Name   A\tB\nC & &amp;"]);
  });

  it("reads saved notebook cells and preferred outputs without executing code", () => {
    const result = openNotebook(
      bytes(
        JSON.stringify({
          nbformat: 4,
          metadata: { language_info: { name: "python" } },
          cells: [
            { cell_type: "markdown", source: ["# Results"] },
            {
              cell_type: "code",
              source: ["print(42)"],
              outputs: [
                { output_type: "stream", text: ["\n  "] },
                { output_type: "display_data", data: {} },
                { data: { "text/html": [""] } },
                { data: { "text/html": [], "text/plain": "array fallback" } },
                { data: { "text/html": "", "text/plain": "\u001b[1mstring fallback\u001b[0m" } },
                { data: { "text/html": "  ", "text/plain": "space fallback" } },
                { output_type: "stream", text: ["\u001b[", "32m42\u001b[0m\n"] },
                {
                  output_type: "stream",
                  name: "stderr",
                  text: ["\r 10%|#         |", "\r100%|##########|\n", "done\r\n", "🚀 ready\rX\n"],
                },
                { data: { "text/html": ["<b>Results</b>"], "text/plain": ["Results"] } },
                { output_type: "display_data", data: { "text/markdown": ["| a |\n", "|---|"] } },
                { data: { "text/plain": "plain wins", "text/markdown": "**markdown**" } },
                { data: { "text/plain": "", "text/markdown": "**ready**" } },
                {
                  data: {
                    "text/plain":
                      "\u001b[0m\u001b[2K\u001b[?25l\u001b]0;title\u0007\u001b]0;title\u001b\\",
                    "text/markdown": "ANSI fallback",
                  },
                },
                { output_type: "stream", name: "stdout", text: "Status: 10%" },
                { output_type: "stream", name: "stdout", text: ["\r", "Status: Done\n"] },
                { output_type: "stream", name: "stderr", text: "\rDiagnostic" },
                { output_type: "stream", name: "stdout", text: "Keep this" },
                { output_type: "display_data", data: { "text/plain": "Saved result" } },
                { output_type: "stream", name: "stdout", text: "\rNext" },
                {
                  output_type: "display_data",
                  data: { "text/plain": "\u001b]0;Analysis\u0007Finished\u001b]2;x\u001b\\" },
                },
                { output_type: "stream", name: "stdout", text: "\u001b]0;Run\u0007Streamed" },
                {
                  output_type: "display_data",
                  data: { "text/plain": "\u009d0;C1\u009cEight-bit" },
                },
                {
                  output_type: "display_data",
                  data: { "text/plain": "\u001b]0;Analysis\u009cKept\u0007Done" },
                },
              ],
            },
          ],
        }),
      ),
    );
    expect(result).toEqual({
      type: "notebook",
      language: "python",
      cells: [
        { kind: "markdown", source: "# Results", outputs: [] },
        {
          kind: "code",
          source: "print(42)",
          outputs: [
            { kind: "text", text: "array fallback" },
            { kind: "text", text: "string fallback" },
            { kind: "text", text: "space fallback" },
            { kind: "text", text: "42\n" },
            { kind: "text", text: "100%|##########|\ndone\nX  ready\n" },
            { kind: "html", text: "<b>Results</b>" },
            { kind: "text", text: "| a |\n|---|" },
            { kind: "text", text: "plain wins" },
            { kind: "text", text: "**ready**" },
            { kind: "text", text: "ANSI fallback" },
            { kind: "text", text: "Status: Done\n" },
            { kind: "text", text: "Diagnostic" },
            { kind: "text", text: "Keep this" },
            { kind: "text", text: "Saved result" },
            { kind: "text", text: "Next" },
            { kind: "text", text: "Finished" },
            { kind: "text", text: "Streamed" },
            { kind: "text", text: "Eight-bit" },
            { kind: "text", text: "Kept\u0007Done" },
          ],
        },
      ],
    });
    for (const name of ["", "Питон"]) {
      const blank = { nbformat: 4, metadata: { language_info: { name } }, cells: [] };
      expect(openNotebook(bytes(JSON.stringify(blank)))).toMatchObject({ language: "text" });
    }
    const kernelspec = { name: "python3", display_name: "Python 3", language: "python" };
    for (const [metadata, language] of [
      [{ kernelspec }, "python"],
      [{ language_info: { name: "" }, kernelspec }, "python"],
      [{ language_info: { name: "python" }, kernelspec: { language: "r" } }, "python"],
      [{ kernelspec: { name: "Python3" } }, "python"],
      [{ kernelspec: { name: "julia-1.11", display_name: "Julia 1.11" } }, "julia"],
      [{ kernelspec: { name: "Julia" } }, "julia"],
      [{ language_info: { name: "python" }, kernelspec: { name: "julia-1.11" } }, "python"],
      [{ kernelspec: { name: "juliaish-1.0" } }, "text"],
      [{ kernelspec: { name: { toString: null } } }, "text"],
      [{ language_info: { name: { toString: null } }, kernelspec: { language: "r" } }, "r"],
    ] as const) {
      expect(
        openNotebook(bytes(JSON.stringify({ nbformat: 4, metadata, cells: [] }))),
      ).toMatchObject({ language });
    }
    // IPython traceback frames can omit trailing newlines or place ANSI resets after them.
    const failed = openNotebook(
      bytes(
        JSON.stringify({
          nbformat: 4,
          cells: [
            {
              cell_type: "code",
              source: "fail()",
              outputs: [
                {
                  output_type: "error",
                  traceback: [
                    "-----",
                    "ValueError    Traceback (most recent call last)",
                    "Cell In[1], line 4\n----> 4 fail()\n",
                    "Cell In[1], line 2, in fail()\n----> 2     raise ValueError()\n",
                    "ValueError: preview proof",
                  ],
                },
                {
                  output_type: "error",
                  traceback: [
                    "Traceback (most recent call last):\n",
                    "  Cell In[2], line 5\n    fail()\n",
                    "ValueError: preview proof\n",
                  ],
                },
                {
                  output_type: "error",
                  traceback: [
                    "\u001b[31mTraceback (most recent call last):\n\u001b[0m",
                    "\u001b[38:2::255:0:0mCell In[3], line 1\n----> 1 fail()\n\u001b[0m\u001b[39m",
                    "\u001b[31mValueError: preview proof\n\u001b]0;title\u0007",
                    "final entry",
                  ],
                },
                {
                  output_type: "error",
                  ename: "ZeroDivisionError",
                  evalue: "division by zero",
                  traceback: [],
                },
                {
                  output_type: "error",
                  evalue: "\u001b]0;title\u0007\u001b[31mbad input\u001b[0m",
                  traceback: [],
                },
                {
                  output_type: "error",
                  ename: "RuntimeError",
                  evalue: "kernel reset",
                  traceback: ["\u001b[31m\u001b[0m", "  \n"],
                },
              ],
            },
          ],
        }),
      ),
    );
    if (failed.type !== "notebook") throw new Error("Expected notebook");
    expect(requirePresent(failed.cells[0]).outputs).toEqual([
      {
        kind: "text",
        text: "-----\nValueError    Traceback (most recent call last)\nCell In[1], line 4\n----> 4 fail()\nCell In[1], line 2, in fail()\n----> 2     raise ValueError()\nValueError: preview proof",
      },
      {
        kind: "text",
        text: "Traceback (most recent call last):\n  Cell In[2], line 5\n    fail()\nValueError: preview proof\n",
      },
      {
        kind: "text",
        text: "Traceback (most recent call last):\nCell In[3], line 1\n----> 1 fail()\nValueError: preview proof\nfinal entry",
      },
      { kind: "text", text: "ZeroDivisionError: division by zero" },
      { kind: "text", text: "bad input" },
      { kind: "text", text: "RuntimeError: kernel reset" },
    ]);
    expect(() => openNotebook(bytes('{"nbformat":3,"cells":[]}'))).toThrow(
      expect.objectContaining({ code: "notebook-unsupported" }),
    );
    expect(() =>
      openNotebook(
        bytes(JSON.stringify({ nbformat: 4, cells: Array.from({ length: 501 }, () => ({})) })),
      ),
    ).toThrow(expect.objectContaining({ code: "notebook-unsupported" }));
  });

  it("keeps bold, italic, underline and strikethrough from ODT character styles", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" style:text-underline-style="solid" style:text-line-through-style="solid"/></style:style><style:style style:name="T2" style:family="text"><style:text-properties style:text-underline-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p>A <text:span text:style-name="T1">styled</text:span> <text:span text:style-name="T2">plain</text:span></text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    if (result.type !== "document") throw new Error("Expected document");
    expect(requirePresent(result.pages[0]).html).toBe(
      "<p>A <span><strong><em><u><s>styled</s></u></em></strong></span> <span>plain</span></p>",
    );
  });

  it("resets bold inside an ODT span styled at normal weight", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="N" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style><style:style style:name="I" style:family="text"><style:text-properties fo:font-style="italic"/></style:style></office:automatic-styles><office:body><office:text><text:p><text:span text:style-name="B">Bold <text:span text:style-name="N">normal</text:span> <text:span text:style-name="I">inherited</text:span> bold</text:span></text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    if (result.type !== "document") throw new Error("Expected document");
    expect(requirePresent(result.pages[0]).html).toBe(
      "<p><span><strong>Bold <span data-odf-normal-weight>normal</span> <span><em>inherited</em></span> bold</strong></span></p>",
    );
  });

  it("resets italic inside an ODT span styled at normal font style", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="I" style:family="text"><style:text-properties fo:font-style="italic"/></style:style><style:style style:name="N" style:family="text"><style:text-properties fo:font-style="normal"/></style:style></office:automatic-styles><office:body><office:text><text:p><text:span text:style-name="I">Italic <text:span text:style-name="N">upright</text:span> italic</text:span></text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    if (result.type !== "document") throw new Error("Expected document");
    expect(requirePresent(result.pages[0]).html).toBe(
      "<p><span><em>Italic <span data-odf-normal-style>upright</span> italic</em></span></p>",
    );
  });

  it("keeps bold, italic and underline set by ODT paragraph styles", async () => {
    // LibreOffice writes these for a bold Table Heading or Title paragraph, or a paragraph styled in HTML.
    const archive = new JSZip()
      .file(
        "styles.xml",
        '<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:styles><style:style style:name="Title" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style></office:styles></office:document-styles>',
      )
      .file(
        "content.xml",
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Title"><style:text-properties fo:font-style="italic" style:text-underline-style="solid"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Title">Bold</text:p><text:p text:style-name="P1">Both</text:p></office:text></office:body></office:document-content>',
      );
    const result = await openDocument(archive, "odt");
    if (result.type !== "document") throw new Error("Expected document");
    expect(requirePresent(result.pages[0]).html).toBe(
      "<p><strong>Bold</strong></p><p><strong><em><u>Both</u></em></strong></p>",
    );
  });

  const odfNamespaces =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';

  async function odfPage(kind: "odt" | "odp", body: string, automatic = "", styles = "") {
    const page =
      kind === "odt"
        ? `<office:text>${body}</office:text>`
        : `<office:presentation><draw:page>${body}</draw:page></office:presentation>`;
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content ${odfNamespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body>${page}</office:body></office:document-content>`,
    );
    if (styles)
      archive.file(
        "styles.xml",
        `<office:document-styles ${odfNamespaces}>${styles}</office:document-styles>`,
      );
    const result = await openDocument(archive, kind);
    if (result.type !== "document") throw new Error("Expected document");
    return requirePresent(result.pages[0]).html;
  }

  it("[control:sync-odf-50214] omits hidden and print-only ODP layers from the screen", async () => {
    const frames = ["Layout", "Draft", "Handout", "Other"]
      .map(
        (layer) =>
          `<draw:frame draw:layer="${layer}"><draw:text-box><text:p>${layer}</text:p></draw:text-box></draw:frame>`,
      )
      .join("");
    const layers =
      '<office:master-styles><draw:layer-set><draw:layer draw:name="Layout" draw:display="screen"/><draw:layer draw:name="Draft" draw:display="none"/><draw:layer draw:name="Handout" draw:display="printer"/></draw:layer-set></office:master-styles>';
    expect(await odfPage("odp", frames, "", layers)).toBe("<p>Layout</p><p>Other</p>");
    expect(await odfPage("odp", frames)).toBe(
      "<p>Layout</p><p>Draft</p><p>Handout</p><p>Other</p>",
    );
  });

  const decoratedParagraph =
    '<style:style style:name="Marked" style:family="paragraph"><style:text-properties style:text-underline-style="solid" style:text-line-through-style="solid"/></style:style>';

  it("[control:sync-odf-50536] stops and resumes ODT decorations around a plain span", async () => {
    const html = await odfPage(
      "odt",
      '<text:p text:style-name="Marked">Before <text:span text:style-name="Plain">plain</text:span> after</text:p>',
      decoratedParagraph +
        '<style:style style:name="Plain" style:family="text"><style:text-properties style:text-line-through-style="none" style:text-underline-style="none"/></style:style>',
    );
    expect(html).toBe("<p><u><s>Before </s></u><span>plain</span><u><s> after</s></u></p>");
  });

  it("[control:sync-odf-50952] keeps underline when a nested ODT span cancels strikethrough", async () => {
    const html = await odfPage(
      "odt",
      '<text:p text:style-name="Marked"><text:span><text:span text:style-name="Keep">nested<text:s/>word</text:span></text:span><text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Note</text:p></text:note-body></text:note></text:p>',
      decoratedParagraph +
        '<style:style style:name="Keep" style:family="text"><style:text-properties style:text-line-through-style="none"/></style:style>',
    );
    expect(html).toBe(
      "<p><span><span><u>nested</u><u><span data-odf-whitespace> </span></u><u>word</u></span></span><u><s><sup>1</sup></s></u></p><hr><p><sup>1</sup>Note</p>",
    );
  });

  const frame = "<draw:frame><draw:text-box><text:p>Inside</text:p></draw:text-box></draw:frame>";
  const boldParagraph =
    '<style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-weight="bold" style:text-underline-style="solid"/></style:style>';

  it("[control:sync-odf-50928] keeps a text box outside the marks of its ODT paragraph", async () => {
    const html = await odfPage(
      "odt",
      `<text:p text:style-name="Bold">${frame}After</text:p>`,
      boldParagraph,
    );
    expect(html).toBe("<p><p>Inside</p><strong><u>After</u></strong></p>");
  });

  it("[control:sync-odf-51452] inherits ODP shape text weight from a common graphic style", async () => {
    const html = await odfPage(
      "odp",
      '<draw:custom-shape draw:style-name="Blue"><text:p>Label</text:p></draw:custom-shape>',
      '<style:style style:name="Blue" style:family="graphic" style:parent-style-name="Filled"/>',
      '<office:styles><style:style style:name="Filled" style:family="graphic" style:parent-style-name="Shapes"/><style:style style:name="Shapes" style:family="graphic"><style:text-properties fo:font-weight="bold"/></style:style></office:styles>',
    );
    expect(html).toBe("<strong><p>Label</p></strong>");
  });

  const emphasis =
    '<style:style style:name="Emphasis" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic"/></style:style>';

  it("[control:sync-odf-51496] keeps an ODT text box outside the marks of its span", async () => {
    const html = await odfPage(
      "odt",
      `<text:p><text:span text:style-name="Emphasis">Before${frame}<text:s/>after</text:span></text:p>`,
      emphasis,
    );
    expect(html).toBe(
      "<p><span><strong><em>Before</em></strong><p>Inside</p><strong><em><span data-odf-whitespace> </span>after</em></strong></span></p>",
    );
  });

  it("[control:sync-odf-51545] uses the ODP title style and ignores its bullet properties", async () => {
    const html = await odfPage(
      "odp",
      '<draw:frame presentation:style-name="Title"><draw:text-box><text:p>Results</text:p></draw:text-box></draw:frame>',
      '<style:style style:name="Title" style:family="presentation" style:parent-style-name="Base"/>',
      '<office:styles><style:style style:name="Base" style:family="presentation"><style:graphic-properties><text:list-style><text:list-level-style-bullet text:level="1"><style:text-properties fo:font-style="italic"/></text:list-level-style-bullet></text:list-style></style:graphic-properties><style:text-properties fo:font-weight="bold"/></style:style></office:styles>',
    );
    expect(html).toBe("<strong><p>Results</p></strong>");
  });

  it("[control:sync-odf-51630] inherits and resets ODP shape decorations and script", async () => {
    const html = await odfPage(
      "odp",
      '<draw:custom-shape draw:style-name="Price"><text:p>Old</text:p><text:p text:style-name="Reset">New</text:p></draw:custom-shape><draw:frame presentation:style-name="Raised"><draw:text-box><text:p>A<text:span text:style-name="Base">B</text:span></text:p></draw:text-box></draw:frame>',
      '<style:style style:name="Price" style:family="graphic"><style:text-properties style:text-underline-style="solid" style:text-line-through-style="solid" style:text-position="sub 58%"/></style:style>' +
        '<style:style style:name="Reset" style:family="paragraph"><style:text-properties style:text-underline-style="none" style:text-line-through-style="none" style:text-position="0%"/></style:style>' +
        '<style:style style:name="Raised" style:family="presentation"><style:text-properties style:text-position="33%"/></style:style>' +
        '<style:style style:name="Base" style:family="text"><style:text-properties style:text-position="0%"/></style:style>',
    );
    expect(html).toBe(
      "<p><sub><u><s>Old</s></u></sub></p><p>New</p><p><sup>A</sup><span>B</span></p>",
    );
  });

  it("[control:sync-odf-52340] isolates ODT frames inside links and spans from paragraph marks", async () => {
    const html = await odfPage(
      "odt",
      `<text:p text:style-name="Bold">A<text:a xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#B">link${frame}more</text:a><text:span text:style-name="Emphasis">${frame}</text:span>end</text:p>` +
        `<text:p text:style-name="Bold"><text:span>Before${frame}after</text:span></text:p>`,
      boldParagraph + emphasis,
    );
    expect(html).toBe(
      "<p><strong><u>A</u><u>link</u></strong><p>Inside</p><strong><u>more</u></strong><span><p>Inside</p></span><strong><u>end</u></strong></p>" +
        "<p><span><strong><u>Before</u></strong><p>Inside</p><strong><u>after</u></strong></span></p>",
    );
  });

  it("[control:sync-odf-52778] continues ODT numbering past nested list wrappers", async () => {
    const nested = "<text:list><text:list-item><text:p>Sub</text:p></text:list-item></text:list>";
    const html = await odfPage(
      "odt",
      `<text:list text:style-name="Steps"><text:list-item>${nested}</text:list-item><text:list-item><text:p>Three</text:p></text:list-item><text:list-item>${nested}</text:list-item><text:list-item><text:p>Four</text:p></text:list-item></text:list>` +
        `<text:list text:style-name="Steps" text:continue-numbering="true" xml:id="second"><text:list-item text:start-value="19">${nested}</text:list-item><text:list-item><text:p>Five</text:p></text:list-item></text:list>` +
        `<text:list text:style-name="Steps" text:continue-list="second"><text:list-item><text:p>Six</text:p></text:list-item><text:list-item text:start-value="7"><text:p>Seven</text:p>${nested}</text:list-item></text:list>`,
      '<text:list-style style:name="Steps"><text:list-level-style-number text:level="1" text:start-value="2" style:num-format="1"/><text:list-level-style-number text:level="2" style:num-format="a"/></text:list-style>',
    );
    const sublist = '<ol type="a"><li><p>Sub</p></li></ol>';
    expect(html).toBe(
      `<ol start="3">${sublist}<li><p>Three</p></li>${sublist}<li><p>Four</p></li></ol>` +
        `<ol start="5">${sublist}<li><p>Five</p></li></ol>` +
        `<ol start="6"><li><p>Six</p></li><li value="7"><p>Seven</p>${sublist}</li></ol>`,
    );
  });

  it("keeps indented ODP bullets at their own list level", async () => {
    const html = await odfPage(
      "odp",
      "<text:list><text:list-item><text:soft-page-break/><text:list><text:list-item><text:p>Indented</text:p></text:list-item></text:list></text:list-item><text:list-item><text:p>Top</text:p></text:list-item></text:list>",
    );
    expect(html).toBe("<ul><ul><li><p>Indented</p></li></ul><li><p>Top</p></li></ul>");
  });

  it("[control:sync-odf-52866] hides only ODT markers with an explicit empty number format", async () => {
    const html = await odfPage(
      "odt",
      '<text:list text:style-name="Steps"><text:list-item><text:p>Note</text:p><text:list><text:list-item><text:p>Letter</text:p></text:list-item></text:list></text:list-item></text:list><text:list><text:list-item><text:p>Bullet</text:p></text:list-item></text:list>',
      '<text:list-style style:name="Steps"><text:list-level-style-number text:level="1" style:num-format=""/><text:list-level-style-number text:level="2" style:num-format="a"/></text:list-style>',
    );
    expect(html).toBe(
      '<ul data-odf-unmarked><li><p>Note</p><ol type="a"><li><p>Letter</p></li></ol></li></ul><ul><li><p>Bullet</p></li></ul>',
    );
  });

  it("[control:sync-odf-53278] omits zero ODT spaces without accepting invalid repeats", async () => {
    expect(await odfPage("odt", '<text:p>A<text:s text:c="0"/>B<text:s/>C</text:p>')).toBe(
      "<p>AB<span data-odf-whitespace> </span>C</p>",
    );
    for (const count of ["", " ", "-1"]) {
      await expect(
        odfPage("odt", `<text:p><text:s text:c="${count}"/></text:p>`),
      ).rejects.toMatchObject({
        code: "repeated-content-invalid",
      });
    }
    await expect(
      odfPage(
        "odt",
        '<table:table xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><table:table-row><table:table-cell table:number-columns-repeated="0"><text:p>A</text:p></table:table-cell></table:table-row></table:table>',
      ),
    ).rejects.toMatchObject({ code: "repeated-content-invalid" });
  });

  it("bounds repeated OpenDocument spreadsheet cells and keeps sheet names and values", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Budget"><table:table-row table:number-rows-repeated="999999999"><table:table-cell table:number-columns-repeated="999999999"><text:p>Research &amp; design</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "ods");
    expect(result.type).toBe("ods");
    if (result.type !== "ods") throw new Error("Expected workbook");
    expect(result.sheets[0]!.name).toBe("Budget");
    expect(result.sheets[0]!.truncated).toBe(true);
    expect(result.sheets[0]!.rows).toHaveLength(500);
    expect(result.sheets[0]!.rows[0]).toHaveLength(50);
    expect(result.sheets[0]!.rows[0]![0]).toBe("Research & design");
  });

  it("reads an ODS time cell that has no display paragraph", async () => {
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet><table:table table:name="Values"><table:table-row><table:table-cell office:value-type="time" office:time-value="PT03H30M00S"></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`,
    );
    const result = await openDocument(archive, "ods");
    if (result.type !== "ods") throw new Error("Expected workbook");
    expect(requirePresent(result.sheets[0]).rows).toEqual([["PT03H30M00S"]]);
  });

  const approved = "<text:p>Approved <text:span>now</text:span></text:p>";
  const approvedRow = `<tr>${"<td><p>Approved <span>now</span></p></td>".repeat(2)}</tr>`;
  it.each([
    [
      "expands",
      `<table:table-row>${`<table:table-cell>${approved}</table:table-cell>`.repeat(2)}</table:table-row><table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="2">${approved}</table:table-cell></table:table-row>`,
      approvedRow.repeat(3),
    ],
    [
      "bounds",
      '<table:table-row table:number-rows-repeated="999999999"><table:table-cell table:number-columns-repeated="999999999"><text:p>x</text:p></table:table-cell></table:table-row>',
      `<tr>${"<td><p>x</p></td>".repeat(50)}</tr>`.repeat(500),
    ],
  ])("%s repeated ODT table rows and cells", async (_, rows, html) => {
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><table:table><table:table-column table:number-columns-repeated="2"/>${rows}</table:table></office:text></office:body></office:document-content>`,
    );
    const result = await openDocument(archive, "odt");
    if (result.type !== "document") throw new Error("Expected document");
    expect(result.pages[0]?.html).toBe(`<table>${html}</table>`);
  });

  // LibreOffice writes every index as the templates it was built from, then the built index.
  const indexes = [
    "table-of-content",
    "illustration-index",
    "table-index",
    "object-index",
    "user-index",
    "alphabetical-index",
    "bibliography",
  ].map(
    (name) =>
      `<text:${name}><text:${name}-source><text:index-title-template>Index</text:index-title-template><text:${name}-entry-template><text:index-entry-text/><text:index-entry-span>: </text:index-entry-span><text:index-entry-page-number/></text:${name}-entry-template></text:${name}-source><text:index-body><text:index-title><text:p>Index</text:p></text:index-title><text:p>Field notes: 1</text:p></text:index-body></text:${name}>`,
  );
  it.each(["odt", "odp"] as const)(
    "[control:sync-text-52059] reads %s text and rejects unsupported XML",
    async (kind) => {
      const archive = new JSZip().file(
        "content.xml",
        `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"><office:body>${kind === "odt" ? `<office:text><text:p>Field notes<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>\n  <text:p>Sourced on site</text:p></text:note-body></text:note> today<text:note text:id="edn1" text:note-class="endnote"><text:note-citation>i</text:note-citation><text:note-body><text:h>Appendix</text:h></text:note-body></text:note></text:p>${indexes.join("")}</office:text>` : '<draw:page draw:name="Overview"><text:h>Launch plan</text:h><presentation:notes><draw:frame><draw:text-box><text:p>Speaker only</text:p></draw:text-box></draw:frame></presentation:notes></draw:page>'}</office:body></office:document-content>`,
      );
      const result = await openDocument(archive, kind);
      expect(result.type).toBe("document");
      if (result.type !== "document") throw new Error("Expected document");
      expect(result.pages[0]!.html).toContain(kind === "odt" ? "Field notes" : "Launch plan");
      expect(requirePresent(result.pages[0]).html).not.toContain("Speaker only");
      if (kind === "odt")
        expect(requirePresent(result.pages[0]).html).toBe(
          `<p>Field notes<sup>1</sup> today<sup>i</sup></p>${"<p>Index</p><p>Field notes: 1</p>".repeat(indexes.length)}<hr><p><sup>1</sup>Sourced on site</p><p><sup>i</sup></p><h2>Appendix</h2>`,
        );
      for (const source of [
        '<!DOCTYPE x [<!ENTITY external SYSTEM "file:///etc/passwd">]><x>&external;</x>',
        '<html><body><p title="<!--">x</p><!DOCTYPE x [<!ENTITY e "boom">]><b title="-->">&e;</b></body></html>',
        '<html><body><p title="<![CDATA[">x</p><!DOCTYPE x [<!ENTITY e "boom">]><b title="]]>">&e;</b></body></html>',
        '<!DOC<!DOCTYPE a>TYPE x [<!EN<!DOCTYPE a>TITY e "boom">]><x>&e;</x>',
        '<?test <![CDATA[ ?><!DOCTYPE html [<!ENTITY e "boom">]><html><body><pre><![CDATA[x]]></pre></body></html>',
        '<?test <!-- ?><!DOCTYPE html [<!ENTITY e "boom">]><html><body><!-- x --></body></html>',
        "<html><body>" + "<!--".repeat(80_000) + "</body></html>",
        "<html><body>" + "<![CDATA[".repeat(80_000) + "</body></html>",
        '<html><body><p prototype="x">x</p></body></html>',
      ]) {
        archive.file("content.xml", source);
        await expect(openDocument(archive, kind)).rejects.toMatchObject({ code: "xml-invalid" });
      }
    },
  );

  it("keeps ODT footnote citations inline on styled paragraphs", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:text-properties fo:font-weight="normal" fo:font-style="normal"/></style:style></office:automatic-styles><office:body><office:text><text:p>Body<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p text:style-name="P1">Note</text:p></text:note-body></text:note></text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    if (result.type !== "document") throw new Error("Expected document");
    expect(requirePresent(result.pages[0]).html).toBe(
      "<p>Body<sup>1</sup></p><hr><p data-odf-normal-weight data-odf-normal-style><sup>1</sup>Note</p>",
    );
  });

  const epubArchive = (body: string, head = "") =>
    new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      )
      .file(
        "one.xhtml",
        `<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head><body>${body}</body></html>`,
      );

  async function epubTitles(label: string, heading: string) {
    const document = (body: string) =>
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${body}</body></html>`;
    const archive = new JSZip()
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      )
      .file(
        "book.opf",
        `<package><manifest>
          <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
      )
      .file(
        "nav.xhtml",
        document(`<nav epub:type="toc"><ol><li><a href="a.xhtml">${label}</a></li></ol></nav>`),
      )
      .file("a.xhtml", document("<p>First</p>"))
      .file("b.xhtml", document(`<h1>${heading}</h1>`));
    const book = await openEpub(archive);
    return { contents: book.contents, page: await book.page(1) };
  }

  it("[control:sync-epub-reader-52660] reads line breaks and image labels in EPUB headings", async () => {
    const { contents, page } = await epubTitles(
      "Chapter One<br/>The Beginning",
      '<img alt="Prologue"/><br/>The Storm',
    );
    expect.soft(contents).toEqual([{ index: 0, title: "Chapter One The Beginning" }]);
    expect.soft(page.title).toBe("Prologue The Storm");
  });

  it("[control:sync-epub-reader-52720] keeps ruby readings distinct in EPUB labels", async () => {
    const { contents, page } = await epubTitles(
      "第一章 <ruby>漢字<rt>かんじ</rt></ruby>の話",
      "<ruby><rb>東京</rb><rtc><rt>とうきょう</rt></rtc></ruby>と<ruby>京都<rp>(</rp><rt>きょうと</rt><rp>)</rp><rtc>Kyoto</rtc></ruby>",
    );
    expect.soft(contents).toEqual([{ index: 0, title: "第一章 漢字(かんじ)の話" }]);
    expect.soft(page.title).toBe("東京(とうきょう)と京都(きょうと)(Kyoto)");
  });

  it("[control:sync-epub-reader-52791] uses the same supported EPUB branch for the title and the page", async () => {
    const math = "http://www.w3.org/1998/Math/MathML";
    const svg = "http://www.w3.org/2000/svg";
    const pi = `<epub:switch><epub:case required-namespace="${math}"><math xmlns="${math}"><mi>π</mi></math></epub:case><epub:case required-namespace="${svg}">skip second</epub:case><epub:default>skip fallback</epub:default></epub:switch>`;
    const fallback = `<epub:switch><epub:case required-namespace="${svg}" required-modules="unsupported">skip module</epub:case><epub:default><span>Area</span></epub:default></epub:switch>`;
    const { contents, page } = await epubTitles(`Digits of ${pi}`, `${fallback} and ${pi}`);
    expect.soft(contents).toEqual([{ index: 0, title: "Digits of π" }]);
    expect.soft(page.title).toBe("Area and π");
    expect
      .soft(page.html)
      .toContain(`<span>Area</span> and <math xmlns="${math}"><mi>π</mi></math>`);
    expect.soft(page.html).not.toContain("skip ");
  });

  it("[control:sync-epub-reader-53077] omits hidden MathML from EPUB headings", async () => {
    const formula = `<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mi>π</mi><annotation encoding="application/x-tex">\\pi</annotation><annotation-xml>hidden</annotation-xml></semantics></math>`;
    const { contents, page } = await epubTitles(`Digits of ${formula}`, `Area and ${formula}`);
    expect.soft(contents).toEqual([{ index: 0, title: "Digits of π" }]);
    expect.soft(page.title).toBe("Area and π");
  });

  it("[control:sync-epub-reader-52949] keeps a whole grapheme at the EPUB title limit", async () => {
    const { contents, page } = await epubTitles(
      `${"a".repeat(118)}🇯🇵 tail`,
      `${"b".repeat(117)}👨‍👩‍👧 tail`,
    );
    expect.soft(contents).toEqual([{ index: 0, title: "a".repeat(118) }]);
    expect.soft(page.title).toBe("b".repeat(117));
  });

  it("[control:sync-epub-reader-52962] keeps EPUB audio and video sources given as data URLs", async () => {
    const wav = Buffer.from("524946462400000057415645", "hex").toString("base64");
    const mp4 = Buffer.from("000000106674797069736f6d00000000", "hex").toString("base64");
    const m4a = Buffer.from("00000010667479704d34412000000000", "hex").toString("base64");
    const ogg = Buffer.from("4f67675300020000", "hex").toString("base64");
    const webm = Buffer.from("1a45dfa39f42868101", "hex").toString("base64");
    const mp3 = Buffer.from("49443303000000000000", "hex").toString("base64");
    const mp3Frame = Buffer.from("fffb9000", "hex").toString("base64");
    const webp = Buffer.from("524946462400000057454250", "hex").toString("base64");
    const archive = epubArchive(`
          <audio id="direct" src="data:audio/wav;base64,${wav}#t=1,2"></audio>
          <audio id="source"><source src="data:audio/x-wav;base64,${wav}" type="audio/wave"/><source src='data:audio/ogg; codecs="opus";base64,${ogg}'/><source src="data:audio/webm;base64,${webm}"/><source src="data:audio/mp3;base64,${mp3}"/><source src="data:audio/mpeg;base64,${mp3Frame}"/><source src="data:audio/x-m4a;base64,${m4a}"/><source src="data:audio/wav;base64,${webp}"/><source src="data:audio/wav;base64,${mp4}"/><source src="data:text/html;base64,PGI+eDwvYj4="/><source src="data:audio/wav,RIFF0000WAVE"/><source src="data:audio/mpeg;base64,/////w=="/><source src="data:video/mp4;base64,AAAAGGZ0eXA="/></audio>
          <video id="clip" src="data:video/mp4;codecs=avc1.42E01E%2Cmp4a.40.2;base64,${mp4}"><source src="data:video/webm;base64,${webm}"/></video>`);
    const page = await (await openEpub(archive)).page(0);
    try {
      expect(page.assets).toHaveLength(9);
      expect(page.html).toContain(
        `<audio id="direct" src="${page.assets[0]}#t=1,2" controls></audio>`,
      );
      expect(page.html).toContain(`<source type="audio/wav" src="${page.assets[1]}">`);
      expect(page.html).toContain(
        `<video id="clip" src="${page.assets[7]}" controls playsinline><source src="${page.assets[8]}"></video>`,
      );
      expect(page.html.match(/<source\b/g)).toHaveLength(7);
      const types = await Promise.all(
        page.assets.map(async (url) => (await fetch(url)).headers.get("Content-Type")),
      );
      expect(types).toEqual([
        "audio/wav",
        "audio/wav",
        "audio/ogg",
        "audio/webm",
        "audio/mpeg",
        "audio/mpeg",
        "audio/mp4",
        "video/mp4",
        "video/webm",
      ]);
    } finally {
      for (const url of page.assets) URL.revokeObjectURL(url);
    }
  });

  it("[control:sync-epub-52934] preserves EPUB column spans and table borders", async () => {
    const archive = epubArchive(
      '<table border="1" frame="hsides" rules="groups"><colgroup><col span="2"/></colgroup><colgroup span="3"/><tbody><tr><td>a</td></tr></tbody></table>',
    );
    const page = await (await openEpub(archive)).page(0);
    expect(page.html).toContain(
      '<table border="1" frame="hsides" rules="groups"><colgroup><col span="2"></colgroup><colgroup span="3"></colgroup>',
    );
  });

  it("[control:sync-epub-50491] preserves EPUB stylesheet conditions and layer order", async () => {
    const styles = async (css: string, media = "") => {
      const archive = epubArchive(
        "<p>Text</p>",
        `<link rel="stylesheet" href="book.css" media="${media}"/>`,
      )
        .file("book.css", css)
        .file("fonts.css", '@namespace x "urn:x";x|p{color:red}')
        .file("base.css", "p{color:navy}")
        .file("grid.css", '@layer/* ; { */cell;@import "cell.css" print;p{display:grid}')
        .file("cell.css", "p{margin:0}")
        .file(
          "nested.css",
          '@import "cell.css" supports(not (display: flex)) print;p{display:grid}',
        );
      return (await (await openEpub(archive)).page(0)).styles;
    };
    expect.soft(await styles('@import url("fonts.css") screen;h1{color:blue}', "screen")).toEqual([
      { css: '@namespace x "urn:x";@media screen{x|p{color:red}}', media: "screen" },
      { css: "h1{color:blue}", media: "screen" },
    ]);
    expect.soft(await styles('@import "nested.css" supports(display: grid) screen;')).toEqual([
      {
        css: "@supports (display: grid){@supports (not (display: flex)){@media print{p{margin:0}}}}",
        media: "screen",
      },
      { css: "@supports (display: grid){p{display:grid}}", media: "screen" },
    ]);
    expect
      .soft(await styles('@import "base.css" layer(base);'))
      .toEqual([{ css: "@layer base{p{color:navy}}", media: "" }]);
    expect
      .soft(
        await styles(
          '@layer grid, base;\n@import "grid.css" layer supports(display: grid) screen;',
        ),
      )
      .toEqual([
        { css: "@layer grid, base;", media: "" },
        {
          css: "@supports (display: grid){@layer --cocode-epub-anonymous-0{@layer/* ; { */cell;}}",
          media: "screen",
        },
        {
          css: "@supports (display: grid){@layer --cocode-epub-anonymous-0{@media print{p{margin:0}}}}",
          media: "screen",
        },
        {
          css: "@supports (display: grid){@layer --cocode-epub-anonymous-0{p{display:grid}}}",
          media: "screen",
        },
      ]);
    expect
      .soft(
        await styles(
          '@import url("base.css")layer(base)screen;@import "base.css" layer(grid)supports(display: grid);@import "base.css" layer(wide)(min-width: 1px);',
        ),
      )
      .toEqual([
        { css: "@layer base{p{color:navy}}", media: "screen" },
        { css: "@supports (display: grid){@layer grid{p{color:navy}}}", media: "" },
        { css: "@layer wide{p{color:navy}}", media: "(min-width: 1px)" },
      ]);
    const malformed = `@namespace x "urn:x";${"/* a */ ".repeat(3000)}@namespace`;
    expect(await styles(malformed)).toEqual([{ css: malformed, media: "" }]);
  });

  const jpeg = Buffer.from(
    "ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffd9",
    "hex",
  );
  const jpegUrl = `data:image/jpeg;base64,${jpeg.toString("base64")}`;

  it("[control:sync-epub-51489] checks embedded EPUB fonts and images against their bytes", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
    const archive = epubArchive(
      `<img alt="Label" src="data:image/png;charset=utf-8;base64,${png}"/><img alt="Photo" src="${jpegUrl.replace("jpeg", "jpg")}"/><img alt="Generic" src="data:application/octet-stream;base64,${png}"/><img alt="Mismatch" src="data:image/jpg;base64,${png}"/><img alt="Invalid" src="data:application/octet-stream;base64,Zm9v"/><img alt="Cover" src="cover"/><object type="image/jpg" data="cover">Banner</object>`,
      '<link rel="stylesheet" href="book.css"/>',
    )
      .file(
        "book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/><item id="b" href="cover" media-type="image/jpg"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
      )
      .file("cover", jpeg)
      .file(
        "book.css",
        '@font-face{src:url("data:application/x-font-woff;charset=utf-8;base64,d09GRgAAAAAAAAAA"),url("data:font/truetype;base64,AAEAAAAAAAAAAAAA"),url("data:application/octet-stream;base64,d09GMgAAAAAAAAAA")}',
      );
    const book = await openEpub(archive);
    const page = await book.page(0);
    try {
      expect.soft(page.assets).toHaveLength(4);
      for (const [i, name] of ["Label", "Photo", "Generic", "Cover", "Banner"].entries()) {
        expect.soft(page.html).toContain(`alt="${name}" src="${page.assets[Math.min(i, 3)]}"`);
      }
      expect.soft(page.html).toContain("MismatchInvalid");
      expect.soft(page.styles).toEqual([
        {
          css: '@font-face{src:url("data:font/woff;base64,d09GRgAAAAAAAAAA"),url("data:font/ttf;base64,AAEAAAAAAAAAAAAA"),url("data:font/woff2;base64,d09GMgAAAAAAAAAA")}',
          media: "",
        },
      ]);
    } finally {
      for (const url of page.assets) URL.revokeObjectURL(url);
    }
    const image = await book.page(1);
    try {
      expect(image.imagePage).toBe(true);
      expect(image.fixed).toEqual({ width: 1, height: 1 });
    } finally {
      for (const url of image.assets) URL.revokeObjectURL(url);
    }
  });

  it("[control:sync-epub-52637] shows a verified EPUB poster supplied as image data", async () => {
    const archive = epubArchive(
      `<video src="movie.mp4" poster="${jpegUrl}"></video><video poster="data:image/jpeg;base64,Zm9v"></video>`,
    ).file("movie.mp4", new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]));
    const page = await (await openEpub(archive)).page(0);
    try {
      const matches = Array.from(page.html.matchAll(/poster="([^"]+)"/g), (m) => m[1]);
      expect(matches).toHaveLength(1);
      expect(page.assets).toContain(matches[0]);
    } finally {
      for (const url of page.assets) URL.revokeObjectURL(url);
    }
  });

  it("[control:sync-epub-52797] uses image data for EPUB objects and keeps other fallbacks", async () => {
    const archive = epubArchive(
      `<object data="${jpegUrl}" type="image/jpeg">Map</object><object data="${jpegUrl}" type="text/html">Text</object><object data="data:image/jpeg;base64,Zm9v">Invalid</object>`,
    );
    const page = await (await openEpub(archive)).page(0);
    try {
      expect(page.assets).toHaveLength(1);
      expect(page.html).toContain(
        `<img type="image/jpeg" alt="Map" src="${page.assets[0]}">TextInvalid`,
      );
    } finally {
      for (const url of page.assets) URL.revokeObjectURL(url);
    }
  });

  it("[control:sync-preview-50399] reads EPUB chapters in spine order and removes active and remote content", async () => {
    const reversedList = '<ol reversed="reversed"><li>First</li><li>Second</li><li>Third</li></ol>';
    const metadata = Buffer.alloc(65_537);
    metadata.set([0xff, 0xe2, 0xff, 0xff]);
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      ...Array.from({ length: 5 }, () => metadata),
      Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 35, 0, 33]),
    ]);
    const archive = new JSZip()
      .file("Book/logo.jpg", jpeg)
      .file(
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="Book/book.opf"/></rootfiles></container>',
      )
      .file(
        "Book/book.opf",
        '<package><manifest><item id="a" href="one.xhtml" media-type="application/xhtml+xml"/><item id="b" href="two&amp;&#x26;&#38;.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
      )
      .file(
        "Book/one.xhtml",
        `<html><head><title>${"a".repeat(119)}🚀</title></head><body><h1>First chapter</h1>${reversedList}<img src="cover.png" alt="Cover"/><img src="logo.jpg" alt="Logo"/><img src="https://example.com/tracker.png"/><script>alert(1)</script><style>@import "https://example.com/style.css";</style></body></html>`,
      )
      .file(
        "Book/two&&&.xhtml",
        '<?xml-stylesheet href="a<b.css"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html><head><title>Second</title></head><body><h1>Second chapter</h1><p>A&nbsp;B &copy; &mdash; &NotEqualTilde; &amp;lt;</p><p>Run <tt>make install</tt> with <acronym title="GNU Compiler Collection">GCC</acronym>.</p><center><p>Archive <strike>draft</strike> edition</p></center><pre><![CDATA[Use &amp; and &lt; literally]]></pre><pre><![CDATA[<!DOCTYPE html><!ENTITY author "Ada">]]></pre><!-- <!ENTITY note "x"> --><img src="cover.png" alt="&lt; &copy; &NotEqualTilde;"/></body></html>',
      )
      .file(
        "Book/cover.png",
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
          "base64",
        ),
      );
    const book = await openEpub(archive);
    const first = await book.page(0);
    const second = await book.page(1);
    expect([first.title, second.title]).toEqual(["Second", "a".repeat(119)]);
    expect(first.html).toContain("A\u00a0B © — ≂̸ &amp;lt;");
    expect(first.html).toContain(
      '<p>Run <tt>make install</tt> with <acronym title="GNU Compiler Collection">GCC</acronym>.</p>',
    );
    expect(first.html).toContain("<center><p>Archive <strike>draft</strike> edition</p></center>");
    expect(first.html).toContain("<pre>Use &amp;amp; and &amp;lt; literally</pre>");
    expect(first.html).toContain(
      "<pre>&lt;!DOCTYPE html&gt;&lt;!ENTITY author &quot;Ada&quot;&gt;</pre>",
    );
    expect(first.html).toContain('alt="&lt; © ≂̸"');
    expect(second.html).toContain(reversedList);
    expect(second.html).toContain(`src="${second.assets[0]}"`);
    expect(second.html).toContain(`alt="Logo" src="${second.assets[1]}"`);
    const image = await fetch(second.assets[0]!);
    expect(image.headers.get("Content-Type")).toBe("image/png");
    for (const url of [...first.assets, ...second.assets]) URL.revokeObjectURL(url);
    expect(second.html).not.toMatch(/https:|script|alert/);
  });
});

describe("resolveEditorSelectedLineRange", () => {
  it("converts single, multi-line, trailing-column-0, backward, and multi selections", () => {
    expect(resolveEditorSelectedLineRange(undefined, 10)).toBeNull();
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 2, character: 4 }, end: { line: 2, character: 4 } }],
        10,
      ),
    ).toBeNull();
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 0, character: 2 }, end: { line: 0, character: 9 } }],
        10,
      ),
    ).toEqual({ startLine: 1, endLine: 1 });
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 1, character: 0 }, end: { line: 4, character: 0 } }],
        10,
      ),
    ).toEqual({ startLine: 2, endLine: 4 });
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 5, character: 3 }, end: { line: 2, character: 1 } }],
        10,
      ),
    ).toEqual({ startLine: 3, endLine: 6 });
    expect(
      resolveEditorSelectedLineRange(
        [
          { start: { line: 1, character: 0 }, end: { line: 2, character: 5 } },
          { start: { line: 6, character: 1 }, end: { line: 7, character: 0 } },
        ],
        10,
      ),
    ).toEqual({ startLine: 2, endLine: 7 });
  });
});
