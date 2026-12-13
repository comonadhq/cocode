import {
  makeThreadRequestsResolvedAnnouncer,
  userInputDraftKey,
} from "@cocode/client-runtime/state/thread-requests";
import { scopedThreadKey, scopeProjectRef } from "@cocode/client-runtime/environment";
import {
  ApprovalRequestId,
  EnvironmentId,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RuntimeRequestId,
  ThreadId,
} from "@cocode/contracts";
import { threadContextRecord } from "@cocode/shared/composerContextReferences";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
  countPreparingComposerImages,
} from "./components/chat/preparingComposerImages";
import { DraftId, queuedRunEditDraftId, useComposerDraftStore } from "./composerDraftStore";
import { formatInlineContextReference } from "./lib/composerContextReferences";
import { threadContextReference } from "./lib/composerContextRecords";
import {
  createPendingUserInputVoicePersistentDraft,
  trackPendingUserInputRequest,
  usePendingUserInputQuestionIndex,
  questionAttachmentDraftId,
  reserveQuestionAttachmentDownload,
  setQuestionAttachmentsAside,
  restoreQuestionAttachments,
  changeQuestionAttachmentPreparation,
  clearQuestionAttachmentDraft,
  usePendingUserInputAnswers,
  useQuestionAttachmentPreparation,
} from "./questionAttachments";

const release = vi.hoisted(() => vi.fn());
vi.mock("./lib/attachmentUploadQueue", () => ({ releaseDraftAttachments: release }));
const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const requestId = ApprovalRequestId.make("request-1");
beforeEach(() => {
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  useQuestionAttachmentPreparation.setState({ counts: {} });
  usePendingUserInputAnswers.setState({}, true);
  release.mockClear();
});
it("keeps question files separate from the normal draft and other questions", () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const store = useComposerDraftStore.getState();
  const first = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const second = questionAttachmentDraftId(environmentId, threadId, requestId, "second");
  store.setPrompt({ environmentId, threadId }, "Unsent prompt");
  const image = {
    type: "image" as const,
    id: "image-1",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: "blob:question-image",
    file: new File(["image"], "image.png", { type: "image/png" }),
  };
  store.addImages(first, [image]);
  store.addFiles(second, [
    {
      type: "file",
      id: "file-1",
      name: "spec.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["spec"], "spec.txt", { type: "text/plain" }),
    },
  ]);
  changeQuestionAttachmentPreparation(first, 1);
  expect(store.getComposerDraft(first)?.images).toHaveLength(1);
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  clearQuestionAttachmentDraft(first);
  expect(store.getComposerDraft(first)).toBeNull();
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  expect(store.getComposerDraft({ environmentId, threadId })?.prompt).toBe("Unsent prompt");
  expect(useQuestionAttachmentPreparation.getState().counts[first]).toBeUndefined();
  expect(release).toHaveBeenCalledWith([image]);
  expect(revoke).toHaveBeenCalledWith(image.previewUrl);
  revoke.mockRestore();
});

it("[control:sync-fix-49906] keeps a download set aside by an option out of the replacement answer", async () => {
  const key = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const thread = { environmentId, threadId };
  const stale = reserveQuestionAttachmentDownload(key);
  const replacement = Promise.withResolvers<ReturnType<typeof reserveQuestionAttachmentDownload>>();
  stale.signal.addEventListener(
    "abort",
    () => replacement.resolve(reserveQuestionAttachmentDownload(key)),
    { once: true },
  );
  expect(setQuestionAttachmentsAside(key, thread, thread)).toEqual([]);
  expect(stale.signal.aborted).toBe(true);
  const current = await replacement.promise;
  stale.release();
  expect(useQuestionAttachmentPreparation.getState().counts[key]).toBe(1);
  expect(current.signal.aborted).toBe(false);
  current.release();
  expect(useQuestionAttachmentPreparation.getState().counts[key] ?? 0).toBe(0);
});

it("clears attachment drafts for requests the thread resolved, wherever they were answered", () => {
  const store = useComposerDraftStore.getState();
  const pending = RuntimeRequestId.make("pending");
  const resolved = RuntimeRequestId.make("resolved");
  const otherThread = ThreadId.make("thread-2");
  const keep = questionAttachmentDraftId(environmentId, threadId, pending, "first");
  const drop = questionAttachmentDraftId(environmentId, threadId, resolved, "first");
  const elsewhere = questionAttachmentDraftId(environmentId, otherThread, resolved, "first");
  for (const key of [keep, drop, elsewhere]) store.setPrompt(key, "Answer context");
  changeQuestionAttachmentPreparation(drop, 1);
  usePendingUserInputAnswers.setState({
    [userInputDraftKey(environmentId, threadId, resolved)]: { first: { customAnswer: "Sent" } },
  });

  // The thread's projection synchronizes with only `pending` left, e.g. after
  // `resolved` was answered on another device while no composer showed it.
  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([
    { id: pending, status: "pending" },
    { id: resolved, status: "resolved" },
  ]);

  expect(store.getComposerDraft(keep)?.prompt).toBe("Answer context");
  expect(store.getComposerDraft(drop)).toBeNull();
  expect(store.getComposerDraft(elsewhere)?.prompt).toBe("Answer context");
  expect(useQuestionAttachmentPreparation.getState().counts[drop]).toBeUndefined();
  expect(store.getComposerDraft({ environmentId, threadId })).toBeNull();
  expect(usePendingUserInputAnswers.getState()).toEqual({});
});

it.each(["cancelled", "expired"] as const)(
  "[control:int-question-web-files] returns answers, references, and files when a question is %s",
  (status) => {
    const store = useComposerDraftStore.getState();
    const request = RuntimeRequestId.make("stopped");
    const reference = threadContextRecord(
      { environmentId, threadId: ThreadId.make("reference-thread") },
      "Reference work",
    );
    const answer = `Purple, like ${formatInlineContextReference(threadContextReference(reference))}`;
    store.setPrompt({ environmentId, threadId }, "Earlier draft");
    const first = questionAttachmentDraftId(environmentId, threadId, request, "first");
    store.setThreadContexts(first, [reference]);
    const photo = {
      type: "image" as const,
      id: "photo",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 5,
      previewUrl: "blob:photo",
      file: new File(["photo"], "photo.png", { type: "image/png" }),
    };
    const savedPhoto = {
      id: "photo",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 5,
      dataUrl: "data:image/png;base64,cGhvdG8=",
    };
    store.addImages(first, [photo]);
    void store.syncPersistedAttachments(first, [savedPhoto]);
    store.addFiles(questionAttachmentDraftId(environmentId, threadId, request, "no-answer"), [
      {
        type: "file",
        id: "notes",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        file: new File(["notes"], "notes.txt", { type: "text/plain" }),
      },
    ]);
    usePendingUserInputAnswers.setState({
      [userInputDraftKey(environmentId, threadId, request)]: {
        first: { customAnswer: answer },
        second: { customAnswer: "  " },
        third: { customAnswer: "Also this" },
      },
    });

    makeThreadRequestsResolvedAnnouncer(environmentId, threadId)([{ id: request, status }]);

    const restored = store.getComposerDraft({ environmentId, threadId });
    expect(restored).toMatchObject({
      prompt: `Earlier draft\n\n${answer}\n\nAlso this`,
      threadContexts: [reference],
      files: [expect.objectContaining({ id: "notes" })],
      images: [photo],
      persistedAttachments: [savedPhoto],
    });
    expect(store.getComposerDraft(first)).toBeNull();
    expect(usePendingUserInputAnswers.getState()).toEqual({});
  },
);

it.each([
  { target: "queued edit", full: "queued edit", ready: 1, preparing: 1, setAside: true },
  { target: "queued edit", full: "thread", ready: 2, preparing: 0, setAside: true },
  { target: "draft thread", full: "draft thread", ready: 1, preparing: 1, setAside: false },
] as const)(
  "[control:sync-input-53093] answering from a $target while the $full is one short of the limit sets aside: $setAside",
  ({ target, full, ready, preparing, setAside }) => {
    const store = useComposerDraftStore.getState();
    const thread = { environmentId, threadId };
    const key = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
    onTestFinished(() => {
      cancelPreparingComposerImages(key);
      cancelPreparingComposerImages(scopedThreadKey(thread));
    });
    const draftThread = DraftId.make("draft-1");
    if (target === "draft thread") {
      store.setProjectDraftThreadId(
        scopeProjectRef(environmentId, ProjectId.make("project-1")),
        draftThread,
        { threadId },
      );
    }
    const drafts = {
      thread,
      "queued edit": queuedRunEditDraftId(thread, "run-1"),
      "draft thread": draftThread,
    };
    const file = (id: string) => ({
      type: "file" as const,
      id,
      name: `${id}.txt`,
      mimeType: "text/plain",
      sizeBytes: 1,
      file: new File(["x"], `${id}.txt`, { type: "text/plain" }),
    });
    const filler = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, i) =>
      file(`filler-${i}`),
    );
    store.addFiles(drafts[full], filler);
    const readyIds = Array.from({ length: ready }, (_, i) => `ready-${i}`);
    store.addFiles(key, readyIds.map(file));
    const preparingIds = Array.from({ length: preparing }, (_, i) => `preparing-${i}`);
    addPreparingComposerImages(
      key,
      preparingIds.map((id) => ({
        id,
        name: `${id}.png`,
        file: new File(["p"], id),
        hidden: false,
      })),
    );

    expect(setQuestionAttachmentsAside(key, drafts[target], thread)).toEqual(
      setAside ? [...readyIds, ...preparingIds] : null,
    );
    const landed = store.getComposerDraft(drafts[target])?.files.map(({ id }) => id) ?? [];
    expect(landed.filter((id) => id.startsWith("ready-"))).toEqual(setAside ? readyIds : []);
    expect(countPreparingComposerImages(scopedThreadKey(thread))).toBe(setAside ? preparing : 0);
    if (setAside) {
      restoreQuestionAttachments(key, drafts[target], thread, [...readyIds, ...preparingIds]);
    }
    expect(store.getComposerDraft(key)?.files.map(({ id }) => id)).toEqual(readyIds);
    expect(countPreparingComposerImages(key)).toBe(preparing);
  },
);

it("[control:sync-fix-52134-question] persists question voice drafts while pending and stops writing once resolved", () => {
  const request = RuntimeRequestId.make("voice-question");
  const requestKey = userInputDraftKey(environmentId, threadId, request);
  const question = {
    id: "q2",
    options: [{ label: "Option A", value: "a" }],
    initialAnswer: "seed",
  };
  const onOpen = vi.fn();
  trackPendingUserInputRequest(environmentId, threadId, request);
  const draft = createPendingUserInputVoicePersistentDraft({
    environmentId,
    threadId,
    requestId: request,
    question,
    questionIndex: 1,
    onOpen,
  });

  expect(draft.readStoredText()).toBe("seed");
  usePendingUserInputAnswers.setState({
    [requestKey]: { q2: { customAnswer: "", selectedOptionValues: ["a"] } },
  });
  expect(draft.readStoredText()).toBe("");
  draft.commitStoredText("dictated answer");
  expect(usePendingUserInputAnswers.getState()[requestKey]?.q2).toEqual({
    customAnswer: "dictated answer",
  });

  draft.open();
  expect(usePendingUserInputQuestionIndex.getState()[requestKey]).toBe(1);
  expect(onOpen).toHaveBeenCalledOnce();

  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([{ id: request, status: "resolved" }]);
  expect(draft.readStoredText()).toBeNull();
  draft.commitStoredText("ignored after resolved announcement");
  expect(usePendingUserInputAnswers.getState()[requestKey]).toBeUndefined();
});
