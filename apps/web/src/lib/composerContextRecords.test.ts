import { requirePresent } from "@cocode/shared/testing/requirePresent";
import {
  EnvironmentId,
  MessageId,
  OrchestrationMessageContext,
  ThreadId,
  TurnItemId,
  type PreviewAnnotationPayload,
} from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { decodeComposerContextFragment } from "@cocode/shared/composerContextClipboard";

import { formatInlineContextReference } from "./composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  asKnownContextRecord,
  buildMessageContext,
  previewAnnotationContextRecord,
  previewAnnotationFromRecord,
  resolveUserMessageContext,
  responseContextRecord,
  selectedMessageContextFragment,
  reviewCommentContextRecord,
  terminalContextRecord,
  uploadedAttachmentContextRecord,
} from "./composerContextRecords";

const decodeMessageContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const annotation: PreviewAnnotationPayload = {
  id: "ann_1",
  pageUrl: "http://localhost:3000/checkout",
  pageTitle: "Checkout",
  comment: "  Make this   bigger ",
  elements: [
    {
      id: "el_1",
      rect: { x: 0, y: 0, width: 10, height: 10 },
      element: {
        pageUrl: "http://localhost:3000/checkout",
        pageTitle: "Checkout",
        tagName: "BUTTON",
        selector: "#pay",
        htmlPreview: '<button id="pay">Pay</button>',
        componentName: "Button",
        source: null,
        stack: [],
        styles: "color: red;",
        pickedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ],
  regions: [],
  strokes: [],
  styleChanges: [
    { targetId: "el_1", selector: "#pay", property: "font-size", previousValue: "", value: "20px" },
  ],
  screenshot: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("composerContextRecords", () => {
  it("copies only ready or persisted server-side attachment IDs", () => {
    const environmentId = EnvironmentId.make("env");
    const image = {
      type: "image" as const,
      id: "local-image",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 1,
      file: new File(["x"], "shot.png"),
      previewUrl: "blob:shot",
    };
    expect(uploadedAttachmentContextRecord(image, undefined)).toBeNull();
    expect(
      uploadedAttachmentContextRecord(image, { status: "uploading", environmentId, progress: 0.5 }),
    ).toBeNull();
    expect(
      uploadedAttachmentContextRecord(image, {
        status: "failed",
        environmentId,
        reason: "offline",
        attachmentId: "unfinished",
      }),
    ).toBeNull();
    expect(
      uploadedAttachmentContextRecord(image, {
        status: "ready",
        environmentId,
        attachmentId: "uploaded-image",
      }),
    ).toMatchObject({ attachmentId: "uploaded-image", contextId: "image_local-image" });
    const file = {
      type: "file" as const,
      id: "local-file",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      file: null,
    };
    expect(uploadedAttachmentContextRecord(file, undefined)).toBeNull();
    expect(
      uploadedAttachmentContextRecord(
        { ...file, uploadedAttachmentId: "persisted-file", uploadEnvironmentId: environmentId },
        undefined,
      ),
    ).toMatchObject({ attachmentId: "persisted-file", contextId: "file_local-file" });
  });
  it("scopes colliding producer ids and links the annotation to its screenshot record", () => {
    const id = "same.id:1";
    const context = buildMessageContext({
      terminalContexts: [
        {
          id,
          threadId: ThreadId.make("t1"),
          terminalId: "default",
          terminalLabel: "Terminal",
          lineStart: 1,
          lineEnd: 1,
          text: "output",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      reviewComments: [
        {
          id,
          sectionId: "s",
          sectionTitle: "Review",
          filePath: "file.ts",
          startIndex: 0,
          endIndex: 0,
          rangeLabel: "L1",
          text: "Review",
          diff: "",
        },
      ],
      previewAnnotations: [{ ...annotation, id }],
      attachments: [
        {
          attachment: {
            type: "image",
            id,
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 1,
            file: new File(["x"], "shot.png"),
            previewUrl: "blob:shot",
          },
          attachmentId: "uploaded-image",
        },
        {
          attachment: {
            type: "file",
            id,
            name: "file.txt",
            mimeType: "text/plain",
            sizeBytes: 1,
            file: null,
          },
          attachmentId: "uploaded-file",
        },
      ],
    })!;
    expect(decodeMessageContext(context).records).toHaveLength(5);
    const preview = context.records.find((record) => record.kind === "preview-annotation");
    const image = context.records.find((record) => record.kind === "image");
    expect(preview).toMatchObject({ screenshotContextId: image!.contextId });
    expect(image).toMatchObject({ attachmentId: "uploaded-image" });
  });

  it("[control:int-reply-utf16-boundary] shortens a long reply label without splitting an emoji", () => {
    const text = `${"a".repeat(63)}😀 trailing`;
    const record = responseContextRecord({
      citation: {
        version: 1,
        environmentId: EnvironmentId.make("environment-1"),
        threadId: ThreadId.make("thread-1"),
        messageId: MessageId.make("message-1"),
        text,
        start: 0,
        end: text.length,
        prefix: "",
        suffix: "",
      },
      itemId: TurnItemId.make("item-1"),
      subagents: [],
    });
    expect(record.label).toBe("a".repeat(63));
  });

  it("[control:sync-fix-53725] restores legacy shape counts and bounds placeholders from pasted annotations", () => {
    const older = {
      ...previewAnnotationContextRecord(annotation),
      targetSummary: "1 selected element, 2 marked regions, 3 drawings.",
    };
    const restored = previewAnnotationFromRecord(older);
    expect(restored.elements[0]?.id).toBe("el_1");
    expect(restored.regions).toHaveLength(2);
    expect(restored.strokes).toHaveLength(3);
    const bounded = previewAnnotationFromRecord({
      ...older,
      targetSummary: `${"9".repeat(400)} marked regions`,
      strokeCount: 501,
    });
    expect(bounded.regions).toHaveLength(500);
    expect(bounded.strokes).toHaveLength(500);
    expect(previewAnnotationFromRecord({ ...older, regionCount: 0 }).regions).toEqual([]);
  });
  it("restores multiple edits on one target without parsing display strings", () => {
    const styleChanges = [
      ...annotation.styleChanges,
      {
        targetId: "el_1",
        selector: "#pay",
        property: "content",
        previousValue: "a → b",
        value: "first\nsecond → third",
      },
    ];
    const restored = previewAnnotationFromRecord(
      previewAnnotationContextRecord({ ...annotation, styleChanges }),
    );
    expect(restored.styleChanges).toEqual(styleChanges);
    expect(restored.elements[0]?.id).toBe("el_1");
  });

  it("[control:sync-fix-50400] preserves an annotation with long style values during encoding", () => {
    const previousValue = "8px ".repeat(2_100);
    const value = `${"x".repeat(7_998)}😀tail`;
    const record = previewAnnotationContextRecord({
      ...annotation,
      styleChanges: annotation.styleChanges.map((change) => ({ ...change, previousValue, value })),
    });

    expect(record.styleChanges).toEqual([`font-size: ${previousValue.slice(0, 2_036)}…`]);
    expect(record.styleChangeDetails?.[0]).toMatchObject({
      previousValue: `${previousValue.slice(0, 7_999)}…`,
      value: `${value.slice(0, 7_998)}…`,
    });
    expect(decodeMessageContext({ version: 1, records: [record] }).records).toEqual([record]);
  });

  it("[control:sync-fix-50553] keeps an annotation with more selected elements and style changes than a record holds", () => {
    const elements = Array.from({ length: 60 }, (_, index) => ({
      ...requirePresent(annotation.elements[0]),
      id: `el_${index}`,
    }));
    const styleChanges = elements.flatMap((target) =>
      ["font-size", "color", "padding", "margin"].map((property) => ({
        targetId: target.id,
        selector: "#pay",
        property,
        previousValue: "",
        value: "1px",
      })),
    );
    const record = previewAnnotationContextRecord({ ...annotation, elements, styleChanges });

    expect(decodeMessageContext({ version: 1, records: [record] }).records).toEqual([record]);
    expect(record.targetSummary).toBe("60 selected elements");
    expect(record.elements).toHaveLength(50);
    expect(record.styleChanges).toHaveLength(200);
    expect(record.styleChangeDetails).toEqual(styleChanges.slice(0, 200));
    expect(record.elementIds).toHaveLength(50);
    expect(record.elementIds?.[49]).toBe("el_49");
  });

  it.each([
    ["a joined emoji", "\u{1F469}\u200D\u{1F4BB}"],
    ["combining marks", "e\u0301\u0302"],
  ])(
    "[control:sync-fix-50592] drops %s that would cross the annotation label limit whole",
    (_name, cluster) => {
      const prefix = "a".repeat(45);
      const record = previewAnnotationContextRecord({
        ...annotation,
        comment: `${prefix}${cluster} and make the button bigger`,
      });
      expect(record.label).toBe(`${prefix}…`);
    },
  );

  it("clamps oversized review and terminal selections so the records still encode", () => {
    const filePath = "x".repeat(2_045) + ".ts";
    const sectionId = `pull-request-guide:${filePath}`;
    const build = (diffLength: number) =>
      reviewCommentContextRecord({
        id: "rc-big",
        sectionId,
        sectionTitle: "File comment",
        filePath,
        startIndex: 0,
        endIndex: 1,
        rangeLabel: "L1",
        text: "Why?",
        diff: "d".repeat(diffLength),
      });

    const atLimit = build(32_000);
    expect(atLimit.sectionId).toBe(sectionId.slice(0, 255));
    expect(atLimit.filePath).toBe(filePath);
    expect(atLimit.diff).toHaveLength(32_000);
    const overLimit = build(32_001);
    expect(overLimit.diff.length).toBeLessThanOrEqual(32_000);
    expect(overLimit.diff.endsWith("… truncated …")).toBe(true);
    expect(() => decodeMessageContext({ version: 1, records: [atLimit] })).not.toThrow();
    expect(() => decodeMessageContext({ version: 1, records: [overLimit] })).not.toThrow();

    const terminal = terminalContextRecord({
      id: "term-big",
      threadId: ThreadId.make("t"),
      createdAt: "2026-01-01T00:00:00.000Z",
      terminalId: "default",
      terminalLabel: "Terminal 1",
      lineStart: 1,
      lineEnd: 2_000,
      text: `${"t".repeat(63_985)}${"😀".repeat(8)}`,
    });
    expect(terminal.text).toBe(`${"t".repeat(63_985)}\n… truncated …`);
    expect(decodeMessageContext({ version: 1, records: [terminal] }).records).toMatchObject([
      { kind: "terminal", text: terminal.text },
    ]);
  });

  it("resolves structured context directly and upgrades legacy text otherwise", () => {
    const structured = resolveUserMessageContext({
      text: "hi [b.ts L4](cocode-context://v1/review-comment/rc-1)",
      context: {
        version: 1,
        records: [
          reviewCommentContextRecord({
            id: "rc-1",
            sectionId: "s",
            sectionTitle: "t",
            filePath: "a/b.ts",
            startIndex: 3,
            endIndex: 3,
            rangeLabel: "L4",
            text: "",
            diff: "",
          }),
        ],
      },
    });
    expect(structured.recordsById.get("review-comment_rc-1")?.kind).toBe("review-comment");
    const legacy = resolveUserMessageContext({
      text: "hi\n\n<terminal_context>\n- T line 1:\n  1 | x\n</terminal_context>",
    });
    expect(legacy.text).toBe("hi\n\n[T line 1](cocode-context://v1/terminal/legacy_terminal_1)");
    expect(legacy.recordsById.get("legacy_terminal_1")?.kind).toBe("terminal");
  });
});

describe("producer ids that do not fit the grammar", () => {
  it("folds review comment ids and keeps the raw id in the draft shape", () => {
    const record = reviewCommentContextRecord({
      id: "pull-request-finding:42",
      sectionId: "s",
      sectionTitle: "t",
      filePath: "a/b.ts",
      startIndex: 0,
      endIndex: 0,
      rangeLabel: "L1",
      text: "",
      diff: "",
    });
    expect(record.contextId).toMatch(/^review-comment_pull-request-finding-42-[0-9a-f]{16}$/);
    expect(
      resolveUserMessageContext({
        text: `[b.ts L1](cocode-context://v1/review-comment/${record.contextId})`,
        context: { version: 1, records: [record] },
      }).recordsById.has(record.contextId),
    ).toBe(true);
  });
});

describe("selectedMessageContextFragment", () => {
  const terminal = terminalContextRecord({
    id: "term-1",
    threadId: ThreadId.make("t"),
    createdAt: "2026-01-01T00:00:00.000Z",
    terminalId: "default",
    terminalLabel: "Terminal 1",
    lineStart: 1,
    lineEnd: 1,
    text: "A",
  });
  const review = reviewCommentContextRecord({
    id: "rc-1",
    sectionId: "s",
    sectionTitle: "t",
    filePath: "a/b.ts",
    startIndex: 3,
    endIndex: 3,
    rangeLabel: "L4",
    text: "",
    diff: "",
  });
  const input = {
    records: [terminal, review],
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("t"),
    messageId: MessageId.make("msg-1"),
  };

  it("carries only records for chips inside the selection", () => {
    const fragment = selectedMessageContextFragment({
      ...input,
      markdown: `see [b.ts L4](cocode-context://v1/review-comment/${review.contextId})`,
    });

    expect(fragment).toContain(review.contextId);
    expect(fragment).not.toContain(terminal.contextId);
  });

  it("keeps a selected preview annotation's screenshot without pulling in unselected images", () => {
    const unselected = { ...annotation, id: "ann_2" };
    const image = (id: string, attachmentId: string) => ({
      attachment: {
        type: "image" as const,
        id,
        name: `${id}.png`,
        mimeType: "image/png",
        sizeBytes: 1,
        file: null,
        previewUrl: `blob:${id}`,
      },
      attachmentId,
    });
    const context = requirePresent(
      buildMessageContext({
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations: [annotation, unselected],
        attachments: [
          image(annotation.id, "uploaded-shot"),
          image(unselected.id, "uploaded-unselected-shot"),
          image("standalone", "uploaded-standalone"),
        ],
      }),
    );
    const selected = requirePresent(
      context.records.find((record) => {
        const known = asKnownContextRecord(record);
        return known?.kind === "preview-annotation" && known.annotationId === annotation.id;
      }),
    );
    const screenshot = requirePresent(
      context.records.find((record) => {
        const known = asKnownContextRecord(record);
        return known?.kind === "image" && known.attachmentId === "uploaded-shot";
      }),
    );
    const fragment = selectedMessageContextFragment({
      ...input,
      records: context.records,
      markdown: `Check ${formatInlineContextReference(selected)}`,
    });

    expect(
      decodeComposerContextFragment(fragment ?? "")?.records.map((record) => record.contextId),
    ).toEqual([selected.contextId, screenshot.contextId]);
  });
});
