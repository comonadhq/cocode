import { useContentTopInset } from "../../components/ui/useBarInset";
import { formatSubagentDisplayTitle } from "@cocode/client-runtime/state/subagent-display";
import {
  canDeleteThreadAttachment,
  type AddedToDraft,
  type ThreadAttachmentsFilter,
} from "@cocode/client-runtime/state/threadAttachments";
import {
  attachmentGridRows,
  attachmentRecordJumpId,
  type AttachmentViewMode,
  type AttachmentGridRow,
  distinctTileTexts,
} from "@cocode/client-runtime/state/threadAttachmentTiles";
import type { ThreadId } from "@cocode/contracts/baseSchemas";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentKind,
  ThreadAttachmentMaker,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import { LegendList } from "@legendapp/list/react-native";
import * as DateTime from "effect/DateTime";
import * as Haptics from "expo-haptics";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import {
  FilePreviewModal,
  type FilePreviewItem,
  type FilePreviewSource,
  type ImagePreviewActions,
  type MarkedUpImage,
} from "../../components/ui/FilePreviewModal";
import { IconButton } from "../../components/ui/IconButton";
import { SearchField } from "../../components/ui/SearchField";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { openAttachmentFile } from "../../lib/attachmentFile";
import {
  downloadFileName,
  shareLocalAttachment,
  nativeViewerErrorMessage,
} from "../../lib/attachmentDownload";
import { useNowMinuteMs } from "../../lib/clock";
import type { OpenedAttachmentFile } from "../../lib/composerImages";
import { filePreviewKey } from "../../lib/filePreviewGallery";
import { createDayHeading } from "../../lib/time";
import { attachmentVideoPreviewSource } from "../../lib/videoPreviewSource";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import type { ThreadAttachmentAccess } from "../../state/use-thread-attachment-actions";
import type { AttachmentFileRouteParams } from "../files/AttachmentFileScreen";
import { ThreadAttachmentTile, type TileAction } from "./ThreadAttachmentTile";
import { useMessageTimeFormatter } from "./useMessageTimeFormatter";

type ListThreads = ThreadAttachmentsListResult["threads"];
export type RemoteTask = ThreadAttachmentsListResult["remoteTasks"][number];

export interface AttachmentsFilter {
  readonly scope: ThreadAttachmentsFilter["scope"];
  readonly kind: ThreadAttachmentKind | null;
  readonly maker: ThreadAttachmentMaker | null;
  readonly query: string;
  readonly makerThreadId: ThreadId | null;
}

export const EVERYTHING: AttachmentsFilter = {
  scope: "tree",
  kind: null,
  maker: null,
  query: "",
  makerThreadId: null,
};
const hasFilters = (filter: AttachmentsFilter) =>
  filter.kind !== null ||
  filter.maker !== null ||
  filter.makerThreadId !== null ||
  filter.query.trim() !== "";
const MAKERS = [
  { maker: "user", title: msg`You` },
  { maker: "agent", title: msg`Agents` },
] as const;
const KINDS = [
  { id: "all", kind: null, title: msg({ context: "attachment filter" })`All` },
  { id: "image", kind: "image", title: msg({ context: "attachment filter" })`Images` },
  { id: "file", kind: "file", title: msg({ context: "attachment filter" })`Documents` },
  { id: "page", kind: "page", title: msg({ context: "attachment filter" })`Pages` },
  { id: "video", kind: "video", title: msg({ context: "attachment filter" })`Videos` },
] as const;

const SIDE_PADDING = 20;
const TILE_GAP = 12;
const COLUMNS = 2;
const SELECTION_BAR_HEIGHT = 64;
const VIEWER_REACH = 30;
const PLACEHOLDER_ROWS = [0, 1, 2];
const NO_ENTRIES: ReadonlyArray<ThreadAttachmentEntry> = [];

export type OpenAttachmentParams = AttachmentFileRouteParams & {
  readonly environmentId: string;
  readonly threadId: string;
};

const tileIdentifier = (entry: ThreadAttachmentEntry) =>
  `thread-attachment:${entry.threadId}:${entry.key}`;

const makerTitles = (threads: ListThreads, fallback: string) =>
  new Map(
    threads.map((thread) => [
      thread.threadId,
      formatSubagentDisplayTitle(thread.title).trim() || fallback,
    ]),
  );

function FilterChip({
  label,
  selected,
  onPress,
}: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      className="min-h-[44px] min-w-[44px] items-center justify-center"
    >
      <View
        className={
          selected ? "rounded-full bg-primary px-3 py-2" : "rounded-full bg-grouped-card px-3 py-2"
        }
      >
        <Text
          textRole="footnote"
          className={
            selected
              ? "font-cocode-medium text-primary-foreground"
              : "font-cocode-medium text-foreground"
          }
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function PaneMessage(props: {
  readonly title: string;
  readonly detail?: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}) {
  return (
    <View className="items-center gap-2 px-6 py-12">
      <SymbolView
        name="paperclip"
        size={26}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <Text textRole="body" className="mt-1 text-center font-cocode-medium text-foreground">
        {props.title}
      </Text>
      {props.detail ? (
        <Text textRole="footnote" className="text-center text-foreground-muted">
          {props.detail}
        </Text>
      ) : null}
      {props.action ? (
        <View className="mt-3">
          <Button label={props.action.label} onPress={props.action.onPress} />
        </View>
      ) : null}
    </View>
  );
}

function PaneNotice(props: {
  readonly text: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}) {
  return (
    <View className="mb-2 min-h-[44px] flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-1.5">
      <Text textRole="footnote" className="min-w-0 flex-1 text-foreground-muted">
        {props.text}
      </Text>
      {props.action ? (
        <Button tone="text" label={props.action.label} onPress={props.action.onPress} />
      ) : null}
    </View>
  );
}

function RemoteTaskRow(props: { readonly task: RemoteTask; readonly onOpen: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onOpen}
      className="mb-2 min-h-[44px] flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-2 active:opacity-70"
    >
      <SymbolView
        name="laptopcomputer"
        size={17}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <Text textRole="footnote" className="min-w-0 flex-1 text-foreground">
        <T>
          1 agent ran on <Var>{props.task.environmentLabel}</Var>
        </T>
      </Text>
      <Text textRole="footnote" className="font-cocode-medium text-primary-text">
        <T>Open thread</T>
      </Text>
    </Pressable>
  );
}

function LoadingTiles() {
  const gt = useGT();
  return (
    <View accessible accessibilityLabel={gt`Loading attachments`} style={{ gap: TILE_GAP }}>
      {PLACEHOLDER_ROWS.map((row) => (
        <View key={row} className="flex-row" style={{ gap: TILE_GAP }}>
          <View className="aspect-square flex-1 rounded-[14px] bg-grouped-card" />
          <View className="aspect-square flex-1 rounded-[14px] bg-grouped-card" />
        </View>
      ))}
    </View>
  );
}

interface Maker {
  readonly threadId: ThreadId;
  readonly title: string;
}

function useFilterMenu(
  filter: AttachmentsFilter,
  makers: ReadonlyArray<Maker>,
  onChange: (filter: AttachmentsFilter) => void,
): AppBarMenu {
  const gt = useGT();
  const messages = useMessages();
  const kinds: AppBarMenuItem = {
    id: "kinds",
    inline: true,
    items: KINDS.map(({ id, kind, title }) => ({
      id,
      title: messages(title),
      selected: filter.kind === kind,
      onPress: () => onChange({ ...filter, kind }),
    })),
  };
  const scope: AppBarMenuItem = {
    id: "scope",
    inline: true,
    items: [
      {
        id: "thread",
        title: gt`This thread`,
        selected: filter.scope === "thread",
        onPress: () => onChange({ ...filter, scope: "thread", makerThreadId: null }),
      },
      {
        id: "tree",
        title: gt`All linked`,
        selected: filter.scope === "tree",
        onPress: () => onChange({ ...filter, scope: "tree" }),
      },
    ],
  };
  const madeBy: AppBarMenuItem = {
    id: "makers",
    title: gt`Made by`,
    icon: "person.2",
    items: [
      {
        id: "everyone",
        title: gt({ context: "attachments by any maker" })`Everyone`,
        selected: filter.makerThreadId === null,
        onPress: () => onChange({ ...filter, makerThreadId: null }),
      },
      ...makers.map(({ threadId, title }) => ({
        id: threadId,
        title,
        selected: filter.makerThreadId === threadId,
        onPress: () => onChange({ ...filter, makerThreadId: threadId }),
      })),
    ],
  };
  const makerMenu: AppBarMenuItem = {
    id: "maker",
    inline: true,
    items: [{ maker: null, title: msg`Everyone` }, ...MAKERS].map(({ maker, title }) => ({
      id: maker ?? "any-maker",
      title: messages(title),
      selected: filter.maker === maker,
      onPress: () => onChange({ ...filter, maker }),
    })),
  };
  const isDefault = filter.scope === EVERYTHING.scope && !hasFilters(filter);
  return {
    title: gt`Filter attachments`,
    icon: isDefault
      ? "line.3.horizontal.decrease.circle"
      : "line.3.horizontal.decrease.circle.fill",
    items: [
      kinds,
      scope,
      makerMenu,
      ...(filter.scope === "tree" && makers.length > 0 ? [madeBy] : []),
    ],
  };
}

export interface AttachmentsHeaderProps {
  readonly title: string;
  readonly subtitle: string | undefined;
  readonly onCancelSelection: (() => void) | null;
  readonly actions: ReadonlyArray<AppBarAction>;
  readonly menus: ReadonlyArray<AppBarMenu>;
}

export interface ThreadAttachmentsPaneProps {
  readonly initialMode?: "browse" | "pick" | undefined;
  readonly onShowInChat: (entry: ThreadAttachmentEntry) => void;
  readonly target: ScopedThreadRef;
  readonly access: ThreadAttachmentAccess;
  readonly list: ThreadAttachmentsListResult | null;
  readonly hasFailed: boolean;
  readonly isAnswered: boolean;
  readonly onRefresh: () => void;
  readonly onLoadMore: () => void;
  readonly filter: AttachmentsFilter;
  readonly onFilterChange: (filter: AttachmentsFilter) => void;
  readonly renderHeader: (props: AttachmentsHeaderProps) => ReactNode;
  readonly addToChat: (
    entries: ReadonlyArray<ThreadAttachmentEntry>,
    openFile: (entry: ThreadAttachmentEntry, signal: AbortSignal) => Promise<OpenedAttachmentFile>,
  ) => Promise<AddedToDraft<ThreadAttachmentEntry>>;
  readonly addDrawing: (
    entry: ThreadAttachmentEntry,
    drawing: MarkedUpImage,
  ) => Promise<AddedToDraft<ThreadAttachmentEntry>>;
  readonly onSent: () => void;
  readonly deleteEntries: (
    entries: ReadonlyArray<ThreadAttachmentEntry>,
    onConfirmed?: () => void,
  ) => Promise<ReadonlyArray<ThreadAttachmentEntry>>;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenRemoteTask: (task: RemoteTask) => void;
  readonly onOpenFile: (params: OpenAttachmentParams) => void;
}

export function ThreadAttachmentsPane(props: ThreadAttachmentsPaneProps) {
  const { access, filter, list, target } = props;
  const { environmentId, threadId } = target;
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const insets = useSafeAreaInsets();
  const topInset = useContentTopInset();
  const formatTime = useMessageTimeFormatter();
  const nowMs = useNowMinuteMs();
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string> | null>(() =>
    props.initialMode === "pick" && access.canAddToChat ? new Set() : null,
  );
  const [viewMode, setViewMode] = useState<AttachmentViewMode>("grid");
  const columns = viewMode === "grid" ? COLUMNS : 1;
  const inputRef = useRef<TextInputInstance>(null);
  const [pending, setPending] = useState<"add" | "delete" | null>(null);
  const [preview, setPreview] = useState<{
    readonly source: FilePreviewSource;
    readonly entries: ReadonlyMap<string, ThreadAttachmentEntry>;
  } | null>(null);
  const [video, setVideo] = useState<VideoPreviewSource | null>(null);
  const hasMovedOn = useRef(false);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- a send that ends after the close must not close another screen
  useEffect(
    () => () => {
      hasMovedOn.current = true;
    },
    [],
  );
  const [knownThreads, setKnownThreads] = useState<ListThreads>([]);
  if (list !== null && list.threads !== knownThreads) setKnownThreads(list.threads);

  const entries = list?.entries ?? NO_ENTRIES;
  const agent = gt`Agent`;
  const titles = makerTitles(knownThreads, agent);
  const asked = knownThreads.find((thread) => thread.threadId === threadId);
  if (asked?.parentThreadId === null) titles.set(threadId, gt`Main agent`);
  const makers = knownThreads
    .filter((thread) => thread.threadId !== threadId)
    .map((thread) => ({ threadId: thread.threadId, title: titles.get(thread.threadId) ?? agent }));
  const makerOf = (entry: ThreadAttachmentEntry) =>
    entry.maker === "user" ? gt`You` : (titles.get(entry.threadId) ?? agent);
  const seconds = new Intl.DateTimeFormat(locale, { timeStyle: "medium" });
  const texts = distinctTileTexts(
    entries.map((entry) => {
      const createdAtMs = DateTime.toEpochMillis(entry.createdAt);
      return {
        name: entry.name,
        maker: makerOf(entry),
        time: formatTime(DateTime.formatIso(entry.createdAt), createdAtMs),
        timeWithSeconds: seconds.format(createdAtMs),
      };
    }),
  );
  const headingOf = createDayHeading({ locale, resolve: messages });
  const rows = attachmentGridRows(
    entries.map((entry) => headingOf(DateTime.toEpochMillis(entry.createdAt), nowMs)),
    columns,
  );
  const canSelect = access.canDelete || access.canAddToChat;
  const isSelecting = canSelect && selectedKeys !== null;
  const selected = isSelecting
    ? entries.filter((entry) => selectedKeys.has(entry.key))
    : NO_ENTRIES;
  const isFiltered = hasFilters(filter);
  const hasBar = isSelecting || pending === "add";

  const toggle = (entry: ThreadAttachmentEntry) => {
    hasMovedOn.current = true;
    void Haptics.selectionAsync();
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (!next.delete(entry.key)) next.add(entry.key);
      return next;
    });
  };
  const deselect = (finished: ReadonlyArray<ThreadAttachmentEntry>) => {
    const keys = new Set<string>(finished.map((entry) => entry.key));
    setSelectedKeys((current) => {
      if (current === null) return null;
      const left = new Set([...current].filter((key) => !keys.has(key)));
      return left.size === 0 && current.size > 0 ? null : left;
    });
  };
  const send = async (
    chosen: ReadonlyArray<ThreadAttachmentEntry>,
    adding: Promise<AddedToDraft<ThreadAttachmentEntry>>,
  ) => {
    hasMovedOn.current = false;
    setPending("add");
    const result = await adding;
    setPending(null);
    deselect(result.added);
    if (!hasMovedOn.current && result.added.length === chosen.length) props.onSent();
  };
  const imageOf = (entry: ThreadAttachmentEntry): FilePreviewItem => {
    const name = downloadFileName(entry.name, entry.mimeType ?? undefined);
    return {
      kind: "image",
      name,
      viewerTitle: entry.name,
      viewerSubtitle: `${makerOf(entry)}, ${formatTime(DateTime.formatIso(entry.createdAt), nowMs)}`,
      ...(entry.mimeType === null ? {} : { mimeType: entry.mimeType }),
      environmentId,
      resource: entry.asset,
      sourceIdentifier: tileIdentifier(entry),
    };
  };
  const openOriginal = (entry: ThreadAttachmentEntry, signal: AbortSignal) =>
    openAttachmentFile(
      {
        kind: entry.kind === "image" ? "image" : "document",
        name: entry.name,
        ...(entry.mimeType === null ? {} : { mimeType: entry.mimeType }),
        environmentId,
        resource: entry.asset,
      },
      signal,
    );
  const deleteSelected = async () => {
    const deleted = await props.deleteEntries(selected, () => setPending("delete"));
    setPending(null);
    deselect(deleted);
  };
  const openImage = (entry: ThreadAttachmentEntry) => {
    const images = entries.filter(({ kind }) => kind === "image");
    const at = images.indexOf(entry);
    const near = images.slice(Math.max(0, at - VIEWER_REACH), at + VIEWER_REACH + 1);
    const items = near.map((image) => ({ image, item: imageOf(image) }));
    setPreview({
      source: { ...imageOf(entry), gallery: items.map(({ item }) => item) },
      entries: new Map(items.map(({ image, item }) => [filePreviewKey(item), image])),
    });
  };
  const open = (entry: ThreadAttachmentEntry) => {
    hasMovedOn.current = true;
    if (entry.kind === "image") return openImage(entry);
    if (entry.asset._tag !== "attachment") return;
    const file = {
      attachmentId: entry.asset.attachmentId,
      name: downloadFileName(entry.name, entry.mimeType ?? undefined),
      mimeType:
        entry.mimeType ?? (entry.kind === "video" ? "video/mp4" : "application/octet-stream"),
    };
    if (entry.kind === "video") {
      setVideo(
        attachmentVideoPreviewSource(
          environmentId,
          { type: "file", id: file.attachmentId, ...file, sizeBytes: entry.sizeBytes ?? 0 },
          tileIdentifier(entry),
        ),
      );
      return;
    }
    props.onOpenFile({
      environmentId,
      threadId,
      sourceThreadId: entry.threadId,
      attachmentKey: entry.key,
      attachmentKind: entry.kind,
      recordKind: entry.record._tag,
      recordId: attachmentRecordJumpId(entry.record),
      createdAt: DateTime.formatIso(entry.createdAt),
      ...(entry.userFilePath ? { userFilePath: entry.userFilePath } : {}),
      ...file,
      sizeBytes: String(entry.sizeBytes ?? 0),
      ...(entry.kind === "page" ? { htmlRender: "1" as const } : {}),
    });
  };

  const shownEntry = (item: FilePreviewItem) => preview?.entries.get(filePreviewKey(item));
  const closePreview = () => setPreview(null);
  const imageActions: ImagePreviewActions = {
    ...(access.canAddToChat
      ? {
          onAddToChat: (item) => {
            const entry = shownEntry(item);
            closePreview();
            if (entry) void send([entry], props.addToChat([entry], openOriginal));
          },
          onMarkedUp: (item, copy) => {
            const entry = shownEntry(item);
            closePreview();
            if (!entry) return copy.dispose();
            const extension = copy.name.slice(copy.name.lastIndexOf("."));
            const stem = downloadFileName(entry.name).replace(/\.[a-z0-9]{1,8}$/i, "");
            void send([entry], props.addDrawing(entry, { ...copy, name: stem + extension }));
          },
        }
      : {}),
    ...(access.canDelete
      ? {
          onDelete: async (item) => {
            const entry = shownEntry(item);
            if (!entry) return "kept";
            const deleted = await props.deleteEntries([entry]);
            deselect(deleted);
            return deleted.length > 0 ? "deleted" : "kept";
          },
        }
      : {}),
    onOpenThread: (item) => {
      const entry = shownEntry(item);
      if (knownThreads.some((thread) => thread.deleted && thread.threadId === entry?.threadId)) {
        return Dialog.alert(gt`This thread is no longer available`);
      }
      closePreview();
      if (entry) props.onShowInChat(entry);
    },
  };

  const threadCount = new Set(entries.map((entry) => entry.threadId)).size;
  const countText = list
    ? list.nextCursor === null && threadCount > 1
      ? gt`${{ count: list.total }} in ${{ threads: threadCount }} threads`
      : gt`${plural(
          { count: list.total },
          {
            one: part`${{ count: list.total }} attachment`,
            other: part`${{ count: list.total }} attachments`,
          },
        )}`
    : undefined;
  const hasEntries = entries.length > 0;
  const isAllSelected = hasEntries && selected.length === entries.length;
  const selectAll = isAllSelected ? gt`Deselect all` : gt`Select all`;
  const select = gt`Select`;
  const isUnknown =
    access.isConnected && !props.hasFailed && (list === null || (!props.isAnswered && !hasEntries));
  const isLoadingFilter =
    list === null && knownThreads.length > 0 && access.isConnected && !props.hasFailed;
  const filterMenu = useFilterMenu(filter, makers, props.onFilterChange);
  const header = props.renderHeader({
    title: isSelecting ? gt`${{ count: selected.length }} selected` : gt`Attachments`,
    subtitle: isSelecting || list?.total === 0 ? undefined : countText,
    onCancelSelection: isSelecting ? () => setSelectedKeys(null) : null,
    actions: isSelecting
      ? [
          {
            accessibilityLabel: selectAll,
            iosText: selectAll,
            icon: "checkmark.circle",
            onPress: () =>
              setSelectedKeys(new Set(isAllSelected ? [] : entries.map((entry) => entry.key))),
          },
        ]
      : canSelect && (hasEntries || isLoadingFilter)
        ? [
            {
              accessibilityLabel: select,
              iosText: select,
              icon: "checkmark.circle",
              disabled: pending !== null || isLoadingFilter,
              onPress: () => setSelectedKeys(new Set()),
            },
          ]
        : [],
    menus:
      isSelecting || access.needsServerUpdate || (list === null && knownThreads.length === 0)
        ? []
        : [filterMenu],
  });

  const retry = { label: gt`Retry`, onPress: props.onRefresh };
  const emptyContent = access.needsServerUpdate ? (
    <PaneMessage title={gt`Update this environment's CoCode server`} />
  ) : isUnknown ? (
    <LoadingTiles />
  ) : list === null ? (
    access.isConnected ? (
      <PaneMessage title={gt`Could not load attachments`} action={retry} />
    ) : (
      <PaneMessage title={gt`You are offline`} />
    )
  ) : isFiltered ? (
    <PaneMessage
      title={gt`Nothing matches these filters`}
      action={{
        label: gt`Clear filters`,
        onPress: () => props.onFilterChange({ ...EVERYTHING, scope: filter.scope }),
      }}
    />
  ) : (
    <PaneMessage
      title={gt`No attachments yet`}
      detail={gt`Files you attach and screenshots your agents take show up here.`}
    />
  );
  const shareEntry = async (entry: ThreadAttachmentEntry) => {
    const signal = new AbortController().signal;
    try {
      const file = await openOriginal(entry, signal);
      await shareLocalAttachment({
        uri: file.uri,
        attachment: file,
        signal,
        sourceIdentifier: tileIdentifier(entry),
      }).finally(() => file.dispose());
    } catch (error) {
      Dialog.alert(gt`Could not share attachment`, nativeViewerErrorMessage(error, messages));
    }
  };
  const actionsFor = (entry: ThreadAttachmentEntry) => {
    const actions: TileAction[] = [];
    if (access.canAddToChat && !pending)
      actions.push({
        id: "add",
        title: gt`Add to chat`,
        image: "plus.bubble",
        onPress: () => void send([entry], props.addToChat([entry], openOriginal)),
      });
    actions.push({
      id: "show",
      title: gt`Show in chat`,
      image: "arrow.turn.down.left",
      onPress: () => props.onShowInChat(entry),
    });
    if (
      entry.threadId !== threadId &&
      !knownThreads.some((t) => t.threadId === entry.threadId && t.deleted)
    )
      actions.push({
        id: "open",
        title: gt`Open thread`,
        image: "arrow.up.right",
        onPress: () => props.onOpenThread(entry.threadId),
      });
    if (access.isConnected)
      actions.push({
        id: "share",
        title: gt`Save or share`,
        image: "square.and.arrow.up",
        onPress: () => void shareEntry(entry),
      });
    if (canSelect && !pending)
      actions.push({
        id: "select",
        title: gt`Select`,
        image: "checkmark.circle",
        onPress: () => toggle(entry),
      });
    if (access.canDelete && !pending && canDeleteThreadAttachment(entry))
      actions.push({
        id: "delete",
        title: gt`Delete`,
        image: "trash",
        attributes: { destructive: true },
        onPress: () => void props.deleteEntries([entry]),
      });
    return actions;
  };
  const renderTile = (index: number) => {
    const entry = entries[index];
    const text = texts[index];
    if (!entry || !text) return <View key={index} className="flex-1" />;
    return (
      <ThreadAttachmentTile
        key={`${entry.threadId}:${entry.key}`}
        environmentId={environmentId}
        entry={entry}
        text={text}
        sourceIdentifier={tileIdentifier(entry)}
        isConnected={access.isConnected}
        isSelecting={isSelecting}
        isSelected={isSelecting && selectedKeys.has(entry.key)}
        onPress={() => (isSelecting ? toggle(entry) : open(entry))}
        layout={viewMode}
        actions={isSelecting ? [] : actionsFor(entry)}
      />
    );
  };
  const renderRow = ({ item: row }: { readonly item: AttachmentGridRow }) =>
    row.kind === "day" ? (
      <Text
        accessibilityRole="header"
        textRole="footnote"
        className="pb-2 pt-3 text-foreground-muted"
      >
        {row.day}
      </Text>
    ) : (
      <View className="flex-row items-start pb-4" style={{ gap: TILE_GAP }}>
        {Array.from({ length: columns }, (_, offset) =>
          offset < row.length ? (
            renderTile(row.start + offset)
          ) : (
            <View key={`empty:${offset}`} className="flex-1" />
          ),
        )}
      </View>
    );

  return (
    <>
      {header}
      <ScreenContent insetHorizontal>
        {!access.needsServerUpdate && (
          <View className="gap-1" style={{ paddingTop: topInset + 4 }}>
            <View className="flex-row px-5">
              <SearchField
                inputRef={inputRef}
                autoFocus={false}
                accessibilityLabel={gt`Search attachments`}
                placeholder={gt`Search attachments`}
                clearAccessibilityLabel={gt`Clear search`}
                value={filter.query}
                onChangeText={(query) => props.onFilterChange({ ...filter, query })}
              />
            </View>
            <View className="flex-row items-center pe-2">
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: SIDE_PADDING,
                }}
              >
                {KINDS.map(({ id, kind, title }) => (
                  <FilterChip
                    key={id}
                    label={messages(title)}
                    selected={filter.kind === kind}
                    onPress={() => props.onFilterChange({ ...filter, kind })}
                  />
                ))}
                <View className="mx-1 h-5 w-px bg-border" />
                {MAKERS.map(({ maker, title }) => (
                  <FilterChip
                    key={maker}
                    label={messages(title)}
                    selected={filter.maker === maker}
                    onPress={() =>
                      props.onFilterChange({
                        ...filter,
                        maker: filter.maker === maker ? null : maker,
                      })
                    }
                  />
                ))}
              </ScrollView>
              <IconButton
                icon={viewMode === "grid" ? "list.bullet" : "square.grid.2x2"}
                accessibilityLabel={viewMode === "grid" ? gt`List view` : gt`Grid view`}
                onPress={() => setViewMode(viewMode === "grid" ? "list" : "grid")}
              />
            </View>
          </View>
        )}
        <LegendList
          key={JSON.stringify([
            filter.scope,
            filter.kind,
            filter.maker,
            filter.makerThreadId,
            viewMode,
          ])}
          keyboardShouldPersistTaps="handled"
          renderScrollComponent={NativeScrollView}
          nestedScrollEnabled
          data={access.needsServerUpdate ? [] : rows}
          keyExtractor={(row) => row.key}
          getItemType={(row) => row.kind}
          extraData={renderTile}
          estimatedItemSize={viewMode === "grid" ? 210 : 64}
          recycleItems={false}
          renderItem={renderRow}
          onEndReached={() => {
            if (access.isConnected && list && list.nextCursor !== null) props.onLoadMore();
          }}
          contentInsetAdjustmentBehavior={access.needsServerUpdate ? "automatic" : "never"}
          contentContainerStyle={{
            paddingHorizontal: SIDE_PADDING,
            paddingTop: 4,
            paddingBottom: Math.max(insets.bottom, 16) + 8 + (hasBar ? SELECTION_BAR_HEIGHT : 0),
          }}
          ListHeaderComponent={
            list && !access.needsServerUpdate ? (
              <View>
                {access.isConnected ? (
                  props.hasFailed ? (
                    <PaneNotice text={gt`Could not load attachments`} action={retry} />
                  ) : null
                ) : (
                  <PaneNotice text={gt`You are offline`} />
                )}
                {list.remoteTasks.map((task) => (
                  <RemoteTaskRow
                    key={`${task.environmentId}:${task.threadId}`}
                    task={task}
                    onOpen={() => props.onOpenRemoteTask(task)}
                  />
                ))}
              </View>
            ) : null
          }
          ListEmptyComponent={emptyContent}
        />
      </ScreenContent>
      {hasBar ? (
        <View
          className="absolute inset-x-0 bottom-0 flex-row items-center gap-3 border-t border-border-subtle bg-sheet-solid pt-2.5"
          style={{
            paddingHorizontal: SIDE_PADDING,
            paddingBottom: Math.max(insets.bottom, 12),
          }}
        >
          {access.canAddToChat ? (
            <View className="min-w-0 flex-1">
              <Button
                fullWidth
                tone="primary"
                icon="plus.bubble"
                label={
                  pending === "add"
                    ? gt`Adding…`
                    : selected.length > 0
                      ? gt`Add ${{ count: selected.length }} to chat`
                      : gt`Add to chat`
                }
                loading={pending === "add"}
                disabled={pending !== null || selected.length === 0}
                onPress={() => void send(selected, props.addToChat(selected, openOriginal))}
              />
            </View>
          ) : (
            <View className="flex-1" />
          )}
          {isSelecting ? (
            <IconButton
              icon="trash"
              variant="danger"
              accessibilityLabel={gt`Delete`}
              disabled={!access.canDelete || pending !== null || selected.length === 0}
              onPress={() => void deleteSelected()}
            />
          ) : null}
        </View>
      ) : null}
      <FilePreviewModal
        source={preview?.source ?? null}
        onRequestClose={closePreview}
        imageActions={imageActions}
      />
      <VideoPreviewModal source={video} onRequestClose={() => setVideo(null)} />
    </>
  );
}
