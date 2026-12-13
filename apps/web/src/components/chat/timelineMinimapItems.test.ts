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
  it("[control:sync-fix-52498] keeps quote and file chip punctuation literal beside formatted Markdown", () => {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("assistant-1"),
      text: "Array[int](0) misses on a cold start.",
      start: 0,
      end: 37,
      comment: "why *twice*?",
      prefix: "",
      suffix: "",
    });
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("init"),
      label: "__init__.py",
    });
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: `${quote}\nWhere do ${file} and [math.ts](src/math.ts) cover this **now**?`,
      assistantText: null,
    });
    expect(preview?.userText).toBe(
      "Array[int](0) misses on a cold start. Comment: why *twice*? Where do __init__.py and math.ts cover this now?",
    );
  });
  it("[control:sync-fix-52498-boundary] counts a file chip by its visible label at the preview boundary", () => {
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("init"),
      label: "__init__.py",
    });
    const prefix = "\ue000" + "x".repeat(1486) + " ";
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: `${prefix}${file}🏆`,
      assistantText: null,
    });
    expect(preview?.userText).toBe(prefix + "__init__.py");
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
  it("[control:sync-fix-53204] leaves out a GitHub alert marker the message shows as the callout's label", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: "> [!NOTE]\n> Run the tests first.",
      assistantText: "Done.\n\n> [!warning]\n> The cache is cold.\n\n> [!TIP] Keep this.",
    });
    expect(preview?.userText).toBe("Run the tests first.");
    expect(preview?.assistantText).toBe("Done. The cache is cold. [!TIP] Keep this.");
  });
  it("[control:sync-fix-53314] runs the text inside inline HTML together, as the reply shows it", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "Press <kbd><kbd>Ctrl</kbd>+<kbd>C</kbd></kbd>, then <b>`vp test`.</b>",
    });
    expect(preview?.assistantText).toBe("Press Ctrl+C, then vp test.");
  });
  it("[control:sync-fix-53407] previews Codex citations, follow-ups and templates as the chip and label they show", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText:
        'Is <div class="x"> in :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} or `:codex-file-citation{path="/a.ts"}`?',
      assistantText:
        'See :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} and :codex-followup[**run** `vp test`]{prompt="Run the tests"}.\n\n::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/skills/hello" display_name="Hello World" artifact_kind="document"}',
    });
    expect(preview?.userText).toBe(
      'Is <div class="x"> in app.ts or :codex-file-citation{path="/a.ts"}?',
    );
    expect(preview?.assistantText).toBe(
      "See app.ts and run vp test. Hello World (Document template)",
    );
  });

  it("[control:sync-fix-53641] runs the text inside u, mark and small together, as the reply shows it", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "<mark>**Note**: run</mark> <u>`vp test`.</u> <small>See *docs*.</small>",
    });
    expect(preview?.assistantText).toBe("Note: run vp test. See docs.");
  });

  it("[control:sync-fix-53750] runs the text inside a details summary together, as the reply shows it", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText:
        "<details>\n<summary>Test output (<code>vp test</code>)</summary>\n\nAll 12 tests passed.\n\n</details>",
    });
    expect(preview?.assistantText).toBe("Test output (vp test) All 12 tests passed.");
  });

  it("[control:sync-fix-53750-definitions] runs the text inside a definition list's terms and details together", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText:
        "<dl>\n<dt><code>--force</code>:</dt>\n<dd>Skips the <b>check</b>.</dd>\n<dt>Term</dt><dd><p>One.</p><p>Two.</p></dd></dl>",
    });
    expect(preview?.assistantText).toBe("--force: Skips the check. Term One. Two.");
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
