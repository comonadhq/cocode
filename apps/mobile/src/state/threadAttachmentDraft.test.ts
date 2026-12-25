import type { ChatAttachment } from "@cocode/contracts/chatAttachment";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { DraftComposerAttachment } from "../lib/composerImages";
import { appAtomRegistry } from "./atom-registry";
import { addFilesToDraft } from "./threadAttachmentDraft";
import {
  appendComposerDraftAttachments,
  clearComposerDraft,
  composerDraftsAtom,
  getComposerDraftSnapshot,
} from "./use-composer-drafts";

const draftKey = "environment:thread";
const otherDraftKey = "environment:other-thread";
const MIB = 1024 * 1024;

const file = (name: string): DraftComposerAttachment => ({
  id: `id-${name}`,
  type: "file",
  name,
  mimeType: "text/plain",
  sizeBytes: 1,
  fileUri: `file:///documents/cocode-composer-attachments/${name}`,
});
const picture = (name: string, sizeBytes: number): DraftComposerAttachment => ({
  id: `id-${name}`,
  type: "image",
  name,
  mimeType: "image/png",
  sizeBytes,
  previewUri: `file:///documents/cocode-composer-attachments/${name}`,
  fileUri: `file:///documents/cocode-composer-attachments/${name}`,
});
const names = (key: string) => getComposerDraftSnapshot(key).attachments.map(({ name }) => name);

function batch(
  items: ReadonlyArray<string>,
  options: Partial<Parameters<typeof addFilesToDraft<string>>[0]> = {},
) {
  const removed: string[] = [];
  const result = addFilesToDraft({
    draftKey,
    items,
    load: async (name) => file(name),
    keptAttachments: () => [],
    removeFile: async (uri) => void removed.push(uri.split("/").at(-1) ?? ""),
    ...options,
  });
  return { result, removed };
}

afterEach(() => {
  appAtomRegistry.set(composerDraftsAtom, {});
});

describe("addFilesToDraft", () => {
  it("counts what fits beside the files of the draft and of the edited message", async () => {
    appendComposerDraftAttachments(
      draftKey,
      Array.from({ length: 97 }, (_, index) => file(`old-${index}`)),
    );
    const kept: ChatAttachment = {
      id: "kept",
      type: "file",
      name: "kept.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
    };
    const { result, removed } = batch(["a", "broken", "b", "c", "d"], {
      keptAttachments: () => [kept],
      load: async (name) => {
        if (name === "broken") throw new Error("gone");
        return file(name);
      },
    });

    expect(await result).toEqual({
      added: ["a", "b"],
      didNotFit: ["c", "d"],
      failed: ["broken"],
    });
    expect(names(draftKey).slice(-2)).toEqual(["a", "b"]);
    expect(removed).toEqual(["c", "d"]);
  });

  it("stops at 80 MiB of pictures", async () => {
    const { result } = batch(["a", "b", "c"], {
      load: async (name) => picture(name, name === "b" ? 50 * MIB : 40 * MIB),
    });

    expect(await result).toEqual({ added: ["a", "c"], didNotFit: ["b"], failed: [] });
  });

  it("adds nothing after the draft is gone, also not to the draft of another thread", async () => {
    const started = { a: Promise.withResolvers<void>(), b: Promise.withResolvers<void>() };
    const downloaded = Promise.withResolvers<void>();
    const { result, removed } = batch(["a", "b"], {
      load: async (name) => {
        started[name === "a" ? "a" : "b"].resolve();
        await downloaded.promise;
        return file(name);
      },
    });
    await Promise.all([started.a.promise, started.b.promise]);
    appendComposerDraftAttachments(otherDraftKey, [file("mine")]);
    clearComposerDraft(draftKey);
    downloaded.resolve();

    expect(await result).toEqual({ added: [], didNotFit: [], failed: ["a", "b"] });
    expect([names(draftKey), names(otherDraftKey)]).toEqual([[], ["mine"]]);
    expect(removed).toEqual(["a", "b"]);
  });
});
