import { settlePromise, squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { Atom, AsyncResult } from "effect/reactivity";

import { prepareTurnAttachments } from "../lib/attachmentUpload";
import { scopedThreadKey } from "../lib/scopedEntities";
import { retainComposerAttachmentFileForPreview } from "../lib/composerAttachmentPreviewRetention";
import {
  isFileBackedComposerAttachment,
  type DraftComposerAttachment,
} from "../lib/composerImages";
import {
  composerAttachmentUploadKey,
  composerAttachmentFileIdentity,
  composerDraftEnvironmentId,
  canUploadComposerAttachment,
  createComposerAttachmentUploadQueue,
  type ComposerAttachmentUploadRequest,
} from "../lib/composerAttachmentUploadQueue";
import type { ComposerAttachmentUploadState } from "../lib/composerAttachmentUploadState";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { flattenQueuedThreadMessages, threadOutboxManager } from "./thread-outbox";
import { dispatchingQueuedMessageIdsAtom, editingQueuedMessageIdsAtom } from "./use-thread-outbox";
import {
  ComposerDraftPersistenceError,
  type ComposerDraft,
  composerDraftsAtom,
  composerDraftUploadSourcesAtom,
  ensureComposerDraftsLoaded,
  flushComposerDrafts,
  setComposerDraftAttachmentUpload,
} from "./use-composer-drafts";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./session";
import { workspaceConnections } from "./workspace";

const isComposerDraftPersistenceError = Schema.is(ComposerDraftPersistenceError);

export {
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
} from "../lib/composerAttachmentUploadQueue";

export const composerAttachmentUploadsAtom = Atom.make<
  Readonly<Record<string, ComposerAttachmentUploadState>>
>({}).pipe(Atom.keepAlive);
const uploadStateAtom = Atom.family((key: string) =>
  Atom.map(composerAttachmentUploadsAtom, (states) => states[key]),
);
let uploadQueue: ReturnType<typeof createComposerAttachmentUploadQueue> | null = null;

export function useComposerAttachmentUploadState(
  environmentId: EnvironmentId | undefined,
  attachmentId: string,
) {
  return useAtomValue(
    uploadStateAtom(environmentId ? composerAttachmentUploadKey(environmentId, attachmentId) : ""),
  );
}

export function retryComposerAttachmentUpload(environmentId: EnvironmentId, attachmentId: string) {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
  uploadQueue?.retry(environmentId, attachmentId);
}

export function composerAttachmentUploadRequests(input: {
  readonly drafts: Readonly<Record<string, Pick<ComposerDraft, "attachments" | "project">>>;
  readonly queuedMessagesByThreadKey: Parameters<typeof flattenQueuedThreadMessages>[0];
  readonly knownEnvironmentIds: Iterable<EnvironmentId>;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly operableEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly serverConfigs: ReadonlyMap<
    EnvironmentId,
    Parameters<typeof canUploadComposerAttachment>[1]
  >;
}): ReadonlyArray<ComposerAttachmentUploadRequest> {
  const queued = flattenQueuedThreadMessages(input.queuedMessagesByThreadKey);
  const uploadRequests = (
    environmentId: EnvironmentId | null,
    attachments: ReadonlyArray<DraftComposerAttachment>,
  ) => {
    if (
      environmentId === null ||
      !input.connectedEnvironmentIds.has(environmentId) ||
      !input.operableEnvironmentIds.has(environmentId)
    )
      return [];
    return attachments
      .filter((attachment) =>
        canUploadComposerAttachment(attachment, input.serverConfigs.get(environmentId)),
      )
      .map((attachment) => ({ environmentId, attachment }));
  };
  return [
    ...queued.flatMap((message) => uploadRequests(message.environmentId, message.attachments)),
    ...Object.entries(input.drafts).flatMap(([key, draft]) =>
      uploadRequests(
        composerDraftEnvironmentId(key, input.knownEnvironmentIds, queued, draft),
        draft.attachments,
      ),
    ),
  ];
}

// Each connected environment's session is read here so a granted or revoked
// operate scope re-syncs the queue.
const composerAttachmentUploadRequestsAtom = Atom.make((get) => {
  const environments = get(workspaceConnections.environmentsAtom);
  const connected = environments.filter(
    (environment) => environment.connectionState === "connected",
  );
  const operableEnvironmentIds = new Set<EnvironmentId>();
  for (const { environmentId } of connected) {
    if (
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationOperateScope,
      )
    ) {
      operableEnvironmentIds.add(environmentId);
    }
  }
  return composerAttachmentUploadRequests({
    drafts: get(composerDraftUploadSourcesAtom),
    queuedMessagesByThreadKey: get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
    knownEnvironmentIds: environments.map((environment) => environment.environmentId),
    connectedEnvironmentIds: new Set(connected.map((environment) => environment.environmentId)),
    operableEnvironmentIds,
    serverConfigs: get(environmentServerConfigsAtom),
  });
}).pipe(Atom.withLabel("mobile:composer-attachment-upload-requests"));

/**
 * Uploads draft attachments to their environment as soon as it is connected and
 * operable. The queue follows the requests atom for its whole lifetime.
 */
export function createComposerAttachmentUploadWorker(
  requestsAtom: Atom.Atom<
    ReadonlyArray<ComposerAttachmentUploadRequest>
  > = composerAttachmentUploadRequestsAtom,
) {
  ensureComposerDraftsLoaded();
  const queue = createComposerAttachmentUploadQueue({
    onChange: (states) => appAtomRegistry.set(composerAttachmentUploadsAtom, states),
    upload: async ({ environmentId, attachment }, signal, onProgress) => {
      const release = isFileBackedComposerAttachment(attachment)
        ? retainComposerAttachmentFileForPreview(attachment)
        : undefined;
      const prepared = await settlePromise(() =>
        prepareTurnAttachments({
          environmentId,
          attachments: [attachment],
          supportsImageUploads: true,
          signal,
          onUploadProgress: (_, progress) => onProgress(progress),
          persistUploadedReferences: async ([uploaded]) => {
            const mayUpload = () =>
              !signal.aborted && readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
            if (
              !mayUpload() ||
              uploaded?.uploadedAttachmentId === undefined ||
              uploaded.uploadEnvironmentId !== environmentId
            )
              return "abandon";
            const uploadedAttachmentId = uploaded.uploadedAttachmentId;
            const identity = composerAttachmentFileIdentity(attachment);
            const matchesFile = (candidate: DraftComposerAttachment) =>
              composerAttachmentFileIdentity(candidate) === identity;
            const queued = flattenQueuedThreadMessages(
              appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
            );
            const knownEnvironmentIds = appAtomRegistry
              .get(workspaceConnections.environmentsAtom)
              .map((environment) => environment.environmentId);
            let retained = false;
            for (const [key, draft] of Object.entries(appAtomRegistry.get(composerDraftsAtom))) {
              if (
                composerDraftEnvironmentId(key, knownEnvironmentIds, queued, draft) ===
                  environmentId &&
                draft.attachments.some(matchesFile)
              ) {
                retained = setComposerDraftAttachmentUpload(key, uploaded) || retained;
              }
            }
            for (const message of queued) {
              if (message.environmentId !== environmentId || !message.attachments.some(matchesFile))
                continue;
              const threadKey = scopedThreadKey(environmentId, message.threadId);
              const canRecord = () => {
                if (
                  !mayUpload() ||
                  appAtomRegistry.get(editingQueuedMessageIdsAtom)[message.messageId] ||
                  appAtomRegistry.get(dispatchingQueuedMessageIdsAtom)[message.messageId] !==
                    undefined
                )
                  return false;
                const queuedByThreadKey = appAtomRegistry.get(
                  threadOutboxManager.queuedMessagesByThreadKeyAtom,
                );
                return queuedByThreadKey[threadKey]?.includes(message) === true;
              };
              if (!canRecord()) continue;
              const revision = threadOutboxManager.revisionOf(message.messageId);
              const attachments = message.attachments.map((candidate) =>
                matchesFile(candidate)
                  ? {
                      ...candidate,
                      uploadedAttachmentId,
                      uploadEnvironmentId: environmentId,
                    }
                  : candidate,
              );
              try {
                const recorded = await threadOutboxManager.update(
                  { ...message, attachments },
                  revision,
                  canRecord,
                );
                retained = recorded || retained;
              } catch (error) {
                if (!retained) throw error;
                console.warn(
                  "[composer-attachments] could not save the queued upload reference",
                  error,
                );
              }
            }
            if (!retained) return "abandon";
            // Draft-save failure only costs re-upload after restart; the outbox saves references independently, so preserve accepted uploads.
            await flushComposerDrafts().catch((error: unknown) => {
              if (!isComposerDraftPersistenceError(error)) throw error;
              console.warn("[composer-attachments] could not save the uploaded reference", error);
            });
            return "persisted";
          },
        }),
      );
      release?.();
      if (AsyncResult.isFailure(prepared)) throw squashAtomCommandFailure(prepared);
      return prepared.value.status === "ready";
    },
  });
  uploadQueue = queue;
  const unsubscribe = appAtomRegistry.subscribe(requestsAtom, (requests) => queue.sync(requests), {
    immediate: true,
  });
  return {
    queue,
    dispose: () => {
      unsubscribe();
      queue.dispose();
      if (uploadQueue === queue) uploadQueue = null;
    },
  };
}

export function installComposerAttachmentUploads(): () => void {
  return createComposerAttachmentUploadWorker().dispose;
}
