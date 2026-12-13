import { describe, expect, it } from "vite-plus/test";

import { ComposerContextId, GuestMessageId } from "@cocode/contracts";

import {
  fileQuotePreview,
  resolveUserMessageFileCards,
  resolveUserMessagePresentation,
  splitUserMessageFileQuotes,
} from "./userMessage.ts";

it("separates file excerpts from prose but keeps notes inline and previews two numbered lines", () => {
  const quote = {
    version: 1,
    kind: "review-comment",
    contextId: ComposerContextId.make("quote"),
    label: "a.ts L7",
    sectionId: "file:src/a.ts",
    sectionTitle: "File excerpt",
    filePath: "src/a.ts",
    startIndex: 0,
    endIndex: 2,
    rangeLabel: "L7 to L9",
    text: "",
    diff: "first\nsecond\nthird",
    fenceLanguage: "ts",
  } as const;
  const source = "Read [a.ts](cocode-context://v1/review-comment/quote) here";
  expect(splitUserMessageFileQuotes(source, [quote])).toEqual({
    text: "Read here",
    quotes: [{ record: quote, start: 5 }],
  });
  expect(splitUserMessageFileQuotes(source, [{ ...quote, text: "Why?" }])).toEqual({
    text: source,
    quotes: [],
  });
  expect(fileQuotePreview(quote)).toEqual({
    code: "first\nsecond",
    lines: [
      { number: 7, text: "first" },
      { number: 8, text: "second" },
    ],
  });
});

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](cocode-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](cocode-context://v1/file/missing)",
      "[report.pdf](cocode-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });
});
