import { memo, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  MessageSquareIcon,
  ImageIcon,
  type LucideIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  TextIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type { ThreadId } from "@cocode/contracts/baseSchemas";
import { isPreviewWithoutOriginal } from "@cocode/client-runtime/state/assets";
import { settlePromise, squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { useCloseOnBack } from "../ui/open-popups";
import type { ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import {
  useAssetUrlRefresh,
  useAssetUrlState,
  useShownImageAssetUrlState,
} from "../../assets/assetUrls";
import { useEnvironmentConnected } from "../../state/environments";
import { OpenMediaLink } from "../media/OpenMediaLink";
import { MediaActions, type MediaActionSource, useMediaActions } from "../media/MediaActions";
import type { AttachPreviewFile } from "../media/mediaContent";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import { isContextMenuOpen } from "../../contextMenuFallback";
import {
  SnapShotAccessibilityData,
  SnapShotCopyButton,
  SnapShotContentsButton,
  snapShotAccessibilityDetails,
} from "./SnapShotAttachmentDetails";
import { type ImagePlaceholder, ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";
import {
  type EditedImage,
  type ImageAnnotationTarget,
  ImageAnnotationOverlay,
  type ImageAnnotationStatus,
} from "./ImageAnnotationOverlay";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useStoredAttachmentDelete } from "./StoredAttachmentDelete";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { expandedImageKey, renewExpandedImageSrc } from "./ExpandedImagePreview";
import { registerChatOverlay } from "./threadOverlayRetention";
import { mediaReferenceFileName } from "@cocode/client-runtime/media-reference";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@cocode/shared/mediaPreview";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useOwnerWindow } from "../../lib/ownerWindow";

import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
export interface ImageViewerActions {
  readonly onShowInChat?: (entry: ThreadAttachmentEntry) => void;
  readonly currentThreadId: ThreadId;
  readonly addToChat?: AttachPreviewFile | undefined;
  readonly canDrawOnCopy?: boolean;
  readonly openThread?: ((threadId: ThreadId) => void) | undefined;
}

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
  actions?: ImageViewerActions | undefined;
}

function MediaActionButton(props: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const Icon = props.icon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          aria-label={props.label}
          aria-disabled={props.disabled}
          onClick={() => {
            if (!props.disabled) props.onPress();
          }}
          size="icon"
          variant="media-action"
        />
      }
      label={props.label}
    >
      <Icon aria-hidden="true" />
    </SharedTooltipTrigger>
  );
}

function AddToChatButton(props: {
  readonly itemKey: number;
  readonly disabled: boolean;
  readonly labelled: boolean;
  readonly onAdd: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [addingKeys, setAddingKeys] = useState<ReadonlySet<number>>(() => new Set());
  const adding = addingKeys.has(props.itemKey);
  const disabled = props.disabled || adding;
  const label = gt`Add to chat`;
  const add = () => {
    const { itemKey } = props;
    setAddingKeys((current) => new Set(current).add(itemKey));
    void props.onAdd().finally(() => {
      setAddingKeys((current) => {
        const next = new Set(current);
        next.delete(itemKey);
        return next;
      });
    });
  };
  return props.labelled ? (
    <Button
      type="button"
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) add();
      }}
    >
      <MessageSquarePlusIcon aria-hidden="true" />
      <span className="max-sm:sr-only">{label}</span>
    </Button>
  ) : (
    <MediaActionButton
      icon={MessageSquarePlusIcon}
      label={label}
      disabled={disabled}
      onPress={add}
    />
  );
}

const EXPANDED_MEDIA_STATE_CLASS_NAME =
  "flex aspect-auto h-48 min-h-0 w-[min(var(--media-width),32rem)] flex-col items-center justify-center gap-3 rounded-lg border border-border/70 bg-black p-6 text-center text-sm text-white shadow-2xl";

function ExpandedMediaFailure({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={EXPANDED_MEDIA_STATE_CLASS_NAME}>
      {children}
    </div>
  );
}

function itemMimeType(item: ExpandedImageItem): string | undefined {
  if (item.mimeType) return item.mimeType;
  const reference = item.actionsSource?.reference;
  const fileName = reference && mediaReferenceFileName(reference);
  if (fileName) {
    return mediaMimeTypeFromExtension(fileName.slice(fileName.lastIndexOf("."))) ?? undefined;
  }
  return mediaMimeType(item.src ?? item.name) ?? undefined;
}

const DRAWABLE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function canDrawOn(item: ExpandedImageItem): boolean {
  const mimeType = itemMimeType(item);
  return mimeType === undefined || DRAWABLE_IMAGE_TYPES.has(mimeType);
}

function ExpandedVideo({ item }: { readonly item: ExpandedImageItem }) {
  const asset = item.actionsSource?.asset;
  const assetUrl = useAssetUrlState(asset?.environmentId ?? null, asset?.resource ?? null);
  const refreshAssetUrl = useAssetUrlRefresh(asset?.environmentId ?? null, asset?.resource ?? null);
  const src = asset
    ? assetUrl._tag === "Success"
      ? assetUrl.url + (item.srcFragment ?? "")
      : null
    : item.src;
  return (
    <MediaVideoPlayer
      src={src}
      label={item.name}
      sourceFailed={assetUrl._tag === "Failure"}
      originalUrl={item.originalUrl}
      preload="metadata"
      autoPlay={item.autoPlay ?? true}
      className="block max-h-[var(--media-height)] max-w-[var(--media-width)] text-center"
      videoClassName="aspect-auto max-h-[var(--media-height)] w-auto max-w-[var(--media-width)] rounded-lg border border-border/70 shadow-2xl"
      stateClassName={EXPANDED_MEDIA_STATE_CLASS_NAME}
      onRetry={asset ? refreshAssetUrl : undefined}
    />
  );
}

interface OriginalProblem {
  readonly reason: string;
  readonly file: "exists" | "gone" | "unknown";
}

type ShownPicture =
  | { readonly _tag: "Loading"; readonly problem?: undefined }
  | { readonly _tag: "Unavailable"; readonly problem: OriginalProblem }
  | {
      readonly _tag: "Shown";
      readonly src: string | null;
      readonly placeholder?: ImagePlaceholder;
      readonly problem?: OriginalProblem;
    };

function usePicture(item: ExpandedImageItem | undefined) {
  const gt = useGT();
  const [failedSrcs, setFailedSrcs] = useState<ReadonlySet<string>>(new Set());
  const [retriedAssets, setRetriedAssets] = useState<ReadonlySet<string>>(new Set());
  const asset = item?.src === null && item.type !== "video" ? item.actionsSource?.asset : undefined;
  const environmentId = asset?.environmentId ?? null;
  const resource = asset?.resource ?? null;
  const entry = asset === undefined ? undefined : item?.stored?.entry;
  const previewResource =
    entry === undefined
      ? null
      : {
          _tag: "thread-attachment-preview" as const,
          threadId: entry.threadId,
          key: entry.key,
        };
  const original = useShownImageAssetUrlState(
    environmentId,
    resource,
    useAssetUrlState(environmentId, resource),
  );
  const preview = useShownImageAssetUrlState(
    environmentId,
    previewResource,
    useAssetUrlState(environmentId, previewResource),
  );
  const refreshOriginal = useAssetUrlRefresh(environmentId, resource);
  const connected = useEnvironmentConnected(environmentId);

  const show = (): ShownPicture => {
    if (asset === undefined) {
      const src = item?.src ?? null;
      return src === null || failedSrcs.has(src)
        ? {
            _tag: "Unavailable",
            problem: {
              reason: gt`Image unavailable. The file may have been moved or deleted.`,
              file: "unknown",
            },
          }
        : { _tag: "Shown", src };
    }
    const originalFailed =
      original._tag === "Failure" || (original._tag === "Success" && failedSrcs.has(original.url));
    const small = preview._tag === "Success" && !failedSrcs.has(preview.url) ? preview : undefined;
    if (!originalFailed) {
      const placeholder = small?.imageDimensions && {
        src: small.url,
        ...small.imageDimensions,
      };
      const src = original._tag === "Success" ? original.url : null;
      return src === null && placeholder === undefined
        ? { _tag: "Loading" }
        : { _tag: "Shown", src, ...(placeholder ? { placeholder } : {}) };
    }
    if (previewResource !== null && preview._tag === "Loading") return { _tag: "Loading" };
    const problem = explainFailure();
    return small === undefined
      ? { _tag: "Unavailable", problem }
      : { _tag: "Shown", src: small.url, problem };
  };

  const explainFailure = (): OriginalProblem => {
    if (original._tag === "Failure" && original.reason === "missing-file-access") {
      return {
        reason: gt`This connection cannot read host files. Pair again with a new link to view it.`,
        file: "unknown",
      };
    }
    if (!connected) {
      return {
        reason: gt`Reconnect to this environment and open the media again.`,
        file: "unknown",
      };
    }
    const isGone =
      (original._tag === "Failure" && original.reason === "not-found") ||
      isPreviewWithoutOriginal(preview);
    return isGone
      ? { reason: gt`The file is no longer on the disk`, file: "gone" }
      : { reason: gt`This image could not be loaded.`, file: "exists" };
  };

  const reportFailure = (src: string | null) => {
    const fail = () => {
      if (src !== null) setFailedSrcs((current) => new Set(current).add(src));
    };
    const assetKey = JSON.stringify([environmentId, resource]);
    if (asset === undefined || retriedAssets.has(assetKey)) {
      fail();
      return;
    }
    setRetriedAssets((current) => new Set(current).add(assetKey));
    void refreshOriginal().then((next) => {
      if (next === null || next === src) fail();
    }, fail);
  };
  return { picture: show(), reportFailure };
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview,
  onClose,
  actions,
}: ExpandedImageDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const [current, setCurrent] = useState(preview.index);
  const [deleted, setDeleted] = useState<ReadonlySet<number>>(new Set());
  const [accessibilityDetailsSrc, setAccessibilityDetailsSrc] = useState<string | null>(null);
  const zoomableImageRef = useRef<ZoomableImageHandle>(null);
  // Drawing happens in place over the current image, so the preview around it never moves.
  const [drawing, setDrawing] = useState<{
    readonly itemKey: string;
    readonly picture: ShownPicture;
    readonly target: ImageAnnotationTarget;
  } | null>(null);
  const [editStatus, setEditStatus] = useState<ImageAnnotationStatus>({
    dirty: false,
    saving: false,
  });
  // A saved edit replaces the draft's bytes; show them here without reopening the preview.
  const [editedImages, setEditedImages] = useState<Readonly<Record<number, EditedImage>>>({});
  const [renewedSrcs, setRenewedSrcs] = useState<Readonly<Record<number, string>>>({});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const ownerWindow = useOwnerWindow();
  const [returnFocus] = useState(() => {
    const target = ownerWindow.document.activeElement as HTMLElement | null;
    return { target, focusVisible: target?.matches(":focus-visible") ?? false };
  });
  // The host unmounts the dialog outright, so Base UI never runs finalFocus. Without
  // this, focus stays on the removed dialog, and the composer that owned the opener
  // reads that as a blur and rests. Preserve mouse focus when Escape closes it.
  const focusTarget = () => preview.returnFocus?.() ?? returnFocus.target;
  const close = () => {
    flushSync(onClose);
    const target = focusTarget();
    const { focusVisible } = returnFocus;
    if (target?.isConnected) target.focus({ preventScroll: true, focusVisible });
  };
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Only a press that starts and ends on the empty area closes; a drag across it does not.
  const emptyAreaPressRef = useRef(false);
  const remaining = preview.images.flatMap((_, position) =>
    deleted.has(position) ? [] : [position],
  );
  const imageCount = remaining.length;
  const index = remaining.find((position) => position >= current) ?? remaining.at(-1) ?? current;
  const place = remaining.indexOf(index);
  const originalItem = preview.images[index];
  const renewedSrc = renewedSrcs[index];
  const previewItem =
    originalItem && renewedSrc ? { ...originalItem, src: renewedSrc } : originalItem;
  const asset = previewItem?.actionsSource?.asset;
  const refreshAssetUrl = useAssetUrlRefresh(asset?.environmentId ?? null, asset?.resource ?? null);
  const editedImage = editedImages[index];
  const item =
    previewItem && editedImage
      ? {
          ...previewItem,
          src: editedImage.src,
          name: editedImage.file.name,
          mimeType: editedImage.file.type,
          ...(previewItem.edit
            ? {
                edit: {
                  ...previewItem.edit,
                  file: editedImage.file,
                  name: editedImage.file.name,
                  mimeType: editedImage.file.type,
                },
              }
            : {}),
        }
      : previewItem;
  const source: MediaActionSource = item?.actionsSource ?? {
    kind: item?.type === "video" ? "video" : "image",
    name: item?.name ?? gt`Media`,
    src: item?.src ?? null,
  };
  const openFile = source.onOpenFile;
  const actionsSource: MediaActionSource = openFile
    ? {
        ...source,
        onOpenFile: () => {
          openFile();
          close();
        },
      }
    : source;
  const { picture: livePicture, reportFailure } = usePicture(item);
  const itemKey = JSON.stringify([index, item?.src, item?.actionsSource?.asset]);
  const editing =
    drawing !== null && drawing.itemKey === itemKey && livePicture.problem?.file !== "gone";
  if (drawing !== null && !editing) setDrawing(null);
  const showsOriginal = livePicture._tag === "Shown" && livePicture.problem === undefined;
  const picture = editing && !showsOriginal ? drawing.picture : livePicture;
  const pictureKey =
    picture._tag === "Shown"
      ? `${index}:${item?.src ?? picture.problem?.reason ?? "asset"}`
      : undefined;
  const media = useMediaActions(actionsSource);
  const stored = item?.stored;
  const deletion = useStoredAttachmentDelete(stored, actions?.currentThreadId, (gone) => {
    if (closeButtonRef.current === null) return;
    const position = preview.images.findIndex((image) => image.stored === gone);
    if (remaining.length === 1) close();
    else setDeleted((positions) => new Set(positions).add(position));
  });
  const attach = actions?.addToChat;
  const addToChat = attach
    ? async (readFile: () => Promise<File>) => {
        const added = await attach(readFile);
        if (added) toastManager.add({ type: "success", title: gt`Added to chat` });
        return added;
      }
    : undefined;
  const save = async () => {
    const result = await settlePromise(media.save);
    if (result._tag === "Success") return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: source.kind === "video" ? gt`Could not save video` : gt`Could not save image`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m),
      }),
    );
  };

  const startEdit = (target: ImageAnnotationTarget) => {
    zoomableImageRef.current?.rememberPan();
    setEditStatus({ dirty: false, saving: false });
    setDrawing({ itemKey, picture, target });
  };

  const onImageError = async (failedSrc: string | null) => {
    setDrawing(null);
    setEditStatus({ dirty: false, saving: false });
    // A gallery signs every image when it opens, so one reached later may have expired.
    if (originalItem && originalItem.src !== null && !editedImage && !renewedSrc) {
      const src = await renewExpandedImageSrc(originalItem, refreshAssetUrl);
      if (src) {
        setRenewedSrcs((current) => ({ ...current, [index]: src }));
        return;
      }
    }
    reportFailure(failedSrc);
  };
  const exitEdit = () => {
    // Commit the exit before focusing so the hidden header and its draw button show again.
    flushSync(() => setDrawing(null));
    editButtonRef.current?.focus({ preventScroll: true });
  };
  const cancelEdit = () => {
    if (!editStatus.saving) exitEdit();
  };
  // Drawing is a layer of its own: Back leaves it first, then closes the preview.
  useCloseOnBack(editing && !editStatus.saving, exitEdit);
  // A save cannot be cancelled. Its own watcher takes that Back, so drawing watches again if it fails.
  useCloseOnBack(editStatus.saving, () => {});

  const navigateImage = (direction: -1 | 1) => {
    if (editing) {
      if (editStatus.dirty) return;
      exitEdit();
    }
    const next = remaining[(place + direction + imageCount) % imageCount];
    if (next !== undefined) setCurrent(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isContextMenuOpen() || event.target instanceof HTMLVideoElement)
      return;
    if (!editing && zoomableImageRef.current?.pan(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (imageCount <= 1) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      navigateImage(-1);
      return;
    }
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    navigateImage(1);
  };

  if (!item) return null;
  const isVideo = item.type === "video";
  const originalShows = picture._tag === "Shown" && picture.problem === undefined;
  const mediaUnavailable =
    !media.canReadMedia ||
    (isVideo
      ? item.src === null && actionsSource.asset === undefined
      : !originalShows && picture.problem?.file !== "exists");
  const canDrawCopy = actions?.canDrawOnCopy === true && canDrawOn(item);
  const drawTarget: ImageAnnotationTarget | undefined =
    item.edit ??
    (addToChat && canDrawCopy
      ? { name: source.name, load: media.readAttachmentFile, addToChat }
      : undefined);
  const openThread = actions?.openThread;
  const openOriginalLink =
    item.originalUrl && resolveExternalWebLinkHost(item.originalUrl) !== null ? (
      <OpenMediaLink originalUrl={item.originalUrl} />
    ) : null;
  const accessibilityDetails = item.source ? snapShotAccessibilityDetails(item.source) : undefined;
  const showingAccessibilityDetails =
    Boolean(accessibilityDetails) && accessibilityDetailsSrc === item.src;
  const contentsLabel = showingAccessibilityDetails
    ? gt`Show screenshot`
    : accessibilityDetails?.format === "json"
      ? gt`Show accessibility JSON`
      : gt`Show extracted text`;

  return (
    <Dialog
      open
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Escape belongs to an open context menu first.
        if (eventDetails.reason === "escape-key" && isContextMenuOpen()) {
          eventDetails.cancel();
          return;
        }
        // While drawing, Escape cancels the drawing and nothing else closes the preview.
        if (editing) {
          eventDetails.cancel();
          if (eventDetails.reason === "escape-key") {
            // Base UI skips preventDefault on a cancelled close. Chromium would also fire the preview's CloseWatcher.
            eventDetails.event.preventDefault();
            cancelEdit();
          }
          return;
        }
        close();
      }}
    >
      {deletion.dialog}
      <DialogPopup
        {...composerFloatingLayerProps}
        variant="media"
        mediaControlsPlacement="inside"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1 h-full max-h-[92vh] w-[92vw] max-w-[92vw] items-center justify-center overflow-visible [--media-width:92vw] [--media-height:min(calc((100vh-var(--native-titlebar-height,0px))*0.86),calc(100vh-var(--native-titlebar-height,0px)-160px))] sm:[--media-width:calc(92vw-96px)]"
        onKeyDown={onKeyDown}
        initialFocus={closeButtonRef}
        finalFocus={focusTarget}
        onPointerDown={(event) => {
          emptyAreaPressRef.current = event.target === event.currentTarget;
        }}
        // A press released on the image still clicks the popup, their common ancestor.
        onPointerUp={(event) => {
          if (event.target !== event.currentTarget) emptyAreaPressRef.current = false;
        }}
        onClick={(event) => {
          if (emptyAreaPressRef.current && event.target === event.currentTarget && !editing)
            close();
          emptyAreaPressRef.current = false;
        }}
      >
        <DialogTitle className="sr-only">
          {isVideo ? gt`Expanded video preview` : gt`Expanded image preview`}
        </DialogTitle>
        {editing && (
          <div className="absolute end-0 top-0 z-20">
            <Button
              type="button"
              size="icon"
              variant="media-action"
              onClick={cancelEdit}
              aria-label={gt`Cancel drawing`}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        )}
        {imageCount > 1 && (
          <Button
            type="button"
            size="icon"
            variant="media-navigation"
            className="left-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            aria-label={gt`Previous media`}
            disabled={editing && editStatus.dirty}
            onClick={() => navigateImage(-1)}
          >
            <ChevronLeftIcon className="size-5" />
          </Button>
        )}
        <MediaActions source={actionsSource} showTooltip={false}>
          <div className="relative isolate z-10 flex max-h-full max-w-[var(--media-width)] flex-col items-center">
            <div
              className={cn(
                "mb-2 flex w-full items-center gap-2 contain-inline-size",
                stored
                  ? "min-w-[min(36rem,var(--media-width))] rounded-lg bg-black/85 px-2.5 py-1.5"
                  : "min-w-[min(14rem,var(--media-width))]",
                editing && "invisible",
              )}
            >
              <span className="mr-auto flex min-w-0 flex-col" aria-live="polite" aria-atomic="true">
                <span dir="auto" className="truncate text-sm font-medium text-white/90">
                  {item.name}
                  {imageCount > 1 ? ` (${place + 1}/${imageCount})` : ""}
                </span>
                {stored ? (
                  <span dir="auto" className="truncate text-xs text-white/70">
                    {stored.detail}
                  </span>
                ) : null}
              </span>
              {accessibilityDetails && item.source ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      aria-label={contentsLabel}
                      aria-pressed={showingAccessibilityDetails}
                      onClick={() =>
                        setAccessibilityDetailsSrc(showingAccessibilityDetails ? null : item.src)
                      }
                      size="icon"
                      variant="media-action"
                    />
                  }
                  label={contentsLabel}
                >
                  {showingAccessibilityDetails ? (
                    <ImageIcon aria-hidden="true" />
                  ) : (
                    <TextIcon aria-hidden="true" />
                  )}
                </SharedTooltipTrigger>
              ) : item.source ? (
                <SnapShotContentsButton source={item.source} expanded />
              ) : null}
              {item.onCopySnapshot && <SnapShotCopyButton onCopy={item.onCopySnapshot} expanded />}
              {stored && !stored.isThreadDeleted && actions?.onShowInChat ? (
                <Button
                  type="button"
                  variant="media-action"
                  aria-label={gt`Show in chat`}
                  onClick={() => {
                    close();
                    actions.onShowInChat?.(stored.entry);
                  }}
                >
                  <MessageSquareIcon aria-hidden />
                </Button>
              ) : null}
              {stored &&
              openThread &&
              stored.isThreadDeleted !== true &&
              stored.entry.threadId !== actions?.currentThreadId ? (
                <Button
                  type="button"
                  variant="media-action"
                  aria-label={gt`Open thread`}
                  onClick={() => {
                    close();
                    openThread(stored.entry.threadId);
                  }}
                >
                  <ArrowUpRightIcon aria-hidden="true" />
                  <span className="max-sm:sr-only">{gt`Open thread`}</span>
                </Button>
              ) : null}
              {drawTarget && !isVideo ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      ref={editButtonRef}
                      aria-label={gt`Draw on image`}
                      disabled={
                        showingAccessibilityDetails || !originalShows || deletion.isDeleting
                      }
                      onClick={() => startEdit(drawTarget)}
                      size="icon"
                      variant="media-action"
                    />
                  }
                  label={gt`Draw on image`}
                >
                  <PencilIcon aria-hidden="true" />
                </SharedTooltipTrigger>
              ) : null}
              {stored ? (
                <MediaActionButton
                  icon={DownloadIcon}
                  label={isVideo ? gt`Save video` : gt`Save image`}
                  disabled={mediaUnavailable}
                  onPress={() => void save()}
                />
              ) : null}
              {deletion.canDelete ? (
                <MediaActionButton
                  icon={Trash2Icon}
                  label={gt`Delete`}
                  disabled={deletion.disabled}
                  onPress={deletion.ask}
                />
              ) : null}
              {addToChat ? (
                <AddToChatButton
                  itemKey={index}
                  labelled={stored !== undefined}
                  disabled={mediaUnavailable}
                  onAdd={() => addToChat(media.readAttachmentFile)}
                />
              ) : null}
              <Button
                type="button"
                ref={closeButtonRef}
                size="icon"
                variant="media-action"
                onClick={close}
                aria-label={isVideo ? gt`Close video preview` : gt`Close image preview`}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            {item.type === "video" ? (
              <ExpandedVideo key={index} item={item} />
            ) : showingAccessibilityDetails ? (
              accessibilityDetails ? (
                <SnapShotAccessibilityData
                  details={accessibilityDetails}
                  className="h-[min(var(--media-height),40rem)] w-[min(var(--media-width),42rem)] transition-opacity duration-140 ease-out starting:opacity-0 rounded-lg border border-border/70 bg-background p-4 text-xs leading-5 shadow-2xl motion-reduce:transition-none"
                />
              ) : null
            ) : picture._tag === "Loading" ? (
              <div
                role="status"
                aria-label={gt`Loading image`}
                className={EXPANDED_MEDIA_STATE_CLASS_NAME}
              />
            ) : picture._tag === "Unavailable" ? (
              <ExpandedMediaFailure>
                <p>
                  {openOriginalLink ? gt`This image could not be loaded.` : picture.problem.reason}
                </p>
                {openOriginalLink}
              </ExpandedMediaFailure>
            ) : (
              <>
                <ZoomableImage
                  ref={zoomableImageRef}
                  key={pictureKey}
                  src={picture.src}
                  placeholder={picture.placeholder}
                  name={item.name}
                  mimeType={itemMimeType(item)}
                  onError={() => {
                    void onImageError(picture.src);
                  }}
                  overlay={
                    editing ? (
                      <ImageAnnotationOverlay
                        target={drawing.target}
                        onStatusChange={setEditStatus}
                        onSaved={(edited) => {
                          setEditedImages((current) => ({ ...current, [index]: edited }));
                          exitEdit();
                        }}
                        onExit={exitEdit}
                      />
                    ) : undefined
                  }
                />
                {picture.problem ? (
                  <p role="status" className="mt-2 text-xs text-white/70">
                    {picture.problem.reason}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </MediaActions>
        {imageCount > 1 && (
          <Button
            type="button"
            size="icon"
            variant="media-navigation"
            className="right-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            aria-label={gt`Next media`}
            disabled={editing && editStatus.dirty}
            onClick={() => navigateImage(1)}
          >
            <ChevronRightIcon className="size-5" />
          </Button>
        )}
      </DialogPopup>
    </Dialog>
  );
});

// Keep preview state outside ChatView to isolate dialog renders.
type ExpandedImagePreviewState = {
  readonly threadKey: string;
  readonly preview: ExpandedImagePreview;
  readonly offersActions: boolean;
} | null;

const expandedImagePreviewAtom = Atom.make<ExpandedImagePreviewState>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("chat:expanded-image-preview"),
);

function ownedSrc(state: ExpandedImagePreviewState): string | null {
  const item = state?.preview.images[state.preview.index];
  return item?.ownsSrc === true ? item.src : null;
}

// The preview owns a blob URL made for it, so whatever replaces it releases that URL.
function setExpandedImagePreview(next: ExpandedImagePreviewState): void {
  const previous = ownedSrc(appAtomRegistry.get(expandedImagePreviewAtom));
  appAtomRegistry.set(expandedImagePreviewAtom, next);
  if (previous !== null && previous !== ownedSrc(next)) URL.revokeObjectURL(previous);
}

export function openExpandedImagePreview(
  threadKey: string,
  preview: ExpandedImagePreview,
  offersActions = false,
): void {
  setExpandedImagePreview({ threadKey, preview, offersActions });
}

function closeExpandedImagePreview(): void {
  setExpandedImagePreview(null);
}

// Leaving the thread's route (or the chat view) drops its preview.
registerChatOverlay((shown) => {
  const current = appAtomRegistry.get(expandedImagePreviewAtom);
  if (current !== null && !shown(current.threadKey)) closeExpandedImagePreview();
});

export function ExpandedImageDialogHost({
  threadKey,
  actions,
}: {
  readonly threadKey: string;
  readonly actions: ImageViewerActions;
}) {
  const state = useAtomValue(expandedImagePreviewAtom);
  if (state?.threadKey !== threadKey) return null;
  const { preview, offersActions } = state;
  return (
    <ExpandedImageDialog
      key={expandedImageKey(preview)}
      preview={preview}
      onClose={closeExpandedImagePreview}
      actions={offersActions ? actions : undefined}
    />
  );
}
