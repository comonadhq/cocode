import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
  type ThreadGroup,
} from "@cocode/contracts";

const NAME_MAX_LENGTH = 80;

const nameGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const groupName = (title: string) => {
  const kept: string[] = [];
  let length = 0;
  let next = "";
  for (const { segment } of nameGraphemes.segment(title.replace(/[\p{Cc}\s]+/gu, " ").trim())) {
    if (length + segment.length > NAME_MAX_LENGTH) {
      next = segment;
      break;
    }
    kept.push(segment);
    length += segment.length;
  }
  // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
  while (kept.length > 0 && /^\p{M}/u.test(next)) next = kept.pop() ?? "";
  return kept.join("").trim() || "Thread group";
};

export const newGroupFor = (
  thread: Pick<OrchestrationV2ThreadShell, "title" | "lineage" | "delegatedFrom" | "workflowRun">,
): ThreadGroup | undefined =>
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null
    ? { id: SecureRandom.uuidV4Unsafe(), name: groupName(thread.title) }
    : undefined;
