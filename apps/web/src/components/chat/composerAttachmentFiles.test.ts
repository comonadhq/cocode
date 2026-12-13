import { EnvironmentId } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  classifyComposerAttachmentFile,
  composerFilesHaveSameBytes,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "./composerAttachmentFiles";

describe("composer attachment files", () => {
  it("[control:sync-upload-reuse] allows a large draft file on a smaller route only on the environment storing it", () => {
    const environmentId = EnvironmentId.make("env-1");
    const file = { name: "big.zip", sizeBytes: 52_428_801 };
    const stored = {
      ...file,
      uploadedAttachmentId: "attachment-1",
      uploadEnvironmentId: environmentId,
    };
    const reason = (attachment: typeof stored | typeof file, limit: number | null = 52_428_800) =>
      fileAttachmentCapabilityBlockReason({
        files: [attachment],
        environmentId,
        attachmentUploadsCapabilityKnown: true,
        supportsAttachmentUploads: true,
        maxFileAttachmentBytes: limit,
      });
    expect(reason(stored)).toBeNull();
    expect(reason(file)).toBe("'big.zip' exceeds the 50 MB attachment limit.");
    expect(reason({ ...stored, uploadEnvironmentId: EnvironmentId.make("env-2") })).toBe(
      "'big.zip' exceeds the 50 MB attachment limit.",
    );
    expect(reason(stored, null)).toBe(
      "This server does not accept file attachments right now. Remove the files to send.",
    );
  });
  it("uses a negotiated direct limit and stages only ordinary files before connection", () => {
    const state = {
      supportsAttachmentUploads: true,
      attachmentUploadsCapabilityKnown: true,
      maxFileAttachmentBytes: 2 * 1024 ** 3,
    };
    expect(fileAttachmentStagingLimit(state)).toBe(2_147_483_648);
    expect(fileAttachmentStagingLimit({ ...state, attachmentUploadsCapabilityKnown: false })).toBe(
      52_428_800,
    );
    expect(fileAttachmentStagingLimit({ ...state, maxFileAttachmentBytes: null })).toBeNull();
  });

  it("keeps previewable images providers cannot accept on the file path", () => {
    expect(classifyComposerAttachmentFile({ name: "diagram.svg", type: "image/svg+xml" })).toBe(
      "file",
    );
    expect(classifyComposerAttachmentFile({ name: "diagram.SVG", type: "" })).toBe("file");
    expect(
      classifyComposerAttachmentFile({ name: "diagram.svg", type: "application/octet-stream" }),
    ).toBe("file");
    expect(classifyComposerAttachmentFile({ name: "photo.tiff", type: "image/tiff" })).toBe("file");
    expect(classifyComposerAttachmentFile({ name: "report.pdf", type: "application/pdf" })).toBe(
      "file",
    );
    expect(classifyComposerAttachmentFile({ name: "picture.bmp", type: "image/bmp" })).toBe("file");
    expect(
      classifyComposerAttachmentFile({ name: "layers.psd", type: "image/vnd.adobe.photoshop" }),
    ).toBe("unsupported-image");
  });

  it("keeps ordinary images on their existing paths", () => {
    const files = [
      { name: "photo.jpg", type: "image/jpeg" },
      { name: "export.dng.png", type: "image/png" },
      { name: "photo.webp", type: "image/webp" },
      { name: "photo.gif", type: "image/gif" },
      { name: "photo.heic", type: "" },
      { name: "scan.tif", type: "image/tiff" },
      { name: "photo.cr2", type: "image/x-canon-cr2" },
    ];

    expect(files.map(classifyComposerAttachmentFile)).toEqual([
      "image",
      "image",
      "image",
      "image",
      "image",
      "file",
      "unsupported-image",
    ]);
  });

  it("leaves a Word image-and-text clipboard to the text path, with or without Paste as Text", () => {
    const image = new File(["png"], "image.png", { type: "image/png" });
    const input = { files: [image], plainText: "Hello from Word", bypassAutoAttachment: true };
    expect(shouldHandleComposerAttachmentPaste(input)).toBe(false);
    // A plain paste of the same Word clipboard keeps the text too.
    expect(shouldHandleComposerAttachmentPaste({ ...input, bypassAutoAttachment: false })).toBe(
      false,
    );
    // Firefox's Copy Image adds the image URL as text and only an <img> as HTML; the image attaches.
    expect(
      shouldHandleComposerAttachmentPaste({
        files: [image],
        plainText: "https://example.com/image.png",
        htmlIsOnlyImage: true,
      }),
    ).toBe(true);
    // Finder adds a copied file's name as text.
    expect(shouldHandleComposerAttachmentPaste({ files: [image], plainText: "image.png" })).toBe(
      true,
    );
    // A QQ or WeChat message has its text beside an <img> in the HTML: the image attaches too.
    const message = { files: [image], plainText: "Look at this", htmlHasImageAndText: true };
    expect(shouldHandleComposerAttachmentPaste(message)).toBe(false);
    expect(imagesToAttachBesidePastedText(message)).toEqual([image]);
    expect(imagesToAttachBesidePastedText({ ...message, htmlHasImageAndText: false })).toEqual([]);
    expect(imagesToAttachBesidePastedText({ ...message, bypassAutoAttachment: true })).toEqual([]);
  });
});

it("[control:sync-fix-52922-bounded] compares large attachments in bounded reads and stops at the first difference", async () => {
  const block = new Uint8Array(1024 * 1024);
  class LocalFile extends File {
    readonly reads: number[] = [];
    override arrayBuffer(): Promise<ArrayBuffer> {
      return Promise.reject(new DOMException("File exceeds the read limit", "NotReadableError"));
    }
    override slice(start?: number, end?: number) {
      const part = super.slice(start, end);
      this.reads.push(part.size);
      if (part.size > block.length) throw new RangeError("Read exceeds one MiB");
      return part;
    }
  }
  const source = new LocalFile([block, block, "a"], "source.zip");
  expect(await composerFilesHaveSameBytes(source, new File([block, block, "a"], "copy.zip"))).toBe(
    true,
  );
  expect(source.reads.reduce((sum, size) => sum + size, 0)).toBe(source.size);
  expect(await composerFilesHaveSameBytes(source, new File([block, block, "b"], "edit.zip"))).toBe(
    false,
  );
  const edited = new LocalFile(["x", block, block], "different.zip");
  expect(await composerFilesHaveSameBytes(source, edited)).toBe(false);
  expect(edited.reads).toHaveLength(1);
});

it("does not reuse an attachment if the file becomes unreadable", async () => {
  class UnreadableFile extends File {
    override slice() {
      return this;
    }
    override arrayBuffer(): Promise<ArrayBuffer> {
      return Promise.reject(new DOMException("Missing file", "NotReadableError"));
    }
  }
  expect(
    await composerFilesHaveSameBytes(
      new UnreadableFile(["a"], "missing.zip"),
      new File(["a"], "good.zip"),
    ),
  ).toBe(false);
});
