import {
  ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@cocode/contracts";
import {
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@cocode/shared/assistantCitations";
import { describe, expect, it } from "vite-plus/test";

import {
  findAssistantCitationOccurrence,
  readStoredAssistantCitationComment,
  resolveAssistantCitationCommentDismissal,
  writeStoredAssistantCitationComment,
} from "./assistantCitationCommentDismissal";

describe("resolveAssistantCitationCommentDismissal", () => {
  it("[control:sync-cite-51578] asks before Escape discards a change, including removal of an existing comment", () => {
    const cancel = (draft: string) =>
      resolveAssistantCitationCommentDismissal({
        reason: "escape-key",
        draft,
        savedComment: "saved",
      });
    expect(cancel("")).toEqual({ kind: "confirm-discard" });
    expect(cancel("edited")).toEqual({ kind: "confirm-discard" });
    expect(cancel(" saved ")).toEqual({ kind: "close" });
  });

  it("commits typed text when the popover is dismissed by clicking away", () => {
    expect(
      resolveAssistantCitationCommentDismissal({
        reason: "outside-press",
        draft: "needs a retry",
        savedComment: undefined,
      }),
    ).toEqual({ kind: "commit", comment: "needs a retry" });
  });
});

describe("stored citation comment persistence", () => {
  const citation = {
    version: 1 as const,
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("message"),
    text: "retry loop",
    start: 0,
    end: 10,
    prefix: "",
    suffix: "",
  };

  it("[control:sync-fix-52134-duplicate] reads and writes a specific duplicate citation occurrence without disturbing siblings", () => {
    const first = serializeAssistantCitation(withAssistantCitationComment(citation, "first note"));
    const second = serializeAssistantCitation(citation);
    const prompt = `Before ${first} middle ${second} after`;
    const occurrence = findAssistantCitationOccurrence(
      prompt,
      `Before ${first} middle `.length,
      citation,
    );

    if (!occurrence) throw new Error("Missing second citation");
    expect(occurrence).toMatchObject({ index: 1, count: 2 });
    expect(readStoredAssistantCitationComment(prompt, occurrence)).toBe("");
    expect(writeStoredAssistantCitationComment(prompt, occurrence, "second note")).toBe(
      `Before ${first} middle ${serializeAssistantCitation(withAssistantCitationComment(citation, "second note"))} after`,
    );
    expect(
      writeStoredAssistantCitationComment(
        prompt,
        occurrence,
        "x".repeat(ASSISTANT_CITATION_MAX_COMMENT_LENGTH + 1),
      ),
    ).toBeNull();
  });

  it("[control:sync-fix-52134-removed] does not retarget a surviving sibling after the dictated occurrence is removed", () => {
    const first = serializeAssistantCitation(citation);
    const second = serializeAssistantCitation(withAssistantCitationComment(citation, "keep"));
    const occurrence = findAssistantCitationOccurrence(`${first} ${second}`, 0, citation);
    if (!occurrence) throw new Error("Missing first citation");
    expect(readStoredAssistantCitationComment(second, occurrence)).toBeNull();
    expect(writeStoredAssistantCitationComment(second, occurrence, "dictated")).toBeNull();
  });
});
