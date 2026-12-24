import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ComposerContextId } from "@cocode/contracts/composerContext";
import type { ComposerContextClipboardFragment } from "@cocode/contracts/composerContextClipboard";
import { writeCopiedSelectionComposerContext } from "./selectionCopyComposerContext";

const fragment: ComposerContextClipboardFragment = {
  version: 1,
  source: { environmentId: EnvironmentId.make("env-1") },
  records: [
    {
      version: 1,
      kind: "file",
      contextId: "file_1" as ComposerContextId,
      label: "index.ts",
      name: "index.ts",
      mimeType: "text/typescript",
      sizeBytes: 120,
      attachmentId: "att-1",
    },
  ],
};

describe("writeCopiedSelectionComposerContext", () => {
  it("attaches context metadata and canonicalizes matched record labels for plain and markdown copies", () => {
    const attach = vi.fn().mockResolvedValue(undefined);
    const copied =
      "Check [short](cocode-context://v1/file/file_1) and [other](cocode-context://v1/file/unknown_id)";
    const canonical =
      "Check [index.ts](cocode-context://v1/file/file_1) and [other](cocode-context://v1/file/unknown_id)";

    expect(
      writeCopiedSelectionComposerContext({ format: "plain", text: copied }, fragment, attach),
    ).toBe(true);
    expect(
      writeCopiedSelectionComposerContext({ format: "markdown", text: copied }, fragment, attach),
    ).toBe(true);
    expect(attach).toHaveBeenCalledTimes(2);
    expect(attach).toHaveBeenNthCalledWith(1, canonical, fragment, copied);
    expect(attach).toHaveBeenNthCalledWith(2, canonical, fragment, copied);
  });
});
