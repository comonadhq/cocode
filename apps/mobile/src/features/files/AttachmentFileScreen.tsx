import { VideoPreviewModal } from "../../components/ui/VideoPreviewModal";
import { attachmentVideoPreviewSource } from "../../lib/videoPreviewSource";
import { requestThreadMessageJump } from "@cocode/client-runtime/thread-message-jump";
import { canDeleteThreadAttachment } from "@cocode/client-runtime/state/threadAttachments";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import {
  useAddFilesToThreadChat,
  useDeleteThreadAttachments,
  useThreadAttachmentAccess,
} from "../../state/use-thread-attachment-actions";
import { openAttachmentFile } from "../../lib/attachmentFile";
import { htmlRenderCitation } from "@cocode/client-runtime/html-render-citation";
import * as Dialog from "../../components/ui/Dialog";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId, ThreadId, MessageId } from "@cocode/contracts/baseSchemas";
import {
  clampFileAttachmentUploadBytes,
  formatAttachmentSize,
} from "@cocode/client-runtime/state/attachments";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { msg, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppBar, type AppBarMenu } from "../../components/ui/AppBar";

import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { voiceMessageDuration } from "@cocode/shared/speech";
import { useAttachmentDocument } from "../../lib/attachmentDocument";
import { nativeViewerErrorMessage } from "../../lib/attachmentDownload";
import { isFileBackedComposerAttachment } from "../../lib/composerImages";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  insertComposerCitation,
  removeComposerDraftAttachment,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useRefreshAssetUrl } from "../../state/assets";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  queuedEditDraftKey,
  useQueuedRunEdit,
  useQueuedRunEditSaving,
} from "../../state/queued-run-edit";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { isZipFile, ZipArchiveView } from "./ZipArchiveView";
import { AttachmentDocumentBody, nativeViewerKind } from "./AttachmentDocumentBody";

export type AttachmentFileRouteParams = {
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly attachmentId: string;
  readonly sourceThreadId?: string;
  readonly attachmentKey?: ThreadAttachmentEntry["key"];
  readonly recordKind?: ThreadAttachmentEntry["record"]["_tag"];
  readonly recordId?: string;
  readonly attachmentKind?: ThreadAttachmentEntry["kind"];
  readonly createdAt?: string;
  readonly userFilePath?: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: string;
  readonly draftKey?: string;
  readonly htmlRender?: "1";
  readonly citeItemId?: string;
};

type AttachmentFileScreenProps = StaticScreenProps<AttachmentFileRouteParams>;

export function AttachmentFileScreen(props: AttachmentFileScreenProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { appearance, setCodeWordBreak } = useAppearancePreferences();
  const params = props.route.params;
  const { citeItemId } = params;
  const environmentId = params.environmentId?.trim()
    ? EnvironmentId.make(params.environmentId)
    : null;
  const { pendingSendOwnerKey } = useGlobalVoiceInput();
  const threadId = params.threadId ? ThreadId.make(params.threadId) : null;
  const threadKey = environmentId && threadId ? scopedThreadKey(environmentId, threadId) : null;
  const saving = useQueuedRunEditSaving(threadKey);
  const edit = useQueuedRunEdit(threadKey);
  const citeDraft = threadKey && edit ? queuedEditDraftKey(threadKey, edit.runId) : threadKey;
  const sizeBytes = Number.parseInt(params.sizeBytes, 10) || 0;
  const draftKey = params.draftKey ?? null;
  const draft = useComposerDraft(draftKey);
  const draftAttachment = draftKey
    ? draft.attachments.find((entry) => entry.id === params.attachmentId)
    : undefined;
  const localAttachment =
    draftAttachment && isFileBackedComposerAttachment(draftAttachment) ? draftAttachment : null;
  const document = useAttachmentDocument({
    name: params.name,
    mimeType: params.mimeType,
    sizeBytes,
    attachmentId: params.attachmentId,
    environmentId,
    attachment: localAttachment,
  });
  const [nativeOpen, setNativeOpen] = useState(false);
  const video =
    params.attachmentKind === "video" && environmentId
      ? attachmentVideoPreviewSource(environmentId, {
          type: "file",
          id: params.attachmentId,
          name: params.name,
          mimeType: params.mimeType,
          sizeBytes,
        })
      : null;
  const nativeKind = nativeViewerKind(video ? "video" : document.kind);
  const [nativeViewer, setNativeViewer] = useState<
    "pending" | "open" | "closed" | "unavailable" | null
  >(nativeKind ? "pending" : null);
  const [nativeError, setNativeError] = useState<string | null>(null);
  const pendingNativeError = useRef<string | null>(null);
  const handleBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  const { uri, resource } = document;
  // A file only the native viewer can show opens it as soon as the file resolves.
  if (nativeKind && (nativeViewer === "pending" || nativeViewer === null) && uri) {
    setNativeViewer("open");
    setNativeOpen(true);
  }
  // Mint a fresh URL: cached URLs may expire in the background before Quick Look or ACTION_VIEW opens.
  const nativeSource = ((): FilePreviewSource | null => {
    const kind = nativeKind ?? "document";
    const base = { kind, name: params.name, mimeType: params.mimeType };
    if (localAttachment) return { ...base, attachment: localAttachment };
    if (environmentId) return { ...base, environmentId, resource };
    return uri ? { ...base, uri } : null;
  })();
  const handleNativeOpenError = (error: unknown) => {
    pendingNativeError.current = nativeViewerErrorMessage(error, messages);
  };
  const handleNativeClose = () => {
    setNativeOpen(false);
    const message = pendingNativeError.current;
    pendingNativeError.current = null;
    if (nativeViewer === null) {
      if (message) Dialog.alert(messages(msg("Could not open document")), message);
      return;
    }
    if (message) {
      setNativeError(message);
      setNativeViewer("unavailable");
      return;
    }
    if (params.attachmentKey && attachmentActions.length > 0) setNativeViewer("closed");
    else handleBack();
  };
  const removeFromDraft = () => {
    if (!draftKey) return;
    removeComposerDraftAttachment(draftKey, params.attachmentId);
    handleBack();
  };

  const { content, renderedMode, activeMode, setRendered, share, sharing } = document;
  const target = !draftKey && environmentId && threadId ? { environmentId, threadId } : null;
  const access = useThreadAttachmentAccess(target);
  const add = useAddFilesToThreadChat(target);
  const remove = useDeleteThreadAttachments(target);
  const sourceThreadId = params.sourceThreadId ? ThreadId.make(params.sourceThreadId) : threadId;
  const createdAt = params.createdAt ? Option.getOrNull(DateTime.make(params.createdAt)) : null;
  const deletable =
    params.attachmentKey &&
    sourceThreadId &&
    canDeleteThreadAttachment({ key: params.attachmentKey })
      ? {
          key: params.attachmentKey,
          threadId: sourceThreadId,
          name: params.name,
          ...(createdAt ? { createdAt } : {}),
          ...(params.userFilePath ? { userFilePath: params.userFilePath } : {}),
        }
      : null;
  const attachmentActions = [
    target && access.canAddToChat
      ? ({
          id: "add",
          title: gt`Add to chat`,
          icon: "plus.bubble",
          inline: false,
          onPress: async () => {
            const result = await add([params], (file, signal) =>
              openAttachmentFile(
                {
                  kind: "document",
                  name: file.name,
                  mimeType: file.mimeType,
                  environmentId: target.environmentId,
                  resource,
                },
                signal,
              ),
            );
            if (result.added.length) handleBack();
          },
        } as const)
      : null,
    target && sourceThreadId && params.recordId
      ? ({
          id: "show",
          title: gt`Show in chat`,
          icon: "arrow.turn.down.left",
          inline: false,
          onPress: () => {
            if (!params.recordId) return;
            requestThreadMessageJump(
              scopedThreadKey(target.environmentId, sourceThreadId),
              MessageId.make(params.recordId),
            );
            if (sourceThreadId === target.threadId) handleBack();
            else
              navigation.dispatch(
                StackActions.replace("Thread", {
                  environmentId: target.environmentId,
                  threadId: sourceThreadId,
                }),
              );
          },
        } as const)
      : null,
    target && access.canDelete && deletable
      ? ({
          id: "delete",
          title: gt`Delete`,
          icon: "trash",
          inline: false,
          destructive: true,
          onPress: async () => {
            if ((await remove([deletable])).length) handleBack();
          },
        } as const)
      : null,
  ].filter((action) => action !== null);
  const menuActions = [
    ...attachmentActions,
    renderedMode
      ? ({
          id: "preview",
          title:
            renderedMode === "table"
              ? gt({ context: "file view mode" })`Table`
              : gt({ context: "file view mode" })`Preview`,
          icon: renderedMode === "table" ? "tablecells" : "eye",
          inline: true,
          onPress: () => setRendered(true),
        } as const)
      : null,
    renderedMode
      ? ({
          id: "source",
          title: gt({ context: "file view mode, raw source text" })`Source`,
          icon: "doc.text",
          inline: true,
          onPress: () => setRendered(false),
        } as const)
      : null,
    content && activeMode === "source"
      ? ({
          id: "word-wrap",
          title: appearance.codeWordBreak ? gt`Disable word wrap` : gt`Enable word wrap`,
          icon: "text.alignleft",
          inline: false,
          onPress: () => setCodeWordBreak(!appearance.codeWordBreak),
        } as const)
      : null,
    content
      ? ({
          id: "copy",
          title: content.truncated ? gt`Copy preview` : gt`Copy contents`,
          icon: "doc.on.doc",
          inline: false,
          onPress: () => copyTextWithHaptic(content.text),
        } as const)
      : null,
    uri
      ? ({
          id: "share",
          title: sharing ? gt`Opening share sheet…` : gt`Save or share`,
          icon: "square.and.arrow.up",
          inline: false,
          onPress: () => void share(),
        } as const)
      : null,
    uri
      ? ({
          id: "open-viewer",
          title: video ? gt`Play video` : gt`Open in file viewer`,
          icon: "arrow.up.left.and.arrow.down.right",
          inline: false,
          onPress: () => {
            setNativeViewer((current) => (current === null ? null : "open"));
            setNativeOpen(true);
          },
        } as const)
      : null,
    draftKey
      ? ({
          id: "remove",
          title: gt`Remove from draft`,
          icon: "trash",
          inline: false,
          destructive: true,
          onPress: removeFromDraft,
        } as const)
      : null,
  ].filter((action) => action !== null);
  const selectedAction = activeMode === "source" ? "source" : "preview";
  const fileMenu: AppBarMenu = {
    title: gt`File actions`,
    icon: "ellipsis",
    items: [
      ...(renderedMode
        ? [
            {
              id: "modes",
              inline: true,
              items: menuActions
                .filter(({ inline }) => inline)
                .map((action) => ({
                  id: action.id,
                  title: action.title,
                  icon: action.icon,
                  selected: action.id === selectedAction,
                  onPress: action.onPress,
                })),
            },
          ]
        : []),
      ...menuActions
        .filter(({ inline }) => !inline)
        .map((action) => ({
          id: action.id,
          title: action.title,
          icon: action.icon,
          destructive: "destructive" in action,
          onPress: action.onPress,
        })),
    ],
  };
  const subtitle =
    sizeBytes > 0
      ? draftKey
        ? gt`Draft attachment · ${{ size: formatAttachmentSize(sizeBytes, messages, locale) }}`
        : gt`Attachment · ${{ size: formatAttachmentSize(sizeBytes, messages, locale) }}`
      : draftKey
        ? gt`Draft attachment`
        : gt`Attachment`;
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const capabilities = useEnvironmentServerConfig(environmentId)?.environment.capabilities;

  if (document.kind === "archive" && isZipFile(params) && !document.error) {
    return (
      <ZipArchiveView
        attachmentMenu={attachmentActions.length ? { ...fileMenu, items: attachmentActions } : null}
        name={params.name}
        subtitle={subtitle}
        sizeBytes={sizeBytes}
        uri={uri}
        isLocal={localAttachment !== null}
        refresh={refresh}
        environmentId={environmentId}
        // Entries go to the thread's chat composer, also from a question-answer draft.
        draftKey={threadKey ?? draftKey}
        maxAttachmentBytes={
          capabilities?.attachmentUploads && capabilities.fileAttachments
            ? clampFileAttachmentUploadBytes(capabilities.fileAttachments.maxUploadBytes)
            : undefined
        }
        onSave={() => void share()}
        onRemove={draftKey ? removeFromDraft : null}
      />
    );
  }

  return (
    <View className="flex-1 bg-sheet">
      <AppBar
        title={voiceMessageDuration({ ...params, sizeBytes }) === null ? params.name : gt`Audio`}
        subtitle={subtitle}
        onBack={handleBack}
        menus={[fileMenu]}
      />
      <AttachmentDocumentBody
        document={document}
        name={params.name}
        environmentId={environmentId}
        htmlRender={params.htmlRender === "1"}
        onCite={
          environmentId &&
          threadId &&
          citeItemId &&
          citeDraft &&
          !saving &&
          pendingSendOwnerKey !== citeDraft
            ? (text) => {
                const citation = htmlRenderCitation({ environmentId, threadId }, citeItemId, text);
                const inserted = insertComposerCitation(citeDraft, citation);
                if (inserted) handleBack();
                else
                  Dialog.alert(
                    gt`Could not add quote`,
                    gt`This quote would make the message too long to send. Shorten the draft or select less text.`,
                  );
                return inserted;
              }
            : undefined
        }
        isVideo={video !== null}
        nativeViewer={nativeViewer}
        nativeError={nativeError}
        onOpenNative={() => {
          setNativeViewer((current) => (current === null ? null : "open"));
          setNativeOpen(true);
        }}
      />
      {nativeOpen && video ? (
        <VideoPreviewModal source={video} onRequestClose={handleNativeClose} />
      ) : nativeOpen && nativeSource ? (
        <FilePreviewModal
          source={nativeSource}
          onRequestClose={handleNativeClose}
          onOpenError={handleNativeOpenError}
        />
      ) : null}
    </View>
  );
}
