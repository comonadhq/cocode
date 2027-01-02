import { describe, expect, it } from "vite-plus/test";

import {
  commandIndicatesFailure,
  publishedAttachmentsFromToolItem,
  publishedAttachmentsTimelineFromToolItem,
  omitToolOutputFile,
  compactDynamicToolOutput,
  compactCoCodeMcpToolOutput,
  homeWidgetIdFromToolItem,
  mcpToolResultOutput,
  toolOutputImages,
  toolOutputIndicatesFailure,
  withSavedScreenshotPath,
} from "./toolOutput.ts";

describe("withSavedScreenshotPath", () => {
  const saved = "/data/userdata/browser-artifacts/browser-screenshot-orders.png";
  const snapshot = (output: unknown, toolName = "cocode_preview_snapshot") => ({
    type: "dynamic_tool",
    toolName,
    output,
  });

  it.each([
    ["no saved file", JSON.stringify({ url: "https://shop.test/" })],
    ["a file outside the folder", JSON.stringify({ screenshotPath: "/Users/me/id.png" })],
    [
      "a file in a project folder with that name",
      JSON.stringify({ screenshotPath: "/shop/browser-artifacts/browser-screenshot-home.png" }),
    ],
    ["text of a page that names a path", `Say: {"screenshotPath":"${saved}"}`],
    ["a cut result", JSON.stringify({ screenshotPath: saved }).slice(0, -1)],
  ])("leaves a result with %s alone", (_, output) => {
    const item = snapshot(output);
    expect(withSavedScreenshotPath(item)).toBe(item);
  });

  it("reads no path from the result of another tool", () => {
    const item = snapshot(JSON.stringify({ screenshotPath: saved }), "mcp__other__snapshot");
    expect(withSavedScreenshotPath(item)).toBe(item);
  });
});

describe("compactDynamicToolOutput", () => {
  it("extracts IDs and outcomes through the MCP result envelopes used by CoCode summaries", () => {
    const metadata = { threadId: "thread-1", messageId: "message-1", watching: false };
    const json = JSON.stringify({ ...metadata, response: "Private response body" });
    for (const value of [
      { ...metadata, response: "Private response body" },
      { structuredContent: JSON.parse(json), content: "Ignored alternative body" },
      [{ type: "text", text: json }],
      [{ type: "content", content: { type: "text", text: json } }],
      { structuredContent: {}, content: [{ type: "text", text: json }] },
      { content: [{ text: { text: json } }], isError: false },
      json,
      ` \t\n${json}`,
      JSON.stringify(json),
    ]) {
      expect(compactDynamicToolOutput(value)).toEqual(metadata);
    }
  });

  it("[control:nightly-delivered-message] compacts CoCode MCP send_to_user and preview_recording_stop outputs", () => {
    const output = JSON.stringify({ sentMessage: "Draft", message: "Shown to the user." });
    expect(compactCoCodeMcpToolOutput("cocode.send_to_user", output)).toEqual({
      sentMessage: "Draft",
    });
    expect(
      compactCoCodeMcpToolOutput("cocode.preview_recording_stop", {
        structuredContent: { id: "thread-rec-1", path: "/tmp/rec.webm" },
      }),
    ).toEqual({ id: "thread-rec-1" });
    expect(
      compactCoCodeMcpToolOutput("cocode.preview_recording_stop", { isError: true, id: "ignored" }),
    ).toEqual({ isError: true });
    expect(compactCoCodeMcpToolOutput("other.send_to_user", output)).toBeUndefined();
  });

  it("keeps a saved widget's id through the server's compaction and the client's", () => {
    const content = JSON.stringify({ widget: { id: "home-widget:1", title: "Game night" } });
    const toolName = "mcp__cocode__cocode_widget_set";
    const wire = compactDynamicToolOutput({ content }, toolName);
    expect(homeWidgetIdFromToolItem({ toolName, output: wire })).toBe("home-widget:1");
  });

  it("keeps explicit envelope failure while dropping error text and arbitrary output", () => {
    for (const failure of [
      { isError: true },
      { is_error: true },
      { _tag: "OrchestratorMcpFailure" },
      { error: { message: "Private error" } },
    ]) {
      expect(
        compactDynamicToolOutput({
          ...failure,
          structuredContent: { threadId: "thread-1", error: "Private details" },
        }),
      ).toEqual({ isError: true, threadId: "thread-1" });
    }
    expect(compactDynamicToolOutput("Private plain text")).toBeUndefined();
    expect(compactDynamicToolOutput({ result: { body: "Private result" } })).toBeUndefined();
  });

  it("bounds parsing and envelope scanning while preserving an outer failure marker", () => {
    const oversizedJson = JSON.stringify({ threadId: "hidden", body: "😄".repeat(5_000) });
    for (const content of [
      "x".repeat(1_000_000),
      oversizedJson,
      [{ text: "a".repeat(16_370) }, { text: JSON.stringify({ threadId: "hidden" }) }],
      Array.from({ length: 33 }, () => ({ text: JSON.stringify({ threadId: "hidden" }) })),
      { content: { content: { content: { content: { threadId: "too-deep" } } } } },
    ]) {
      expect(compactDynamicToolOutput({ isError: true, content })).toEqual({ isError: true });
    }
    expect(compactDynamicToolOutput({ threadId: "known", body: "x".repeat(1_000_000) })).toEqual({
      threadId: "known",
    });
  });
});

describe("toolOutputIndicatesFailure", () => {
  it("preserves the command failure phrases across shells without copying the output", () => {
    for (const text of [
      "FILE NOT FOUND",
      "No files found",
      "ENOENT",
      "No such file or directory",
      "CommandNotFoundException",
      "command not found",
      "Cannot find path 'a' because it does not exist",
      "The term 'example' is not recognized",
      "is not recognized as the name of a cmdlet",
      "A parameter cannot be found that matches parameter name",
      "<exited with exit code 2>",
      "Exited with exit code 1",
      "Command exited with code 1.",
      "exit with code 2",
      "exit code: 127",
      "clean exit first, then ExIt CoDe: 3",
    ])
      expect(toolOutputIndicatesFailure(text)).toBe(true);
  });

  it("does not mark successful exit codes or incomplete failure phrases", () => {
    for (const text of [
      "Done",
      "exit code: 0",
      "Exited with exit code 0",
      "Command exited with code 0.",
      "exit with code\n2\n",
      "243:  // A backend started while another server holds this home's lock can only exit with code 78.",
      "cannot find path",
      "is not recognized",
      "exit",
      "not found",
      "the path cannot be found",
    ]) {
      expect(toolOutputIndicatesFailure(text)).toBe(false);
    }
  });
});

describe("commandIndicatesFailure", () => {
  it("trusts a successful tool result over error text, but an exit code takes precedence", () => {
    const result = { output: "Error: ENOENT", outputIndicatesFailure: false };
    expect(commandIndicatesFailure(result)).toBe(false);
    expect(commandIndicatesFailure({ ...result, exitCode: 2 })).toBe(true);
  });

  it("[control:sync-result-50533] reads a failure at the end of long output without an exit code", () => {
    const log = "compiling module\n".repeat(4_000);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 1>` })).toBe(true);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 0>` })).toBe(false);
  });
});

describe("toolOutputImages", () => {
  const mcpImage = { type: "image", data: "AAAA", mimeType: "image/png" };
  const claudeImage = {
    type: "image",
    source: { type: "base64", media_type: "image/JPEG", data: "BBBB" },
  };
  const text = { type: "text", text: "{}" };

  it("finds images in each place providers store them, in order", () => {
    expect(toolOutputImages({ content: [text, claudeImage, mcpImage] })).toEqual([
      { mimeType: "image/jpeg", data: "BBBB" },
      { mimeType: "image/png", data: "AAAA" },
    ]);
    expect(toolOutputImages([mcpImage])).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(toolOutputImages(mcpImage)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    const structuredContent = { screenshot: { mimeType: "image/png", width: 728, height: 354 } };
    const content = [text, mcpImage];
    const output = mcpToolResultOutput({ content, structuredContent });
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(output).toEqual({ content, structuredContent });
    expect(mcpToolResultOutput({ content: [text], structuredContent })).toBe(structuredContent);
    expect(mcpToolResultOutput({ content })).toBe(content);
    expect(mcpToolResultOutput({ content: [text], structuredContent: {} })).toEqual([text]);
    expect(mcpToolResultOutput({ content: [text], structuredContent: [] })).toEqual([text]);
  });

  it("skips types the server must not serve inline", () => {
    expect(
      toolOutputImages([
        { ...mcpImage, mimeType: "image/svg+xml" },
        { ...mcpImage, mimeType: "text/html" },
        { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      ]),
    ).toEqual([]);
  });
});

it("[control:attachments-published-count-law] preserves whole publications across compaction and removal", () => {
  const file = { id: "a", type: "file", name: "notes", mimeType: "text/plain", sizeBytes: 1 };
  const pair = [file, { ...file, id: "b" }];
  const toolName = "cocode_thread_attach";
  const payload = { publishedAttachments: pair, caption: "Notes" };
  const output = compactCoCodeMcpToolOutput(toolName, { structuredContent: payload });
  expect(output).toEqual(payload);
  expect(compactCoCodeMcpToolOutput("execute", output)).toEqual(payload);
  expect(publishedAttachmentsFromToolItem({ toolName, output })).toEqual({
    attachments: pair,
    caption: "Notes",
  });
  const one = omitToolOutputFile(output, "a");
  expect(one).toEqual({ ...payload, publishedAttachments: pair.slice(1) });
  const deleted = omitToolOutputFile(one, "b");
  expect(deleted).toEqual({ publishedAttachments: [], caption: "Notes" });
  expect(compactDynamicToolOutput(deleted)).toEqual(deleted);
  const removedAttachments = [{ key: "attachment:b", kind: "file" }];
  expect(
    publishedAttachmentsTimelineFromToolItem({
      toolName,
      output: { caption: "Notes" },
      removedAttachments,
    }),
  ).toEqual({ attachments: [], caption: "Notes", removedAttachments });
  for (const name of [toolName, "execute"]) {
    expect(compactCoCodeMcpToolOutput(name, deleted)).toEqual(deleted);
    const item = { toolName: name, output: deleted, removedAttachments };
    expect(publishedAttachmentsFromToolItem(item)).toBeUndefined();
    expect(publishedAttachmentsTimelineFromToolItem(item)).toEqual({
      attachments: [],
      caption: "Notes",
      removedAttachments,
    });
    expect(
      publishedAttachmentsTimelineFromToolItem({ ...item, output: { isError: true } }),
    ).toBeUndefined();
  }
  expect(
    publishedAttachmentsTimelineFromToolItem({
      toolName: "execute",
      removedAttachments: [{ key: "tool-image:0:other", kind: "image" }],
    }),
  ).toBeUndefined();
  for (const bad of [
    [],
    [file, {}],
    Array.from({ length: 9 }, () => ({ ...file })),
    Array.from({ length: 8 }, () => ({ ...file, caption: "界".repeat(500) })),
  ]) {
    expect(
      publishedAttachmentsFromToolItem({ toolName, output: { publishedAttachments: bad } }),
    ).toBeUndefined();
  }
  expect(
    publishedAttachmentsFromToolItem({ toolName, output: { ...payload, isError: true } }),
  ).toBeUndefined();
  expect(compactDynamicToolOutput({ ...payload, caption: "a".repeat(501) })).toEqual({
    publishedAttachments: pair,
  });
});

it("does not treat a deleted execute page as a publication", () => {
  expect(
    publishedAttachmentsTimelineFromToolItem({
      toolName: "execute",
      output: {},
      removedAttachments: [{ key: "attachment:page-1", kind: "page" }],
    }),
  ).toBeUndefined();
});
