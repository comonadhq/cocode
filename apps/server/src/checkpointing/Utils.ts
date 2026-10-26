import * as Base64Url from "effect/encoding/Base64Url";
import { CheckpointRef, type ThreadId } from "@cocode/contracts";
import { THREAD_CHECKPOINT_REFS_PREFIX } from "@cocode/shared/legacyNames";

const CHECKPOINT_REFS_PREFIX = THREAD_CHECKPOINT_REFS_PREFIX;

export function checkpointRefForThreadTurn(threadId: ThreadId, turnCount: number): CheckpointRef {
  return CheckpointRef.make(
    `${CHECKPOINT_REFS_PREFIX}/${Base64Url.encode(threadId)}/turn/${turnCount}`,
  );
}
