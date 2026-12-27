import {
  blockedAssetUrlState,
  isPreviewWithoutOriginal,
} from "@cocode/client-runtime/state/assets";
import { formatAttachmentSize } from "@cocode/client-runtime/state/attachments";
import {
  type AttachmentViewMode,
  attachmentTypeBadge,
  formatImageDimensions,
  showsWholePicture,
  type TileText,
} from "@cocode/client-runtime/state/threadAttachmentTiles";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import { T, useGT, useMessages } from "gt-react";
import {
  DownloadIcon,
  MessageSquarePlusIcon,
  MessageSquareIcon,
  Trash2Icon,
  AppWindowIcon,
  CheckIcon,
  FilmIcon,
  ImageOffIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  useAssetUrlRefresh,
  useAssetUrlState,
  useShownImageAssetUrlState,
} from "~/assets/assetUrls";
import { useTheme } from "~/hooks/useTheme";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useFilesystemReadAccess } from "~/state/filesystem";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { useMediaActions } from "../media/MediaActions";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { PierreEntryIcon } from "./PierreEntryIcon";

function TileNotice({
  icon,
  isUnderLabel = false,
  children,
}: {
  icon: ReactNode;
  isUnderLabel?: boolean;
  children?: ReactNode;
}) {
  return (
    <span
      className={cn(
        "flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-2xs text-muted-foreground",
        isUnderLabel && "pt-6",
      )}
    >
      {icon}
      {children}
    </span>
  );
}

function useAttachmentPreview(
  environmentId: EnvironmentId,
  entry: ThreadAttachmentEntry,
  connected: boolean,
) {
  const files = useFilesystemReadAccess(environmentId);
  const blocked = blockedAssetUrlState(
    entry.asset._tag === "media-file" ? entry.asset : null,
    files,
  );
  const resource = {
    _tag: "thread-attachment-preview" as const,
    threadId: entry.threadId,
    key: entry.key,
  };
  const live = useAssetUrlState(environmentId, blocked === null ? resource : null);
  const minted = useShownImageAssetUrlState(environmentId, resource, live);
  const refresh = useAssetUrlRefresh(environmentId, resource);
  const [broken, setBroken] = useState<{ url: string; mintedAgain: boolean } | null>(null);
  const [wasConnected, setWasConnected] = useState(connected);
  if (connected !== wasConnected) {
    setWasConnected(connected);
    if (connected) setBroken(null);
  }
  const url = minted._tag === "Success" ? minted.url : null;
  const failed = broken !== null && broken.url === url;
  const onError = () => {
    if (url === null) return;
    const giveUp = () => setBroken({ url, mintedAgain: true });
    if (broken !== null) return giveUp();
    setBroken({ url, mintedAgain: false });
    if (connected) void refresh().then(giveUp, giveUp);
  };
  const refused = minted._tag === "Failure" && live.waiting !== true;
  return {
    noAccess: blocked?._tag === "Failure" && blocked.reason === "missing-file-access",
    unavailable: connected && blocked === null && (failed ? broken.mintedAgain : refused),
    url: failed ? null : url,
    size: minted._tag === "Success" ? minted.imageDimensions : undefined,
    originalGone: isPreviewWithoutOriginal(minted),
    onError,
  };
}

function PicturePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: ThreadAttachmentEntry;
  readonly connected: boolean;
  readonly onDimensions: (value: string | null) => void;
}) {
  const gt = useGT();
  const preview = useAttachmentPreview(props.environmentId, props.entry, props.connected);
  const [loadedSize, setLoadedSize] = useState<{ width: number; height: number }>();
  if (preview.noAccess) {
    return (
      <TileNotice icon={<ImageOffIcon aria-hidden className="size-5" />}>
        <T>This connection cannot read host files.</T>
      </TileNotice>
    );
  }
  if (preview.unavailable) {
    return (
      <TileNotice
        icon={props.entry.reverted ? null : <ImageOffIcon aria-hidden className="size-5" />}
        isUnderLabel={props.entry.reverted}
      >
        {preview.originalGone ? gt`The file is no longer on the disk` : gt`Image unavailable`}
      </TileNotice>
    );
  }
  if (preview.url === null) return null;
  const showsWhole = showsWholePicture(preview.size ?? loadedSize);
  return (
    <>
      <img
        src={preview.url}
        alt=""
        draggable={false}
        decoding="sync"
        className={cn(
          "size-full",
          showsWhole ? "object-contain py-1" : "object-cover object-top-left",
        )}
        onError={preview.onError}
        onLoad={({ currentTarget }) => {
          const size = { width: currentTarget.naturalWidth, height: currentTarget.naturalHeight };
          setLoadedSize(size);
          props.onDimensions(formatImageDimensions(preview.size ?? size));
        }}
      />
      {preview.originalGone ? (
        <span className="absolute inset-x-0 bottom-0 bg-background/90 px-1.5 py-1 text-2xs text-muted-foreground">
          <T>The file is no longer on the disk</T>
        </span>
      ) : null}
    </>
  );
}

function FileTile({ entry, compact }: { readonly entry: ThreadAttachmentEntry; compact: boolean }) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const icon =
    entry.kind === "page" ? (
      <AppWindowIcon aria-hidden className="size-6" />
    ) : entry.kind === "video" ? (
      <FilmIcon aria-hidden className="size-6" />
    ) : (
      <PierreEntryIcon
        pathValue={entry.name}
        kind="file"
        theme={resolvedTheme}
        className="size-6"
      />
    );
  if (compact) return <span className="grid size-full place-items-center">{icon}</span>;
  return (
    <TileNotice icon={icon}>
      <Badge size="sm" variant="secondary">
        {attachmentTypeBadge(entry)}
      </Badge>
      {entry.sizeBytes === null ? null : formatAttachmentSize(entry.sizeBytes, m, locale)}
    </TileNotice>
  );
}

export function ThreadAttachmentTile(props: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly entry: ThreadAttachmentEntry;
  readonly text: TileText;
  readonly position: number;
  readonly total: number;
  readonly active: boolean;
  readonly selected: boolean;
  readonly selecting: boolean;
  readonly connected: boolean;
  readonly viewMode: AttachmentViewMode;
  readonly onAdd: (() => void) | undefined;
  readonly onShow: (() => void) | undefined;
  readonly onDownload: () => void;
  readonly onSelect: (() => void) | undefined;
  readonly onOpenThread: (() => void) | undefined;
  readonly onDelete: (() => void) | undefined;
  readonly onPick: () => void;
}) {
  const { entry, text, selected, selecting } = props;
  const compact = props.viewMode === "list";
  const m = useMessages();
  const locale = useFormattingLocale();
  const [dimensions, setDimensions] = useState<string | null>(null);
  const { copyImage } = useMediaActions({
    kind: "image",
    name: entry.name,
    src: null,
    asset: { environmentId: props.environmentId, resource: entry.asset },
  });
  const gt = useGT();
  const actions = [
    { id: "add", label: gt`Add to chat`, run: props.onAdd, icon: MessageSquarePlusIcon },
    {
      id: "copy",
      label: gt`Copy image`,
      run: props.connected && entry.kind === "image" ? copyImage : undefined,
    },
    {
      id: "download",
      label: gt`Download`,
      run: props.connected ? props.onDownload : undefined,
      icon: DownloadIcon,
    },
    { id: "show", label: gt`Show in chat`, run: props.onShow, icon: MessageSquareIcon },
    { id: "open", label: gt`Open thread`, run: props.onOpenThread },
    { id: "select", label: selected ? gt`Deselect` : gt`Select`, run: props.onSelect },
    { id: "delete", label: gt`Delete`, run: props.onDelete, icon: Trash2Icon },
  ].filter((action) => action.run);
  return (
    <div
      id={props.id}
      onContextMenu={async (event) => {
        const api = readLocalApi();
        if (!api) return;
        event.preventDefault();
        event.stopPropagation();
        try {
          const id = await api.contextMenu.show(
            actions.map(({ id, label }) => ({ id, label, destructive: id === "delete" })),
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
          await actions.find((action) => action.id === id)?.run?.();
        } catch {
          toastManager.add({ type: "error", title: gt`Attachment action failed` });
        }
      }}
      role="option"
      aria-selected={selected}
      aria-posinset={props.position}
      aria-setsize={props.total}
      className={cn(
        "group/tile relative flex min-w-0 cursor-pointer select-none",
        compact ? "items-center gap-2" : "flex-col gap-0.5",
      )}
      onClick={props.onPick}
    >
      <span
        className={cn(
          "relative block overflow-hidden rounded-lg border bg-muted/50 -outline-offset-2 outline-ring",
          compact ? "h-9 w-11 shrink-0" : "mb-1 aspect-4/3",
          selected && "border-primary ring-1 ring-primary",
          props.active && "group-focus-visible/attachments:outline-2",
        )}
      >
        {entry.kind === "image" ? (
          <PicturePreview
            onDimensions={setDimensions}
            environmentId={props.environmentId}
            entry={entry}
            connected={props.connected}
          />
        ) : (
          <FileTile compact={compact} entry={entry} />
        )}
        {entry.reverted ? (
          <span className="absolute start-1.5 top-1.5 flex rounded-sm bg-background">
            <Badge size="sm" variant="outline">
              {gt({ context: "attachment of a run that was rolled back" })`Reverted`}
            </Badge>
          </span>
        ) : null}
        {selecting ? (
          <span
            aria-hidden
            className={cn(
              "absolute end-1.5 top-1.5 flex size-4.5 items-center justify-center rounded-full border-2 border-white shadow-sm",
              selected ? "bg-primary text-primary-foreground" : "bg-black/25 ring-1 ring-black/30",
            )}
          >
            {selected ? <CheckIcon className="size-3" /> : null}
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-xs font-medium text-foreground" dir="auto">
          {text.name}
        </span>
        <span className="flex text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
          <span className="truncate">
            {compact ? (
              [
                attachmentTypeBadge(entry),
                dimensions ??
                  (entry.sizeBytes === null
                    ? null
                    : formatAttachmentSize(entry.sizeBytes, m, locale)),
                text.maker,
                text.time,
              ]
                .filter(Boolean)
                .join(" · ")
            ) : (
              <>
                <bdi>{text.maker}</bdi>, {text.time}
                {dimensions ? ` · ${dimensions}` : null}
              </>
            )}
          </span>
        </span>
      </span>
      {!selecting ? (
        <span className="absolute end-0 top-0 flex max-w-full flex-wrap justify-end rounded-md bg-background/95 opacity-0 shadow-sm transition-opacity group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 pointer-events-none group-hover/tile:pointer-events-auto group-focus-within/tile:pointer-events-auto">
          {actions.map(({ id, label, icon: Icon, run }) =>
            Icon ? (
              <Button
                key={id}
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                title={label}
                onClick={(event) => {
                  event.stopPropagation();
                  void run?.();
                }}
              >
                <Icon aria-hidden />
              </Button>
            ) : null,
          )}
        </span>
      ) : null}
    </div>
  );
}
