import { MISSING_FILE_ACCESS_MESSAGE } from "@cocode/client-runtime/state/assets";
import { videoMimeType } from "@cocode/shared/video";
import { createContext, useContext, useState } from "react";
import { MediaVideoPlayer } from "../../components/MediaVideoPlayer";
import { useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import {
  mediaVideoPreviewUri,
  mediaVideoThumbnailKey,
  type MediaVideoPreviewSource,
} from "../../lib/videoPreviewSource";
import type { FileBackedComposerAttachment } from "../../lib/composerImages";
import { useLocalAttachmentPreview } from "../../lib/localAttachmentPreview";

export const ThreadMediaVisibleContext = createContext(false);
/** Asks the feed to keep this row out of list recycling while its media holds playback state. */
export const ThreadMediaRetainContext = createContext<(retained: boolean) => void>(() => {});

type VideoSource =
  | {
      readonly source: MediaVideoPreviewSource;
      readonly name?: never;
      readonly thumbnailKey?: never;
      readonly localAttachment?: never;
    }
  | {
      readonly source: MediaVideoPreviewSource | null;
      readonly name: string;
      readonly thumbnailKey: string;
      readonly localAttachment: FileBackedComposerAttachment | null;
    };

export function ThreadMarkdownVideo(
  props: VideoSource & {
    readonly thumbnailVisible?: boolean;
    readonly onPlaybackStart?: () => void;
    readonly borderRadius?: number;
  },
) {
  const { source } = props;
  const feedVisible = useContext(ThreadMediaVisibleContext);
  const visible = props.thumbnailVisible ?? feedVisible;
  const remote = source !== null && "resource" in source ? source : null;
  const asset = useAssetUrlState(remote?.environmentId ?? null, remote?.resource ?? null);
  const refreshAssetUrl = useRefreshAssetUrl(
    remote?.environmentId ?? null,
    remote?.resource ?? null,
  );
  const assetUri =
    source === null
      ? null
      : mediaVideoPreviewUri(source, asset._tag === "Success" ? asset.url : null);
  const local = props.localAttachment ?? null;
  const [retainedLocal, setRetainedLocal] = useState(local);
  if (local !== null && local !== retainedLocal) setRetainedLocal(local);
  const localId = (local ?? retainedLocal)?.id;
  const thumbnailKey =
    props.thumbnailKey === undefined
      ? mediaVideoThumbnailKey(props.source)
      : localId === undefined
        ? props.thumbnailKey
        : JSON.stringify([props.thumbnailKey, localId]);
  const preview = useLocalAttachmentPreview(local ?? (assetUri === null ? retainedLocal : null));
  const usingLocal = preview.uri !== null;
  const uri = preview.uri ?? assetUri;
  const localMimeType = local !== null ? (videoMimeType(local) ?? local.mimeType) : null;
  const actionsSource =
    source?.actionsSource ??
    (local !== null && localMimeType !== null
      ? { name: local.name, mimeType: localMimeType, attachment: local }
      : undefined);
  return (
    <MediaVideoPlayer
      key={thumbnailKey}
      uri={uri}
      resolvePlaybackUri={
        remote !== null && !usingLocal
          ? async () => mediaVideoPreviewUri(remote, await refreshAssetUrl())
          : undefined
      }
      name={source?.name ?? props.name ?? "Video"}
      thumbnailKey={thumbnailKey}
      thumbnailVisible={visible}
      visible={visible}
      onPlaybackStart={props.onPlaybackStart}
      unavailable={
        uri === null && (remote !== null ? asset._tag === "Failure" : preview.error !== null)
      }
      unavailableDetail={
        asset._tag === "Failure" && asset.reason === "missing-file-access"
          ? MISSING_FILE_ACCESS_MESSAGE
          : preview.error?.message
      }
      actionsSource={actionsSource}
      borderRadius={props.borderRadius}
    />
  );
}
