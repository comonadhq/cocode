import { EnvironmentId, RuntimeRequestId, ThreadId } from "@cocode/contracts";
import { threadContextRecord } from "@cocode/shared/composerContextReferences";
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
import { BackgroundThreadContext } from "./backgroundThread";
import { useComposerStash } from "./useComposerStash";
import { useComposerContextImport } from "./useComposerContextImport";

type StashInput = Parameters<typeof useComposerStash>[0];

function Harness({ input }: { input: StashInput }) {
  const { importContextRecords } = useComposerContextImport({
    environmentId: input.environmentId,
    linkedEnvironments: input.linkedEnvironments,
    activeThread: undefined,
    activeThreadId: input.routeThreadRef.threadId,
    composerDraftTarget: input.composerDraftTarget,
    attachmentDraftTarget: input.composerDraftTarget,
    attachmentTargetKey: input.attachmentTargetKey,
    questionAttachmentTarget: input.pendingUserInputs.length ? DraftId.make("stash-answer") : null,
    pendingUserInputs: input.pendingUserInputs,
    composerContextRecords: new Map(),
    composerImages: [],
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
    linkedEnvironments: new Map(),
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

it("[control:stash-machine-owner] retains the machine stash through a blocked answer", async () => {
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

it("[control:sync-fix-52363] keeps a thread mention stashed until the destination links its environment", async () => {
  const target = DraftId.make("stash-foreign-thread");
  const drafts = useComposerDraftStore.getState();
  using _draft = {
    [Symbol.dispose]: () => drafts.clearComposerContent(target),
  };
  using _stash = cleanStash();
  const foreign = threadContextRecord(
    { environmentId: EnvironmentId.make("other"), threadId: ThreadId.make("foreign") },
    "Other thread",
  );
  drafts.setPrompt(target, "Compare ");
  drafts.addThreadContexts(target, [foreign]);
  const original = (drafts.getComposerDraft(target)?.prompt ?? "") + "with this thread";
  drafts.setPrompt(target, original);
  const promptRef = { current: original };
  await using screen = await render(
    <Harness input={{ ...stashInput(target, promptRef), composerThreadContexts: [foreign] }} />,
  );
  await pressStashShortcut();
  const stashed = usePromptStashStore.getState().entries;
  expect(stashed[0]?.records).toEqual([foreign]);
  await screen.getByRole("button", { name: "Restore stashed prompt" }).click();
  expect(usePromptStashStore.getState().entries).toEqual(stashed);
  expect(promptRef.current).toBe("");
  await screen.rerender(
    <Harness
      input={{
        ...stashInput(target, promptRef),
        linkedEnvironments: new Map([[foreign.environmentId, "Other"]]),
      }}
    />,
  );
  await screen.getByRole("button", { name: "Restore stashed prompt" }).click();
  await vi.waitFor(() =>
    expect(drafts.getComposerDraft(target)?.threadContexts).toEqual([foreign]),
  );
  expect(promptRef.current).toBe(original);
  expect(usePromptStashStore.getState().entries).toEqual([]);
});

it("stashes a side chat's prompt when Mod+S is pressed inside its pane", async () => {
  const target = DraftId.make("stash-side-chat");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = cleanStash();
  const environmentId = EnvironmentId.make("stash-env");
  const promptRef = { current: "Side chat question" };
  const input = {
    ...stashInput(target, promptRef),
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-side-thread") },
  } satisfies StashInput;
  // SideThreadPane renders an on-screen side chat this way.
  await using screen = await render(
    <BackgroundThreadContext value>
      <div data-side-chat-pane="stash-side-thread">
        <textarea aria-label="Side chat composer" />
        <Harness input={input} />
      </div>
    </BackgroundThreadContext>,
  );

  const composer = screen.container.querySelector("textarea")!;
  composer.focus();
  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const event = new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true });
  await act(() => {
    composer.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(true);
  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Side chat question",
    ]);
  });
});

function queuedEditInput(
  target: ReturnType<typeof DraftId.make>,
  promptRef: { current: string },
  editingQueuedMessage: NonNullable<StashInput["editingQueuedMessage"]>,
): StashInput {
  const environmentId = EnvironmentId.make("stash-env");
  return {
    ...stashInput(target, promptRef),
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-queued-thread") },
    editingQueuedMessage,
  };
}

it("moves an edited queued message to the stash and ends the edit", async () => {
  const target = DraftId.make("stash-queued-edit");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = cleanStash();
  const promptRef = { current: "Queued follow-up, edited" };
  const onMovedToStash = vi.fn();
  await using _screen = await render(
    <Harness
      input={queuedEditInput(target, promptRef, { canMoveToStash: true, onMovedToStash })}
    />,
  );

  await pressStashShortcut();

  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Queued follow-up, edited",
    ]);
  });
  expect(onMovedToStash).toHaveBeenCalledTimes(1);
  expect(promptRef.current).toBe("");
});

it("leaves an edited queued message alone when the stash cannot hold all of it", async () => {
  const target = DraftId.make("stash-queued-edit-attachments");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = cleanStash();
  const promptRef = { current: "Queued follow-up with a screenshot" };
  const onMovedToStash = vi.fn();
  await using _screen = await render(
    <Harness
      input={queuedEditInput(target, promptRef, { canMoveToStash: false, onMovedToStash })}
    />,
  );

  await pressStashShortcut();

  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(onMovedToStash).not.toHaveBeenCalled();
  expect(promptRef.current).toBe("Queued follow-up with a screenshot");
});
