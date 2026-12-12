import { describe, expect, it } from "vite-plus/test";

import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";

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
