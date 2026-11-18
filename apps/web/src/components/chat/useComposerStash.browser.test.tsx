import { EnvironmentId, RuntimeRequestId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { environmentContextRecord } from "../../lib/composerContextRecords";
import { isMacPlatform } from "../../lib/utils";
import {
  PROMPT_STASH_STORAGE_KEY,
  usePromptStashStore,
  writePromptStashStorageForTest,
} from "../../promptStashStore";
import {
  addPreparingComposerImages,
  countPreparingComposerImages,
  removePreparingComposerImages,
} from "./preparingComposerImages";
import { useComposerStash } from "./useComposerStash";
import { useComposerContextImport } from "./useComposerContextImport";

type StashInput = Parameters<typeof useComposerStash>[0];

function Harness({ input }: { input: StashInput }) {
  const { importContextRecords } = useComposerContextImport({
    environmentId: input.environmentId,
    linkedEnvironments: new Map(),
    activeThread: undefined,
    activeThreadId: input.routeThreadRef.threadId,
    composerDraftTarget: input.composerDraftTarget,
    attachmentDraftTarget: input.composerDraftTarget,
    attachmentTargetKey: input.attachmentTargetKey,
    attachmentTargetKeyRef: { current: input.attachmentTargetKey },
    questionAttachmentTarget: input.pendingUserInputs.length ? DraftId.make("stash-answer") : null,
    pendingUserInputs: input.pendingUserInputs,
    composerContextRecords: new Map(),
    composerImages: [],
    composerFilesRef: { current: [] },
    promptRef: input.promptRef,
    pendingThreadImportsRef: input.pendingThreadImportsRef,
    addComposerFilesToDraft: () => [],
  });
  const stash = useComposerStash({ ...input, importContextRecords });
  const [entry] = stash.stashQueue;
  return entry ? (
    <button type="button" onClick={() => void stash.restoreStashEntryStable(entry)}>
      Restore stashed prompt
    </button>
  ) : null;
}

function stashInput(target: DraftId, promptRef: { current: string }): StashInput {
  const environmentId = EnvironmentId.make("stash-env");
  return {
    environmentId,
    composerDraftTarget: target,
    promptRef,
    readAttachmentDraft: () => ({ images: [], files: [] }),
    readTerminalContexts: () => [],
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-thread") },
    projectSelectionRequired: false,
    pendingUserInputs: [],
    activePendingProgress: null,
    prompt: promptRef.current,
    composerMenuOpen: false,
    isComposerCollapsedMobile: false,
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerThreadContexts: [],
    attachmentTargetKey: target,
    isComposerDraftTargetOpen: () => true,
    composerEditorRef: { current: null },
    isRevertingCheckpoint: () => false,
    pendingThreadImportsRef: { current: new Map() },
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    importContextRecords: () => new Map(),
    expandMobileComposer: vi.fn(),
  };
}

async function pressStashShortcut() {
  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  await act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true }),
    );
  });
}

function cleanStash() {
  return {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
}

it("keeps the draft when stashing while a pasted image is still compressing", async () => {
  const target = DraftId.make("stash-preparing-image");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = cleanStash();
  addPreparingComposerImages(target, [
    {
      id: "pasted",
      name: "shot.png",
      file: new File(["png"], "shot.png", { type: "image/png" }),
      hidden: false,
    },
  ]);
  using _preparing = {
    [Symbol.dispose]: () => removePreparingComposerImages(target, new Set(["pasted"])),
  };
  const promptRef = { current: "Describe this screenshot" };
  await using _screen = await render(<Harness input={stashInput(target, promptRef)} />);
  await pressStashShortcut();

  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(promptRef.current).toBe("Describe this screenshot");
  expect(countPreparingComposerImages(target)).toBe(1);
});

it("keeps a machine stash through a blocked answer and restores it into the next draft", async () => {
  const source = DraftId.make("stash-machine-source");
  const destination = DraftId.make("stash-machine-destination");
  const drafts = useComposerDraftStore.getState();
  using _drafts = {
    [Symbol.dispose]: () => {
      drafts.clearComposerContent(source);
      drafts.clearComposerContent(destination);
    },
  };
  using _stash = cleanStash();
  const machine = environmentContextRecord(EnvironmentId.make("build-machine"), "Build machine");
  drafts.setPrompt(source, "Build on ");
  drafts.addEnvironmentContexts(source, [machine]);
  const sourcePrompt = { current: drafts.getComposerDraft(source)?.prompt ?? "" };
  await using screen = await render(<Harness input={stashInput(source, sourcePrompt)} />);
  await pressStashShortcut();
  expect(usePromptStashStore.getState().entries[0]?.records).toEqual([machine]);
  expect(drafts.getComposerDraft(source)?.environmentContexts ?? []).toEqual([]);

  const destinationInput = stashInput(destination, { current: "" });
  await screen.rerender(
    <Harness
      input={{
        ...destinationInput,
        pendingUserInputs: [
          {
            requestId: RuntimeRequestId.make("stash-blocked-answer"),
            createdAt: "2026-01-01T00:00:00.000Z",
            questions: [],
            responseCapability: "message",
            dismissible: false,
          },
        ],
      }}
    />,
  );
  await screen.getByRole("button", { name: "Restore stashed prompt" }).click();
  expect(usePromptStashStore.getState().entries[0]?.records).toEqual([machine]);
  expect(destinationInput.promptRef.current).toBe("");

  await screen.rerender(<Harness input={destinationInput} />);
  await screen.getByRole("button", { name: "Restore stashed prompt" }).click();
  await expect
    .poll(() => drafts.getComposerDraft(destination)?.environmentContexts)
    .toEqual([machine]);
  expect(usePromptStashStore.getState().entries).toEqual([]);
});
