import { scopedThreadKey, scopeThreadRef } from "@cocode/client-runtime/environment";
import {
  setPendingUserInputCustomAnswer,
  type PendingUserInputDraftAnswer,
  type PendingUserInputQuestion,
} from "@cocode/client-runtime/state/pending-user-input";
import {
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  questionDraftKeysForRequests,
  resolvedQuestionDraftKeys,
  userInputDraftKey,
} from "@cocode/client-runtime/state/thread-requests";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type EnvironmentId,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ThreadContextRecord,
  type ThreadId,
} from "@cocode/contracts";
import { create } from "zustand";
import {
  composerTargetKey,
  type ComposerThreadTarget,
  DraftId,
  resolveComposerDraftKey,
  useComposerDraftStore,
} from "./composerDraftStore";
import {
  cancelPreparingComposerImages,
  countPreparingComposerImages,
  getPreparingComposerImages,
  movePreparingComposerImagesToThread,
  returnPreparingComposerImagesFromThread,
} from "./components/chat/preparingComposerImages";
import { releaseDraftAttachments } from "./lib/attachmentUploadQueue";
import {
  carryDisplacedCustomAnswerIntoPrompt,
  threadContextsReferencedByAnswer,
} from "./pendingUserInput";
import { hasActiveVoiceInputMatching } from "./speech/voiceInputSession";

export const usePendingUserInputAnswers = create<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>(() => ({}));
export const usePendingUserInputQuestionIndex = create<Record<string, number>>(() => ({}));

const trackedPendingUserInputRequests = new Set<string>();

export function trackPendingUserInputRequest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
): void {
  trackedPendingUserInputRequests.add(userInputDraftKey(environmentId, threadId, requestId));
}

function pruneResolvedTrackedPendingRequests(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  pendingRequestIds: ReadonlyArray<string>,
): void {
  const threadPrefix = JSON.stringify([environmentId, threadId]).slice(0, -1) + ",";
  const pendingKeys = new Set(
    pendingRequestIds.map((requestId) => userInputDraftKey(environmentId, threadId, requestId)),
  );
  for (const key of trackedPendingUserInputRequests) {
    if (key.startsWith(threadPrefix) && !pendingKeys.has(key)) {
      trackedPendingUserInputRequests.delete(key);
    }
  }
}

function isPendingUserInputRequestLive(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
): boolean {
  return trackedPendingUserInputRequests.has(userInputDraftKey(environmentId, threadId, requestId));
}

export function hasActiveVoiceInputForQuestionRequest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  questions: ReadonlyArray<{ readonly id: string }>,
): boolean {
  const ownerKeys = new Set<string>(
    questions.map((question) =>
      questionAttachmentDraftId(environmentId, threadId, requestId, question.id),
    ),
  );
  const citationPrefixes = [...ownerKeys].map(
    (key) => `${JSON.stringify(["citation", key]).slice(0, -1)},`,
  );
  return hasActiveVoiceInputMatching(
    (ownerKey) =>
      ownerKeys.has(ownerKey) || citationPrefixes.some((prefix) => ownerKey.startsWith(prefix)),
  );
}

function readStoredPendingUserInputCustomAnswer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  question: Pick<PendingUserInputQuestion, "id" | "allowCustomAnswer" | "initialAnswer">,
): string | null {
  if (question.allowCustomAnswer === false) return null;
  if (!isPendingUserInputRequestLive(environmentId, threadId, requestId)) return null;
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  const stored = usePendingUserInputAnswers.getState()[requestKey];
  if (stored && Object.hasOwn(stored, question.id)) {
    return stored[question.id]?.customAnswer ?? "";
  }
  return question.initialAnswer ?? "";
}

function writeStoredPendingUserInputCustomAnswer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  question: PendingUserInputQuestion,
  customAnswer: string,
): boolean {
  if (question.allowCustomAnswer === false) return false;
  if (!isPendingUserInputRequestLive(environmentId, threadId, requestId)) return false;
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  usePendingUserInputAnswers.setState((existing) => ({
    ...existing,
    [requestKey]: {
      ...existing[requestKey],
      [question.id]: setPendingUserInputCustomAnswer(
        question,
        existing[requestKey]?.[question.id],
        customAnswer,
      ),
    },
  }));
  return true;
}

export function createPendingUserInputVoicePersistentDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly question: PendingUserInputQuestion;
  readonly questionIndex: number;
  readonly onOpen: () => void;
}) {
  const { environmentId, threadId, requestId, question, questionIndex, onOpen } = input;
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  return {
    readStoredText: () =>
      readStoredPendingUserInputCustomAnswer(environmentId, threadId, requestId, question),
    commitStoredText: (text: string) => {
      writeStoredPendingUserInputCustomAnswer(environmentId, threadId, requestId, question, text);
    },
    open: () => {
      if (!isPendingUserInputRequestLive(environmentId, threadId, requestId)) return;
      usePendingUserInputQuestionIndex.setState((existing) => ({
        ...existing,
        [requestKey]: questionIndex,
      }));
      onOpen();
    },
  };
}

function questionAttachmentDraftPrefix(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${encodeURIComponent(JSON.stringify(environmentId))}:question-${encodeURIComponent(JSON.stringify(threadId))}-`;
}

export function questionAttachmentDraftId(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
  questionId: string,
): DraftId {
  return DraftId.make(
    `${questionAttachmentDraftPrefix(environmentId, threadId)}${encodeURIComponent(JSON.stringify([requestId, questionId]))}`,
  );
}

type OpenQuestionAttachmentDraft = {
  readonly draftId: DraftId;
  readonly requestKeys: ReadonlyArray<DraftId>;
};

const openQuestionDrafts = new Map<string, OpenQuestionAttachmentDraft>();

export function openQuestionAttachmentDraft(
  threadRef: ScopedThreadRef,
): OpenQuestionAttachmentDraft | null {
  return openQuestionDrafts.get(scopedThreadKey(threadRef)) ?? null;
}

export function countQuestionRequestAttachments(draftId: DraftId): number | null {
  for (const draft of openQuestionDrafts.values()) {
    if (draft.draftId === draftId) return countQuestionAttachments(draft.requestKeys);
  }
  return null;
}

export function trackOpenQuestionAttachmentDraft(
  threadRef: ScopedThreadRef,
  draft: OpenQuestionAttachmentDraft,
): () => void {
  const key = scopedThreadKey(threadRef);
  openQuestionDrafts.set(key, draft);
  return () => {
    if (openQuestionDrafts.get(key) === draft) openQuestionDrafts.delete(key);
  };
}

export const useQuestionAttachmentPreparation = create<{ counts: Record<string, number> }>(() => ({
  counts: {},
}));

export function countQuestionAttachments(keys: ReadonlyArray<DraftId>): number {
  const store = useComposerDraftStore.getState();
  const { counts } = useQuestionAttachmentPreparation.getState();
  return keys.reduce((total, key) => {
    const draft = store.getComposerDraft(key);
    return total + (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + (counts[key] ?? 0);
  }, 0);
}

export function changeQuestionAttachmentPreparation(key: DraftId, delta: number): void {
  useQuestionAttachmentPreparation.setState((state) =>
    delta < 0 && !(key in state.counts)
      ? state
      : {
          counts: { ...state.counts, [key]: Math.max(0, (state.counts[key] ?? 0) + delta) },
        },
  );
}

const questionDownloads = new Map<DraftId, Set<AbortController>>();

export function reserveQuestionAttachmentDownload(key: DraftId) {
  const controller = new AbortController();
  const downloads = questionDownloads.get(key) ?? new Set();
  downloads.add(controller);
  questionDownloads.set(key, downloads);
  changeQuestionAttachmentPreparation(key, 1);
  return {
    signal: controller.signal,
    release: () => {
      if (questionDownloads.get(key) !== downloads || !downloads.delete(controller)) return;
      if (downloads.size === 0) questionDownloads.delete(key);
      changeQuestionAttachmentPreparation(key, -1);
    },
  };
}

function clearQuestionAttachmentPreparation(key: DraftId): void {
  const downloads = questionDownloads.get(key);
  questionDownloads.delete(key);
  useQuestionAttachmentPreparation.setState((state) => {
    if (!(key in state.counts)) return state;
    const next = { ...state.counts };
    delete next[key];
    return { counts: next };
  });
  for (const download of downloads ?? []) download.abort();
}

function countDraftAttachments(target: ComposerThreadTarget): number {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  return (
    (draft?.images.length ?? 0) +
    (draft?.files.length ?? 0) +
    countPreparingComposerImages(composerTargetKey(target))
  );
}

export function setQuestionAttachmentsAside(
  key: DraftId,
  target: ComposerThreadTarget,
  thread: ScopedThreadRef,
): ReadonlyArray<string> | null {
  const moving = countDraftAttachments(key);
  const preparing = getPreparingComposerImages(key);
  const store = useComposerDraftStore.getState();
  const sameDraft =
    resolveComposerDraftKey(store, target) === resolveComposerDraftKey(store, thread);
  const toComposer = sameDraft ? moving : moving - preparing.length;
  const toThread = sameDraft ? moving : preparing.length;
  if (
    (toComposer > 0 &&
      countDraftAttachments(target) + toComposer > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) ||
    (toThread > 0 && countDraftAttachments(thread) + toThread > PROVIDER_SEND_TURN_MAX_ATTACHMENTS)
  ) {
    return null;
  }
  movePreparingComposerImagesToThread(key, thread);
  clearQuestionAttachmentPreparation(key);
  const moved = store.moveAttachments(key, target);
  return [...moved, ...preparing.map(({ id }) => id)];
}

export function restoreQuestionAttachments(
  key: DraftId,
  from: ComposerThreadTarget,
  thread: ScopedThreadRef,
  ids: ReadonlyArray<string>,
): void {
  if (ids.length === 0) return;
  const wanted = new Set(ids);
  const store = useComposerDraftStore.getState();
  for (const id of store.moveAttachments(from, key, wanted)) wanted.delete(id);
  if (wanted.size === 0) return;
  if (composerTargetKey(from) !== scopedThreadKey(thread)) {
    for (const id of store.moveAttachments(thread, key, wanted)) wanted.delete(id);
  }
  const preparing = returnPreparingComposerImagesFromThread(thread, key, wanted);
  if (preparing > 0) changeQuestionAttachmentPreparation(key, preparing);
}

export function clearQuestionAttachmentDraft(
  key: DraftId,
  transferredIds?: ReadonlySet<string>,
): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(key);
  if (draft) {
    releaseDraftAttachments(
      [...draft.images, ...draft.files].filter(({ id }) => !transferredIds?.has(id)),
    );
    for (const image of draft.images) {
      if (!transferredIds?.has(image.id) && image.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(image.previewUrl);
      }
    }
  }
  store.clearComposerContent(key);
  if (countPreparingComposerImages(key) > 0) cancelPreparingComposerImages(key);
  clearQuestionAttachmentPreparation(key);
}

/** Clears the thread's question attachment drafts for every request outside `pendingRequestIds`. */
function pruneResolvedQuestionAttachmentDrafts(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  pendingRequestIds: ReadonlyArray<string>,
): void {
  const keys = new Set([
    ...Object.keys(useComposerDraftStore.getState().draftsByThreadKey),
    ...Object.keys(useQuestionAttachmentPreparation.getState().counts),
  ]);
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  for (const key of resolvedQuestionDraftKeys(keys, prefix, pendingRequestIds)) {
    clearQuestionAttachmentDraft(DraftId.make(key));
  }
}

function returnUnsentAnswersToThreadDraft(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  unansweredRequestIds: ReadonlyArray<RuntimeRequestId>,
): void {
  if (unansweredRequestIds.length === 0) return;
  const answers = usePendingUserInputAnswers.getState();
  const store = useComposerDraftStore.getState();
  const target = scopeThreadRef(environmentId, threadId);
  const currentPrompt = store.getComposerDraft(target)?.prompt ?? "";
  let prompt = currentPrompt;
  const threadContexts: ThreadContextRecord[] = [];
  for (const requestId of unansweredRequestIds) {
    const drafts = answers[userInputDraftKey(environmentId, threadId, requestId)] ?? {};
    for (const [questionId, { customAnswer }] of Object.entries(drafts)) {
      const nextPrompt = carryDisplacedCustomAnswerIntoPrompt(prompt, customAnswer);
      if (nextPrompt === prompt) continue;
      prompt = nextPrompt;
      const questionDraft = store.getComposerDraft(
        questionAttachmentDraftId(environmentId, threadId, requestId, questionId),
      );
      threadContexts.push(
        ...threadContextsReferencedByAnswer(
          customAnswer ?? "",
          questionDraft?.threadContexts ?? [],
        ),
      );
    }
  }
  if (prompt !== currentPrompt) {
    store.setPrompt(target, prompt);
    store.addThreadContexts(target, threadContexts, { appendReference: false });
  }

  const threadPrefix = questionAttachmentDraftPrefix(environmentId, threadId);
  for (const key of questionDraftKeysForRequests(
    Object.keys(useQuestionAttachmentPreparation.getState().counts),
    threadPrefix,
    unansweredRequestIds,
  )) {
    movePreparingComposerImagesToThread(key, target);
  }
  const sourceKeys = questionDraftKeysForRequests(
    Object.keys(store.draftsByThreadKey),
    threadPrefix,
    unansweredRequestIds,
  ).map((key) => DraftId.make(key));
  const sources = sourceKeys.flatMap((key) => {
    const draft = store.getComposerDraft(key);
    return draft === null ? [] : [draft];
  });
  const images = sources.flatMap(({ images }) => images);
  const files = sources.flatMap(({ files }) => files);
  if (images.length === 0 && files.length === 0) return;
  const restore = { restore: true, allowDuplicates: true };
  store.addImages(target, images, restore);
  store.addFiles(target, files, restore);
  const restored = useComposerDraftStore.getState().getComposerDraft(target);
  const transferred = new Set(
    [...(restored?.images ?? []), ...(restored?.files ?? [])].map(({ id }) => id),
  );
  // Only a mounted composer re-serializes images, so carry their saved copies for a reload.
  void store.appendPersistedAttachments(
    target,
    images,
    sources.flatMap(({ persistedAttachments }) => persistedAttachments),
  );
  for (const key of sourceKeys) clearQuestionAttachmentDraft(key, transferred);
}

onThreadRequestsResolved(({ environmentId, threadId, pendingRequestIds, unansweredRequestIds }) => {
  pruneResolvedTrackedPendingRequests(environmentId, threadId, pendingRequestIds);
  returnUnsentAnswersToThreadDraft(environmentId, threadId, unansweredRequestIds);
  usePendingUserInputAnswers.setState(
    (existing) =>
      pruneResolvedUserInputDrafts(existing, environmentId, threadId, pendingRequestIds),
    true,
  );
  usePendingUserInputQuestionIndex.setState(
    (existing) =>
      pruneResolvedUserInputDrafts(existing, environmentId, threadId, pendingRequestIds),
    true,
  );
  pruneResolvedQuestionAttachmentDrafts(environmentId, threadId, pendingRequestIds);
});
