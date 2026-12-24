import {
  type ThreadAttachmentsListInput,
  type ThreadAttachmentsListResult,
  ThreadAttachmentsReadError,
} from "@cocode/contracts/threadAttachments";
import * as Effect from "effect/Effect";

export const listThreadAttachments = Effect.fn("ThreadAttachments.listThreadAttachments")(
  function* (
    input: ThreadAttachmentsListInput,
  ): Effect.fn.Return<ThreadAttachmentsListResult, ThreadAttachmentsReadError> {
    return yield* new ThreadAttachmentsReadError({
      threadId: input.threadId,
      cause: "The list is not built yet.",
    });
  },
);
