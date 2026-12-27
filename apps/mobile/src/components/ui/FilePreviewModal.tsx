import * as Dialog from "./Dialog";
import { requireNativeModule } from "expo";
import { useMessages, msg, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { removeTemporaryCapture } from "../../lib/composerImages";
import type {
  FilePreviewImage,
  FilePreviewModalProps,
  FilePreviewViewerProps,
  ImagePreviewActions,
  MarkedUpImage,
} from "./FilePreviewModal.types";
import { FilePreviewSession } from "./FilePreviewSession";

export type {
  FilePreviewItem,
  ImagePreviewActions,
  MarkedUpImage,
  FilePreviewSource,
  ResolvedFilePreviewSource,
} from "./FilePreviewModal.types";

interface NativeImageActionLabels {
  readonly addToChat?: string;
  readonly delete?: string;
  readonly markUp?: string;
  readonly openThread?: string;
}

type ViewerOptions = readonly [actions?: NativeImageActionLabels, subtitles?: readonly string[]];

type NativeImageAction = { readonly identifier: string; readonly index: number } & (
  | { readonly type: "add-to-chat" | "delete" | "open-thread" | "reload" }
  | ({ readonly type: "marked-up" } & Omit<MarkedUpImage, "dispose">)
);

const NativeControls = requireNativeModule<{
  presentFile(
    uri: string,
    name: string,
    sourceIdentifier: string,
    identifier: string,
    webLink: boolean,
  ): Promise<void>;
  presentFiles(
    uris: readonly (string | null)[],
    names: readonly string[],
    selectedIndex: number,
    sourceIdentifiers: readonly string[],
    identifier: string,
    ...options: ViewerOptions
  ): Promise<void>;
  removeFile?(identifier: string, index: number): Promise<void>;
  addListener(
    event: "imageViewerAction",
    listener: (action: NativeImageAction) => void,
  ): { remove(): void };
  updateFile(identifier: string, index: number, uri: string | null): Promise<void>;
  dismissFile(identifier: string): Promise<void>;
  isFilePreviewFinished(identifier: string): boolean;
}>("CoCodeNativeControls");

/** False on a native build that is older than the viewer actions. An update over the air can reach one. */
export const supportsImagePreviewActions = typeof NativeControls.removeFile === "function";

// Null tells the viewer an image failed; undefined means its URL has not arrived yet.
const nativeUri = (image: FilePreviewImage) => (image.failed ? null : image.uri);

function NativeFilePreview(props: FilePreviewViewerProps) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const gt = useGT();
  const identifier = useId();
  // Later URLs reach the native presentation through updateFile instead of presenting again.
  const [presented] = useState(props.source);
  const delivered = useRef<(string | null | undefined)[]>([]);
  const onRequestClose = useEffectEvent(props.onRequestClose);
  const pendingDeletes = useRef(new Set<number>());
  const offered = useRef<ImagePreviewActions>({});
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- the native buttons and a drawing outlive the access that offered them, for example when the connection drops
  useEffect(() => {
    offered.current = { ...offered.current, ...props.imageActions };
  }, [props.imageActions]);
  const readViewerOptions = useEffectEvent((images: readonly FilePreviewImage[]): ViewerOptions => {
    const { onAddToChat, onDelete, onMarkedUp, onOpenThread } = props.imageActions ?? {};
    const labels = {
      ...(onAddToChat ? { addToChat: gt`Add to chat` } : {}),
      ...(onDelete ? { delete: gt`Delete` } : {}),
      ...(onMarkedUp ? { markUp: gt`Draw` } : {}),
      ...(onOpenThread
        ? { openThread: props.imageActions?.openThreadLabel ?? gt`Open thread` }
        : {}),
    };
    if (!supportsImagePreviewActions || Object.keys(labels).length === 0) return [];
    const subtitles = images.flatMap((image) => image.viewerSubtitle ?? []);
    return subtitles.length === images.length ? [labels, subtitles] : [labels];
  });
  const loadAgain = async (index: number) => {
    const { source, loadImageUri } = props;
    if (source.kind !== "image" || !loadImageUri) return;
    const isResolving = index === source.selectedIndex && source.images[index]?.uri === undefined;
    if (isResolving) return;
    const uri = await loadImageUri(index);
    await NativeControls.updateFile(identifier, index, uri).catch(() => undefined);
  };
  const onImageAction = useEffectEvent((action: NativeImageAction) => {
    if (action.identifier !== identifier || presented.kind !== "image") return;
    const { index, type } = action;
    const item = presented.images[index]?.item;
    if (!item) return;
    const { onAddToChat, onDelete, onMarkedUp, onOpenThread } = offered.current;
    switch (type) {
      case "add-to-chat":
        return onAddToChat?.(item);
      case "open-thread":
        return onOpenThread?.(item);
      case "reload":
        return void loadAgain(index);
      case "marked-up": {
        const { uri, name, mimeType, sizeBytes } = action;
        const dispose = () => void removeTemporaryCapture(uri);
        return onMarkedUp
          ? onMarkedUp(item, { uri, name, mimeType, sizeBytes, dispose })
          : dispose();
      }
      case "delete":
        if (!onDelete || pendingDeletes.current.has(index)) return;
        pendingDeletes.current.add(index);
        void onDelete(item)
          .catch((error: unknown) => {
            console.warn("[file-preview] could not delete a picture", error);
            return "kept";
          })
          .finally(() => pendingDeletes.current.delete(index))
          .then((result) =>
            result === "deleted"
              ? NativeControls.removeFile?.(identifier, index).catch(() => undefined)
              : undefined,
          );
        return;
      default: {
        const unhandled: never = type;
        return unhandled;
      }
    }
  });
  const onPresent = useEffectEvent((isFinished: () => boolean) => props.onPresent?.(isFinished));
  const onOpenError = useEffectEvent((error: unknown) => {
    if (props.onOpenError) props.onOpenError(error);
    else
      Dialog.alert(gt`Could not open preview`, gt`The file could not be loaded. Please try again.`);
  });

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- presents the native file preview and dismisses it on cleanup
  useEffect(() => {
    let canceled = false;
    let presentation: Promise<void>;
    const actions = supportsImagePreviewActions
      ? NativeControls.addListener("imageViewerAction", onImageAction)
      : undefined;
    // Images hand over before every URL resolves; other files must download first so Quick Look can refuse them.
    if (presented.kind === "image") {
      const { images, selectedIndex } = presented;
      delivered.current = images.map((image) => image.uri);
      presentation = NativeControls.presentFiles(
        images.map((image) => image.uri ?? null),
        images.map(
          (image) =>
            image.viewerTitle ??
            image.name ??
            readMessages()(msg({ context: "noun, preview window title" })`Preview`),
        ),
        selectedIndex,
        images.map((image) => image.sourceIdentifier ?? ""),
        identifier,
        ...readViewerOptions(images),
      );
    } else {
      const { uri, name, sourceIdentifier, webLink } = presented;
      presentation = NativeControls.presentFile(
        uri,
        name ?? readMessages()(msg({ context: "noun, preview window title" })`Preview`),
        sourceIdentifier ?? "",
        identifier,
        webLink ?? false,
      );
    }
    onPresent(() => NativeControls.isFilePreviewFinished(identifier));
    void presentation
      .catch((error: unknown) => {
        if (!canceled) onOpenError(error);
      })
      .finally(() => {
        if (!canceled) onRequestClose();
      });
    return () => {
      canceled = true;
      actions?.remove();
      void NativeControls.dismissFile(identifier).catch(() => undefined);
    };
  }, [presented, identifier]);

  const images = props.source.kind === "image" ? props.source.images : undefined;
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- hands image URLs that resolve after opening to the native viewer
  useEffect(() => {
    images?.forEach((image, index) => {
      const uri = nativeUri(image);
      if (uri === undefined || delivered.current[index] === uri) return;
      delivered.current[index] = uri;
      void NativeControls.updateFile(identifier, index, uri).catch(() => undefined);
    });
  }, [images, identifier]);

  return null;
}

/** Shows images, PDFs and documents full screen in the native viewer (Android: FilePreviewModal.android.tsx). */
export function FilePreviewModal(props: FilePreviewModalProps) {
  return (
    <FilePreviewSession
      {...props}
      progressiveGallery
      viewerRequestsEachImage={supportsImagePreviewActions}
      Viewer={NativeFilePreview}
    />
  );
}
