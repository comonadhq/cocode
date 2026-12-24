import {
  type AddedToDraft,
  addThreadAttachmentsToDraft,
} from "@cocode/client-runtime/state/threadAttachments";
import type { ChatAttachment } from "@cocode/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { DraftComposerAttachment } from "../lib/composerImages";
import { startComposerDraftOperation } from "./composerDraftOperations";
import { appendComposerDraftAttachments, getComposerDraftSnapshot } from "./use-composer-drafts";

class AttachmentUnreadable extends Schema.TaggedError<AttachmentUnreadable>()(
  "AttachmentUnreadable",
  { cause: Schema.Defect() },
) {}

export async function addFilesToDraft<Item>(input: {
  readonly draftKey: string;
  readonly items: ReadonlyArray<Item>;
  readonly load: (item: Item, signal: AbortSignal) => Promise<DraftComposerAttachment>;
  readonly keptAttachments: () => ReadonlyArray<ChatAttachment>;
  readonly removeFile: (uri: string) => Promise<void>;
}): Promise<AddedToDraft<Item>> {
  const { draftKey } = input;
  const operation = startComposerDraftOperation(draftKey);
  const unused = new Set<DraftComposerAttachment>();
  try {
    return await Effect.runPromise(
      addThreadAttachmentsToDraft({
        items: input.items,
        load: (item) =>
          Effect.tryPromise({
            try: () => input.load(item, operation.signal),
            catch: (cause) => new AttachmentUnreadable({ cause }),
          }).pipe(Effect.tap((file) => Effect.sync(() => unused.add(file)))),
        draft: {
          isOpen: () => !operation.signal.aborted,
          files: () => [
            ...input.keptAttachments(),
            ...getComposerDraftSnapshot(draftKey).attachments,
          ],
          attach: (file) => {
            const isAttached =
              appendComposerDraftAttachments(draftKey, [file], {
                appendReference: true,
                skipImageReferencesWithoutText: true,
              }) === 0;
            if (isAttached) unused.delete(file);
            return isAttached;
          },
        },
      }),
    );
  } finally {
    operation.finish();
    for (const { fileUri } of unused) if (fileUri !== undefined) await input.removeFile(fileUri);
  }
}
