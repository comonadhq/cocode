import { DEFAULT_RESOLVED_KEYBINDINGS } from "@cocode/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { DraftId } from "../../composerDraftStore";
import { composerCommandKeyHandler } from "./composerCommandKey";

function setup(prompt: string, composerRichTextEnabled: boolean) {
  const applyPromptReplacement = vi.fn(() => true);
  const submitComposer = vi.fn();
  const input: Parameters<typeof composerCommandKeyHandler>[0] = {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    }),
    sendShortcut: "enter",
    composerRichTextEnabled,
    routeKind: "draft",
    phase: "ready",
    canSteer: true,
    followUpBehavior: "queue",
    isSoftwareKeyboardOpen: false,
    isLiteralPendingAnswer: false,
    pendingUserInputs: [],
    promptHistoryEntries: [],
    promptHistoryPositionRef: { current: null },
    composerDraftTarget: DraftId.make("draft"),
    promptRef: { current: prompt },
    composerImagesRef: { current: [] },
    composerFilesRef: { current: [] },
    composerTerminalContextsRef: { current: [] },
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerEditorRef: {
      current: {
        focus: vi.fn(),
        focusAt: vi.fn(),
        focusAtEnd: vi.fn(),
        pasteAtCodeBlockEnd: () => false,
        readSelectionRange: () => ({ start: prompt.length, end: prompt.length }),
        captureAttachmentInsertion: () => undefined,
        requestCitationComment: vi.fn(),
        readSnapshot: () => ({
          value: prompt,
          cursor: prompt.length,
          expandedCursor: prompt.length,
          contextIds: [],
        }),
        isCaretOnVisualEdge: () => false,
      },
    },
    composerMenuItemsRef: { current: [] },
    activeComposerMenuItemRef: { current: null },
    setComposerDraftPrompt: vi.fn(),
    setComposerDraftThreadContexts: vi.fn(),
    setComposerDraftEnvironmentContexts: vi.fn(),
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    setComposerHighlightedItemId: vi.fn(),
    dismissComposerTrigger: vi.fn(),
    nudgeComposerMenuHighlight: vi.fn(),
    onSelectComposerItem: vi.fn(),
    resolveActiveComposerTrigger: () => ({ trigger: null }),
    readComposerSnapshot: () => ({ value: prompt }),
    applyPromptReplacement,
    submitComposer,
    promptSuggestion: null,
    dismissPromptSuggestion: vi.fn(),
  };
  return {
    input,
    onKey: composerCommandKeyHandler(input),
    applyPromptReplacement,
    submitComposer,
  };
}

function keyEvent(key: string, shiftKey: boolean) {
  return { key, shiftKey, ctrlKey: false, metaKey: false, altKey: false } as KeyboardEvent;
}

describe.each([false, true])("prompt suggestion keys (rich text: %s)", (richText) => {
  it.each(["Tab", "ArrowRight"])(
    "[control:sync-fix-49818] accepts the suggestion with plain %s",
    (key) => {
      const { input, applyPromptReplacement, submitComposer } = setup("", richText);
      const onKey = composerCommandKeyHandler({ ...input, promptSuggestion: "Run the checks" });

      expect(onKey(key, keyEvent(key, false))).toBe(true);
      expect(applyPromptReplacement).toHaveBeenCalledWith(0, 0, "Run the checks");
      expect(submitComposer).not.toHaveBeenCalled();
    },
  );

  it("leaves right arrow navigation and composition to the editor", () => {
    const { input, applyPromptReplacement } = setup("", richText);
    const onKey = composerCommandKeyHandler({ ...input, promptSuggestion: "Run the checks" });
    for (const modifier of ["shiftKey", "ctrlKey", "altKey", "metaKey", "isComposing"]) {
      expect(onKey("ArrowRight", { ...keyEvent("ArrowRight", false), [modifier]: true })).toBe(
        false,
      );
    }
    expect(onKey("ArrowRight", { ...keyEvent("ArrowRight", false), keyCode: 229 })).toBe(false);
    expect(input.onSelectComposerItem).not.toHaveBeenCalled();
    expect(applyPromptReplacement).not.toHaveBeenCalled();

    for (const overrides of [
      { promptSuggestion: null },
      { promptRef: { current: "my draft" } },
      {
        resolveActiveComposerTrigger: () => ({
          trigger: { kind: "slash-command" as const, query: "", rangeStart: 0, rangeEnd: 1 },
        }),
      },
    ]) {
      const guarded = composerCommandKeyHandler({
        ...input,
        promptSuggestion: "Run the checks",
        ...overrides,
      });
      expect(guarded("ArrowRight", keyEvent("ArrowRight", false))).toBe(false);
    }
    expect(applyPromptReplacement).not.toHaveBeenCalled();
  });
});

it("[control:sync-fix-49874] reads context only for submission keys", () => {
  const { input, submitComposer } = setup("run", true);
  const getShortcutContext = vi.fn(input.getShortcutContext);
  const resolveActiveComposerTrigger = vi.fn(input.resolveActiveComposerTrigger);
  const onKey = composerCommandKeyHandler({
    ...input,
    getShortcutContext,
    resolveActiveComposerTrigger,
  });
  for (const key of ["a", "t", "ArrowRight"]) {
    expect(onKey(key, keyEvent(key, false))).toBe(false);
  }
  expect(resolveActiveComposerTrigger).not.toHaveBeenCalled();
  expect(onKey("Enter", { ...keyEvent("Enter", false), keyCode: 229 })).toBe(false);
  expect(submitComposer).not.toHaveBeenCalled();
  expect(getShortcutContext).not.toHaveBeenCalled();
  expect(onKey("Enter", keyEvent("Enter", false))).toBe(true);
  expect(submitComposer).toHaveBeenCalledOnce();
});

describe.each([false, true])("composer list keys (rich text: %s)", (richText) => {
  it.each([
    { prompt: "1. item", key: "Enter", shift: true },
    { prompt: "1. item", key: "Tab", shift: false },
    { prompt: "  1. item", key: "Tab", shift: true },
  ])("edits lists only in rich text for $key on $prompt", ({ prompt, key, shift }) => {
    const { onKey, applyPromptReplacement, submitComposer } = setup(prompt, richText);
    onKey(key, keyEvent(key, shift));
    expect(applyPromptReplacement).toHaveBeenCalledTimes(richText ? 1 : 0);
    expect(submitComposer).not.toHaveBeenCalled();
  });
});

it("[control:sync-fix-51427] sends with the configured modifier and keeps plain Enter for menu selection", () => {
  for (const modifier of ["ctrlKey", "metaKey"]) {
    const { input, submitComposer } = setup("/", true);
    const onKey = composerCommandKeyHandler({
      ...input,
      sendShortcut: "mod-enter",
      routeKind: "server",
      composerMenuItemsRef: {
        current: [
          {
            id: "model",
            type: "slash-command",
            command: "model",
            label: "/model",
            description: "",
          },
        ],
      },
      resolveActiveComposerTrigger: () => ({
        trigger: { kind: "slash-command", query: "", rangeStart: 0, rangeEnd: 1 },
      }),
    });
    expect(onKey("Enter", { ...keyEvent("Enter", false), [modifier]: true })).toBe(true);
    expect(input.onSelectComposerItem).not.toHaveBeenCalled();
    expect(submitComposer).toHaveBeenCalledWith(undefined, "auto", "foreground");
    expect(onKey("Enter", keyEvent("Enter", false))).toBe(true);
    expect(input.onSelectComposerItem).toHaveBeenCalledTimes(1);
    expect(submitComposer).toHaveBeenCalledTimes(1);
  }
});
