import { isPreviewWithoutOriginal } from "@cocode/client-runtime/state/assets";
import { formatAttachmentSize } from "@cocode/client-runtime/state/attachments";
import {
  showsWholePicture,
  attachmentTypeBadge,
  formatImageDimensions,
  type AttachmentViewMode,
  type TileText,
} from "@cocode/client-runtime/state/threadAttachmentTiles";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import { Image } from "expo-image";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";

import { Menu } from "../../components/ui/Menu";
import type { MenuAction } from "@react-native-menu/menu";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { PresentationSource } from "../../components/ui/NativePresentation";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { assetImageSource } from "../../lib/assetImageSource";
import { cn } from "../../lib/cn";
import { useImageAssetUrlState, useRefreshAssetUrl } from "../../state/assets";

const LARGE_TEXT_SCALE = 1.3;

export type TileAction = MenuAction & { readonly onPress: () => void };

interface ThreadAttachmentTileProps {
  readonly environmentId: EnvironmentId;
  readonly entry: ThreadAttachmentEntry;
  readonly text: TileText;
  readonly sourceIdentifier: string;
  readonly isConnected: boolean;
  readonly isSelecting: boolean;
  readonly isSelected: boolean;
  readonly onPress: () => void;
  readonly layout: AttachmentViewMode;
  readonly actions: readonly TileAction[];
}

function TileNotice(props: {
  readonly icon: ReactNode;
  readonly badge?: string | undefined;
  readonly text?: string | null;
}) {
  return (
    <View className="flex-1 items-center justify-center gap-2 px-3">
      {props.icon}
      {props.badge ? (
        <View className="rounded-lg bg-subtle-strong px-2 py-1">
          <Text textRole="footnote" className="font-cocode-medium text-foreground">
            {props.badge}
          </Text>
        </View>
      ) : null}
      {props.text ? (
        <Text textRole="label" className="text-center text-foreground-muted">
          {props.text}
        </Text>
      ) : null}
    </View>
  );
}

function TileIcon(props: { readonly name: AppSymbolName }) {
  return (
    <SymbolView
      name={props.name}
      size={26}
      tintColorClassName="accent-foreground-muted"
      type="monochrome"
    />
  );
}

function useAttachmentPreview(
  environmentId: EnvironmentId,
  entry: ThreadAttachmentEntry,
  isConnected: boolean,
) {
  const resource = {
    _tag: "thread-attachment-preview",
    threadId: entry.threadId,
    key: entry.key,
  } as const;
  const preview = useImageAssetUrlState(environmentId, resource);
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const [broken, setBroken] = useState<{ url: string; isMintedAgain: boolean } | null>(null);
  const [wasConnected, setWasConnected] = useState(isConnected);
  if (isConnected !== wasConnected) {
    setWasConnected(isConnected);
    if (isConnected) setBroken(null);
  }
  const url = preview._tag === "Success" ? preview.url : null;
  const isBroken = broken !== null && broken.url === url;
  const isNotFound = preview._tag === "Failure" && preview.reason === "not-found";
  const isRefused = isNotFound || (preview._tag === "Failure" && preview.reason === "failed");
  return {
    hasNoAccess: preview._tag === "Failure" && preview.reason === "missing-file-access",
    isUnavailable: isRefused || (isBroken && broken.isMintedAgain),
    isOriginalGone: isNotFound || (preview._tag === "Success" && isPreviewWithoutOriginal(preview)),
    source:
      preview._tag === "Success" && !isBroken
        ? assetImageSource(environmentId, resource, preview.url, preview.fileRevision)
        : null,
    size: preview._tag === "Success" ? preview.imageDimensions : undefined,
    onError: () => {
      if (url === null) return;
      const giveUp = () => setBroken({ url, isMintedAgain: true });
      if (broken !== null) return giveUp();
      setBroken({ url, isMintedAgain: false });
      void refresh().then(giveUp, giveUp);
    },
  };
}

function PictureTile(props: ThreadAttachmentTileProps) {
  const { environmentId, entry, isConnected } = props;
  const gt = useGT();
  const preview = useAttachmentPreview(environmentId, entry, isConnected);
  const [decodedSize, setDecodedSize] = useState<{ width: number; height: number }>();
  const isWhole = showsWholePicture(preview.size ?? decodedSize);
  const notice = preview.hasNoAccess
    ? gt`This connection cannot read host files.`
    : preview.isOriginalGone
      ? gt`The file is no longer on the disk`
      : preview.isUnavailable
        ? gt`Image unavailable`
        : null;
  return (
    <TileFrame {...props} state={notice} dimensions={formatImageDimensions(preview.size)}>
      {preview.hasNoAccess || preview.isUnavailable ? (
        <TileNotice
          icon={<TileIcon name="photo" />}
          text={props.layout === "grid" ? notice : null}
        />
      ) : preview.source === null ? (
        isConnected ? null : (
          <TileNotice icon={<TileIcon name="photo" />} />
        )
      ) : (
        <>
          <Image
            source={preview.source}
            cachePolicy="memory-disk"
            contentFit={isWhole ? "contain" : "cover"}
            contentPosition={isWhole ? "center" : "top left"}
            accessible={false}
            onLoad={({ source }) => setDecodedSize({ width: source.width, height: source.height })}
            onError={preview.onError}
            style={{ flex: 1, marginVertical: isWhole ? 6 : 0 }}
          />
          {notice === null || props.layout === "list" ? null : (
            <View className="absolute inset-x-0 bottom-0 bg-card-translucent px-2 py-1.5">
              <Text textRole="caption" className="text-foreground-muted">
                {notice}
              </Text>
            </View>
          )}
        </>
      )}
    </TileFrame>
  );
}

function FileTile(props: ThreadAttachmentTileProps) {
  const { entry } = props;
  const gt = useGT();

  const kind =
    entry.kind === "page"
      ? gt({ context: "kind of an attachment" })`Page`
      : entry.kind === "video"
        ? gt({ context: "kind of an attachment" })`Video`
        : null;
  return (
    <TileFrame {...props} state={kind}>
      <TileNotice
        icon={
          entry.kind === "page" ? (
            <TileIcon name="globe" />
          ) : entry.kind === "video" ? (
            <TileIcon name="play.circle.fill" />
          ) : (
            <PierreEntryIcon path={entry.name} kind="file" size={28} />
          )
        }
        badge={props.layout === "grid" ? attachmentTypeBadge(entry) : undefined}
      />
    </TileFrame>
  );
}

function TileFrame(
  props: ThreadAttachmentTileProps & {
    readonly dimensions?: string | null;
    readonly state: string | null;
    readonly children: ReactNode;
  },
) {
  const { entry, text, isSelecting, isSelected } = props;
  const gt = useGT();
  const isLargeText = useWindowDimensions().fontScale > LARGE_TEXT_SCALE;
  const reverted = gt({ context: "attachment of a run that was rolled back" })`Reverted`;
  const messages = useMessages();
  const locale = useFormattingLocale();
  const size =
    entry.sizeBytes === null ? null : formatAttachmentSize(entry.sizeBytes, messages, locale);
  const list = props.layout === "list";
  const selection = isSelecting ? (
    <View
      className={
        list
          ? "rounded-full border border-border"
          : "absolute end-2 top-2 rounded-full border border-black/25"
      }
    >
      <View
        className={cn(
          "size-6 items-center justify-center rounded-full border-2 border-white",
          isSelected ? "bg-primary" : "bg-black/30",
        )}
      >
        {isSelected ? (
          <SymbolView
            name="checkmark"
            size={11}
            weight="bold"
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        ) : null}
      </View>
    </View>
  ) : null;
  const trigger = (
    <Pressable
      accessibilityRole={entry.kind === "image" ? "imagebutton" : "button"}
      accessibilityLabel={[
        text.name,
        text.maker,
        text.time,
        ...(props.state === null ? [] : [props.state]),
        ...(entry.reverted ? [reverted] : []),
      ].join(", ")}
      accessibilityState={isSelecting ? { selected: isSelected } : {}}
      onPress={props.onPress}
      className={cn(
        "min-w-0 active:opacity-70",
        isSelecting && "flex-1",
        list && "flex-row items-center gap-3",
      )}
    >
      <PresentationSource identifier={props.sourceIdentifier}>
        <View
          className={cn(
            "overflow-hidden border border-border bg-grouped-card",
            list ? "size-12 rounded-xl" : "aspect-square rounded-[14px]",
            isSelected && "border-2 border-primary",
          )}
        >
          {props.children}
          {!list && entry.kind !== "image" && size ? (
            <Text textRole="label" className="pb-3 text-center tabular-nums text-foreground-muted">
              {size}
            </Text>
          ) : null}
          {entry.reverted && !list ? (
            <View className="absolute start-2 top-2 rounded-full bg-card px-2 py-0.5">
              <Text textRole="caption" className="font-cocode-medium text-foreground-secondary">
                {reverted}
              </Text>
            </View>
          ) : null}
          {!list && selection}
        </View>
      </PresentationSource>
      {list ? (
        <>
          <View className="min-w-0 flex-1 gap-1">
            <Text
              textRole="body"
              className="text-foreground"
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {text.name}
            </Text>
            <Text textRole="label" className="text-foreground-muted" numberOfLines={1}>
              {[
                attachmentTypeBadge(entry),
                props.dimensions ?? size,
                entry.reverted ? reverted : null,
                text.maker,
                text.time,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
          {selection ?? (
            <SymbolView
              name="chevron.right"
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
          )}
        </>
      ) : (
        <>
          <Text
            textRole="footnote"
            numberOfLines={isLargeText ? 3 : 1}
            ellipsizeMode="middle"
            className="mt-1.5 text-foreground"
          >
            {text.name}
          </Text>
          {isLargeText ? (
            <Text textRole="label" numberOfLines={3} className="tabular-nums text-foreground-muted">
              {text.maker}, {text.time}
            </Text>
          ) : (
            <View className="flex-row">
              <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
                {text.maker}
              </Text>
              <Text textRole="label" className="tabular-nums text-foreground-muted">
                , {text.time}
              </Text>
            </View>
          )}
        </>
      )}
    </Pressable>
  );
  return isSelecting ? (
    trigger
  ) : (
    <Menu
      style={{ flex: 1, minWidth: 0 }}
      shouldOpenOnLongPress
      actions={props.actions.map(({ onPress: _onPress, ...action }) => action)}
      onPressAction={({ nativeEvent }) =>
        props.actions.find((action) => action.id === nativeEvent.event)?.onPress()
      }
    >
      {trigger}
    </Menu>
  );
}

export function ThreadAttachmentTile(props: ThreadAttachmentTileProps) {
  return props.entry.kind === "image" ? <PictureTile {...props} /> : <FileTile {...props} />;
}
