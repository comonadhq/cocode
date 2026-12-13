import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, MessageId, ThreadId } from "@cocode/contracts";
import { serializeAssistantCitation } from "@cocode/shared/assistantCitations";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@cocode/shared/composerContextReferences";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { deriveTimelineMinimapItems, resolveTimelineMinimapPreview } from "./timelineMinimapItems";

describe("resolveTimelineMinimapPreview", () => {
  it("previews a quote, a context chip and a file link in the user's message as their text", () => {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("assistant-1"),
      text: "The cache misses on a cold start.",
      start: 0,
      end: 33,
      prefix: "",
      suffix: "",
    });
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("readme"),
      label: "README.md",
    });
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: `${quote}\nWhere do ${file} and [math.ts](src/math.ts) cover this?`,
      assistantText: null,
    });
    expect(preview?.userText).toBe(
      "The cache misses on a cold start. Where do README.md and math.ts cover this?",
    );
  });
  it("[control:sync-fix-50260] keeps single tildes as the user message bubble shows them", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: "Deploy takes 2~3 days, review 4~5 days",
      assistantText: null,
    });
    expect(preview?.userText).toBe("Deploy takes 2~3 days, review 4~5 days");
  });
});

it("[control:sync-fix-51614] keeps the last nonblank reply within each user turn", () => {
  const createdAt = "2026-09-01T00:00:00Z";
  const row = (id: string, role: "user" | "assistant", text: string): MessagesTimelineRow => ({
    kind: "message",
    id,
    createdAt,
    message: {
      id: MessageId.make(id),
      role,
      text,
      createdAt,
      runId: null,
      updatedAt: createdAt,
      streaming: false,
    },
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  });
  expect(
    deriveTimelineMinimapItems([
      row("u1", "user", "Status?"),
      row("a1", "assistant", "Checking"),
      row("a2", "assistant", "Complete"),
      row("a3", "assistant", " \n"),
      row("u2", "user", "Next?"),
      row("a4", "assistant", ""),
    ]),
  ).toEqual([
    { id: "u1", rowIndex: 0, userText: "Status?", assistantText: "Complete" },
    { id: "u2", rowIndex: 4, userText: "Next?", assistantText: null },
  ]);
});
