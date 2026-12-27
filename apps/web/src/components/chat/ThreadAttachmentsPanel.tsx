import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@cocode/client-runtime/environment";
import { formatSubagentDisplayTitle } from "@cocode/client-runtime/state/subagent-display";
import {
  canDeleteThreadAttachment,
  deletedAttachmentsAtom,
  loadedThreadAttachments,
  type ThreadAttachmentPages,
  type ThreadAttachmentsTarget,
} from "@cocode/client-runtime/state/threadAttachments";
import {
  type AttachmentViewMode,
  attachmentGridRows,
  distinctTileTexts,
} from "@cocode/client-runtime/state/threadAttachmentTiles";
import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import type { ThreadId } from "@cocode/contracts/baseSchemas";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentKind,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import * as DateTime from "effect/DateTime";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  SearchIcon,
  XIcon,
  DownloadIcon,
  ListIcon,
  LayoutGridIcon,
  LaptopIcon,
  MessageSquarePlusIcon,
  PaperclipIcon,
  Trash2Icon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useDeferredValue,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react";

import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentConnected } from "~/state/environments";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadAttachments } from "~/state/threadAttachments";
import { textDirection } from "~/textDirection";
import {
  formatDayAwareTimestamp,
  formatDayHeading,
  formatShortTimestamp,
  formatTimestampWithSeconds,
} from "~/timestampFormat";

import { Input } from "../ui/input";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { openExpandedImagePreview } from "./ExpandedImageDialog";
import { storedAttachmentItem } from "./ExpandedImagePreview";
import {
  type AddAttachmentsToChat,
  type AttachmentDeleteRequest,
  attachmentDeleteRequest,
  DeleteAttachmentsDialog,
  useDeleteAttachments,
  useDownloadAttachments,
} from "./threadAttachmentActions";
import { attachmentGridRowIndex, movedTileIndex, neighborKey } from "./threadAttachmentsGrid.logic";
import { ThreadAttachmentTile } from "./ThreadAttachmentTile";

const KINDS = [
  { value: "all", label: msg({ context: "attachment filter" })`All` },
  { value: "image", label: msg({ context: "attachment filter" })`Images` },
  { value: "file", label: msg({ context: "attachment filter" })`Documents` },
  { value: "page", label: msg({ context: "attachment filter" })`Pages` },
  { value: "video", label: msg({ context: "attachment filter" })`Videos` },
] as const;
const EVERYONE = "everyone";
const TILE_MIN_WIDTH = 100;
const TILE_GAP = 8;
const PHONE_COLUMNS = 2;
const PLACEHOLDERS = Array.from({ length: 6 }, (_, index) => index);

type ListThreads = ThreadAttachmentsListResult["threads"];
type RemoteTask = ThreadAttachmentsListResult["remoteTasks"][number];

const entryKeys = (pages: ThreadAttachmentPages, deleted: ReadonlyArray<string>) =>
  loadedThreadAttachments(pages, deleted).entries.map((entry) => entry.key);

const withInlineVideo = (entry: ThreadAttachmentEntry): ThreadAttachmentEntry =>
  entry.kind === "video" && entry.asset._tag === "attachment"
    ? { ...entry, asset: { ...entry.asset, disposition: "inline" } }
    : entry;

function PanelMessage(props: {
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyMedia>
        <PaperclipIcon aria-hidden className="size-5" />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        {props.description ? <EmptyDescription>{props.description}</EmptyDescription> : null}
      </EmptyHeader>
      {props.action ? <EmptyContent>{props.action}</EmptyContent> : null}
    </Empty>
  );
}

interface ThreadAttachmentsPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly supported: boolean;
  readonly onShowInChat: (entry: ThreadAttachmentEntry) => void;
  readonly onOpenThread: (id: ThreadId) => void;
  readonly onAddToChat: AddAttachmentsToChat | undefined;
}
export function ThreadAttachmentsPanel(props: ThreadAttachmentsPanelProps) {
  const gt = useGT();
  return props.supported ? (
    <AttachmentList key={scopedThreadKey(props.threadRef)} {...props} />
  ) : (
    <PanelMessage title={gt`Update this environment's CoCode server`} />
  );
}

function RemoteTaskRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly task: RemoteTask;
  readonly disabled: boolean;
}) {
  const { environmentId, environmentLabel: label, threadId } = props.task;
  const title = useQuietThreadShell(scopeThreadRef(environmentId, threadId))?.title ?? null;
  const opener = useLinkedThreadOpener(props.threadRef, { environmentId, threadId, label }, title);
  return (
    <div className="flex items-center gap-2 rounded-lg bg-muted/60 py-1.5 ps-2.5 pe-1.5 text-xs">
      <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <T>
          1 agent ran on <Var>{label}</Var>
        </T>
        {title === null ? null : (
          <span
            className="block truncate text-2xs text-muted-foreground"
            dir={textDirection(title)}
          >
            {title}
          </span>
        )}
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={props.disabled || opener === null}
        onClick={() => opener?.open("primary")}
      >
        <T>Open thread</T>
      </Button>
    </div>
  );
}

function AttachmentsSummary(props: { readonly list: ThreadAttachmentsListResult }) {
  const { entries, total, nextCursor } = props.list;
  const gt = useGT();
  if (total === 0) return <T>No attachments</T>;
  const agents = new Set(
    entries.flatMap((entry) => (entry.maker === "agent" ? [entry.threadId] : [])),
  ).size;
  const byUser = entries.some((entry) => entry.maker === "user");
  const from =
    agents === 0
      ? gt`from you`
      : byUser
        ? gt`${plural(
            { count: agents },
            {
              one: part`from you and ${{ count: agents }} agent`,
              other: part`from you and ${{ count: agents }} agents`,
            },
          )}`
        : gt`${plural(
            { count: agents },
            {
              one: part`from ${{ count: agents }} agent`,
              other: part`from ${{ count: agents }} agents`,
            },
          )}`;
  return (
    <>
      <span className="font-medium text-foreground tabular-nums">
        {gt`${plural(
          { count: total },
          {
            one: part`${{ count: total }} attachment`,
            other: part`${{ count: total }} attachments`,
          },
        )}`}
      </span>
      {nextCursor === null ? ` ${from}` : null}
    </>
  );
}

function AttachmentList(props: ThreadAttachmentsPanelProps) {
  const { threadRef, onAddToChat } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const connected = useEnvironmentConnected(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMinute = useNowMinute();
  const isPhone = useMediaQuery("max-sm");
  const deleteAttachments = useDeleteAttachments();
  const download = useDownloadAttachments();
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim());
  const [maker, setMaker] = useState<"user" | "agent" | null>(null);
  const [viewMode, setViewMode] = useState<AttachmentViewMode>("grid");
  const picker = useRightPanelStore(
    (state) => state.attachmentsPickerKey === scopedThreadKey(threadRef),
  );

  const [scope, setScope] = useState<"thread" | "tree">("tree");
  const [kind, setKind] = useState<ThreadAttachmentKind | null>(null);
  const [makerThreadId, setMakerThreadId] = useState<ThreadId | null>(null);
  const [panelColumns, setPanelColumns] = useState(PHONE_COLUMNS);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string> | null>(null);
  const [pending, setPending] = useState<"download" | "add" | "delete" | null>(null);
  const [deleting, setDeleting] = useState<{
    readonly request: AttachmentDeleteRequest;
    readonly open: boolean;
  } | null>(null);
  if (picker && selectedKeys === null) setSelectedKeys(new Set());
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Consume the store request only after this panel mounts in selection mode.
  useLayoutEffect(() => {
    if (!picker) return;
    useRightPanelStore.getState().consumeAttachmentsPicker(threadRef);
  }, [picker, threadRef]);
  const grid = useRef<HTMLDivElement>(null);
  const scopeToggles = useRef<HTMLDivElement>(null);
  const listRef = useRef<LegendListRef>(null);
  const gridId = useId();

  const target: ThreadAttachmentsTarget = {
    environmentId,
    input: {
      threadId,
      scope,
      ...(term ? { query: term } : {}),
      ...(maker ? { maker } : {}),
      ...(kind === null ? {} : { kind }),
      ...(makerThreadId === null || scope === "thread" ? {} : { makerThreadId }),
    },
  };
  const query = useEnvironmentQuery(threadAttachments.pages(target));
  useLiveRefresh(query.refresh, {
    key: `thread-attachments:${JSON.stringify(target)}`,
    intervalMs: null,
  });
  const deleted = useAtomValue(deletedAttachmentsAtom(environmentId));
  const [last, setLast] = useState({ pages: query.data, deleted });
  if (query.data !== null && (query.data !== last.pages || deleted !== last.deleted)) {
    setLast({ pages: query.data, deleted });
    if (last.pages !== null) {
      setActiveKey(
        neighborKey(entryKeys(last.pages, last.deleted), entryKeys(query.data, deleted), activeKey),
      );
    }
  }
  const targetKey = JSON.stringify(target);
  const [opened, setOpened] = useState({ targetKey, updatedAt: query.dataUpdatedAt });
  if (opened.targetKey !== targetKey) {
    setOpened({ targetKey, updatedAt: query.dataUpdatedAt });
  }
  const isAnswered = query.dataUpdatedAt !== opened.updatedAt;
  const isCurrent = query.data !== null;
  const waits = !isCurrent && query.error === null;
  const pages = query.data ?? (waits ? last.pages : null);
  const list = pages === null ? null : loadedThreadAttachments(pages, deleted);
  const isUnknown =
    list === null ? waits : list.total === 0 && connected && query.isPending && !isAnswered;
  const threads: ListThreads = list?.threads ?? last.pages?.[0].threads ?? [];
  const entries = list?.entries ?? [];

  const deletedThreads = new Set(
    threads.flatMap((thread) => (thread.deleted ? [thread.threadId] : [])),
  );
  const asked = threads.find((thread) => thread.threadId === threadId);
  const makers = threads
    .filter((thread) => thread.threadId !== threadId)
    .map((thread) => ({
      threadId: thread.threadId,
      title: formatSubagentDisplayTitle(thread.title).trim() || gt`Agent`,
    }));
  const titles = new Map<ThreadId, string>(
    makers.map((maker) => [maker.threadId, maker.title] as const),
  );
  if (asked) {
    titles.set(
      threadId,
      asked.parentThreadId === null
        ? gt`Main agent`
        : formatSubagentDisplayTitle(asked.title).trim() || gt`Agent`,
    );
  }
  const makerOf = (entry: ThreadAttachmentEntry) =>
    entry.maker === "user" ? gt`You` : (titles.get(entry.threadId) ?? gt`Agent`);
  const texts = distinctTileTexts(
    entries.map((entry) => {
      const createdAt = DateTime.formatIso(entry.createdAt);
      return {
        name: entry.name,
        maker: makerOf(entry),
        time: formatShortTimestamp(createdAt, timestampFormat),
        timeWithSeconds: formatTimestampWithSeconds(createdAt, timestampFormat),
      };
    }),
  );
  const detailOf = (entry: ThreadAttachmentEntry) => {
    const when = formatDayAwareTimestamp(
      DateTime.formatIso(entry.createdAt),
      timestampFormat,
      undefined,
      undefined,
      m,
    );
    return `${makerOf(entry)}, ${when}`;
  };
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const columns = viewMode === "list" ? 1 : isPhone ? PHONE_COLUMNS : panelColumns;
  const rows = attachmentGridRows(
    entries.map((entry) => formatDayHeading(DateTime.formatIso(entry.createdAt), nowMs, m)),
    columns,
  );
  const activeIndex = Math.max(
    0,
    entries.findIndex((entry) => entry.key === activeKey),
  );
  const activeEntry = entries[activeIndex];
  const activeRow = attachmentGridRowIndex(rows, activeIndex);
  const selecting = selectedKeys !== null;
  const selected = entries.filter((entry) => selectedKeys?.has(entry.key));
  const canDelete = connected && canOperate;
  const canSelect = connected;
  const canAdd = connected && onAddToChat !== undefined;
  const isReady = isCurrent && pending === null;
  const isFiltered =
    !!term || maker !== null || kind !== null || (makerThreadId !== null && scope === "tree");
  const tileId = (index: number) => `${gridId}-${index}`;

  const activate = (index: number) => {
    const entry = entries[index];
    if (entry) setActiveKey(entry.key);
  };
  const toggle = (entry: ThreadAttachmentEntry) => {
    const next = new Set(selectedKeys);
    if (!next.delete(entry.key)) next.add(entry.key);
    setSelectedKeys(next);
  };
  const deselect = (finished: ReadonlyArray<ThreadAttachmentEntry>) => {
    const keys = new Set<string>(finished.map((entry) => entry.key));
    setSelectedKeys((current) => {
      if (current === null) return null;
      const left = new Set([...current].filter((key) => !keys.has(key)));
      return left.size === 0 && current.size > 0 ? null : left;
    });
  };
  const lastingControl = () =>
    grid.current ?? scopeToggles.current?.querySelector<HTMLElement>("[data-pressed]") ?? null;
  const open = (entry: ThreadAttachmentEntry) => {
    if (entry.kind === "image" || entry.kind === "video") {
      const media = entries.filter((other) => other.kind === "image" || other.kind === "video");
      openExpandedImagePreview(
        scopedThreadKey(threadRef),
        {
          images: media.map((other) =>
            storedAttachmentItem({
              environmentId,
              entry: withInlineVideo(other),
              detail: detailOf(other),
              isThreadDeleted: deletedThreads.has(other.threadId),
            }),
          ),
          index: media.indexOf(entry),
          returnFocus: lastingControl,
        },
        true,
      );
      return;
    }
    if (entry.asset._tag !== "attachment") return;
    useRightPanelStore.getState().openAttachment(
      threadRef,
      {
        type: "file",
        id: entry.asset.attachmentId,
        name: entry.name,
        mimeType: entry.mimeType ?? "application/octet-stream",
        sizeBytes: entry.sizeBytes ?? 0,
        ...(entry.kind === "page" ? { htmlRender: true } : {}),
      },
      { ...entry, sourceDeleted: deletedThreads.has(entry.threadId) },
    );
    requestWorkspaceFocus({ area: "panel" });
  };
  const focusPanel = () => lastingControl()?.focus({ preventScroll: true });
  const attachGrid = (element: HTMLDivElement) => {
    grid.current = element;
    return () => {
      grid.current = null;
      if (element.contains(element.ownerDocument.activeElement)) focusPanel();
    };
  };
  const askToDelete = (chosen: ReadonlyArray<ThreadAttachmentEntry>) => {
    if (!canDelete || !isReady || chosen.length === 0) return;
    const request = attachmentDeleteRequest(threadRef, chosen);
    if (request.entries.length > 0) return setDeleting({ request, open: true });
    toastManager.add({
      type: "info",
      title: gt`This file is on your disk. CoCode does not delete it.`,
    });
  };
  const confirmDelete = async ({ entries: chosen }: AttachmentDeleteRequest) => {
    setDeleting((current) => current && { ...current, open: false });
    setPending("delete");
    const finished = await deleteAttachments(environmentId, chosen);
    setPending(null);
    deselect(finished);
  };
  const addToChat = async (chosen = selected) => {
    if (!canAdd || !isReady || chosen.length === 0) return;
    setPending("add");
    focusPanel();
    const result = await onAddToChat(chosen);
    setPending(null);
    if (result !== null) deselect(result.added);
  };

  const leaveSelectMode = () => {
    setSelectedKeys(null);
    focusPanel();
  };
  const handleEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !selecting || event.nativeEvent.isComposing) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    leaveSelectMode();
  };
  const handleGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || activeEntry === undefined) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const next = movedTileIndex(rows, activeIndex, event.key);
    if (next !== null) {
      activate(next);
      const index = attachmentGridRowIndex(rows, next);
      void listRef.current?.scrollIndexIntoView({ index, animated: false });
    } else if (event.key === " ") {
      if (!canSelect) return;
      activate(activeIndex);
      toggle(activeEntry);
    } else if (event.key === "Enter") {
      open(activeEntry);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      askToDelete(selected.length > 0 ? selected : [activeEntry]);
    } else return;
    event.preventDefault();
  };
  const measureGrid = (element: HTMLDivElement) => {
    const fit = (width: number) =>
      setPanelColumns(
        Math.max(PHONE_COLUMNS, Math.floor((width + TILE_GAP) / (TILE_MIN_WIDTH + TILE_GAP))),
      );
    fit(element.clientWidth);
    return observeResize(element, ([entry]) => entry && fit(entry.contentRect.width));
  };

  const renderTile = (index: number) => {
    const entry = entries[index];
    const text = texts[index];
    return entry && text ? (
      <ThreadAttachmentTile
        key={entry.key}
        id={tileId(index)}
        environmentId={environmentId}
        entry={entry}
        text={text}
        viewMode={viewMode}
        onAdd={canAdd && isReady ? () => void addToChat([entry]) : undefined}
        onShow={!deletedThreads.has(entry.threadId) ? () => props.onShowInChat(entry) : undefined}
        onOpenThread={
          entry.threadId !== threadId && !deletedThreads.has(entry.threadId)
            ? () => props.onOpenThread(entry.threadId)
            : undefined
        }
        onDownload={() => void download(environmentId, [entry])}
        onDelete={
          canDelete && isReady && canDeleteThreadAttachment(entry)
            ? () => askToDelete([entry])
            : undefined
        }
        onSelect={canSelect ? () => toggle(entry) : undefined}
        position={index + 1}
        total={list?.total ?? entries.length}
        active={index === activeIndex}
        selected={selectedKeys?.has(entry.key) === true}
        selecting={selecting}
        connected={connected}
        onPick={() => {
          activate(index);
          if (selecting) toggle(entry);
          else open(entry);
        }}
      />
    ) : null;
  };
  const gridStyle = { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` };

  const retry = (
    <Button size="sm" variant="outline" onClick={query.refresh}>
      <T>Retry</T>
    </Button>
  );
  const body = isUnknown ? (
    <div
      role="status"
      aria-label={gt`Loading attachments`}
      className="grid content-start gap-2 p-2.5"
      style={gridStyle}
    >
      {PLACEHOLDERS.map((index) => (
        <span key={index} className="aspect-4/3 rounded-lg bg-muted/50" />
      ))}
    </div>
  ) : list === null ? (
    connected ? (
      <PanelMessage title={gt`Could not load attachments`} action={retry} />
    ) : (
      <PanelMessage title={gt`You are offline`} />
    )
  ) : list.total === 0 ? (
    isFiltered ? (
      <PanelMessage
        title={gt`Nothing matches these filters`}
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setKind(null);
              setSearch("");
              setMaker(null);
              setMakerThreadId(null);
              focusPanel();
            }}
          >
            <T>Clear filters</T>
          </Button>
        }
      />
    ) : (
      <PanelMessage
        title={gt`No attachments yet`}
        description={gt`Files you attach and screenshots your agents take show up here.`}
      />
    )
  ) : (
    <div
      ref={attachGrid}
      data-workspace-focus-default
      role="listbox"
      tabIndex={0}
      aria-label={gt`Attachments`}
      aria-multiselectable
      aria-busy={!isCurrent}
      aria-activedescendant={activeRow < 0 ? undefined : tileId(activeIndex)}
      className={cn(
        "group/attachments flex min-h-0 flex-1 flex-col outline-none",
        !isCurrent && "opacity-60",
      )}
      onFocus={() => {
        if (activeKey === null) activate(0);
      }}
      onKeyDown={handleGridKey}
    >
      <LegendList
        key={JSON.stringify([scope, kind, makerThreadId, maker, viewMode])}
        ref={listRef}
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={renderTile}
        estimatedItemSize={viewMode === "list" ? 52 : 136}
        recycleItems={false}
        {...(activeRow < 0 ? {} : { alwaysRender: { indices: [activeRow] } })}
        onEndReached={isCurrent ? () => threadAttachments.loadMore(registry, target) : null}
        tabIndex={-1}
        onFocus={(event) => {
          if (event.target === event.currentTarget) grid.current?.focus({ preventScroll: true });
        }}
        className="min-h-0 flex-1 overflow-x-hidden overscroll-y-contain px-2.5"
        renderItem={({ item: row }) =>
          row.kind === "day" ? (
            <div aria-hidden className="pt-2 pb-1.5 text-xs text-muted-foreground">
              {row.day}
            </div>
          ) : (
            <div role="group" aria-label={row.day} className="grid gap-2 pb-2.5" style={gridStyle}>
              {Array.from({ length: row.length }, (_, offset) => renderTile(row.start + offset))}
            </div>
          )
        }
      />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" onKeyDown={handleEscape}>
      <div className="flex shrink-0 flex-col gap-1.5 px-2.5 pt-2 pb-1">
        <div className="flex items-center gap-1.5">
          <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <Input
              type="search"
              size="compact"
              aria-label={gt`Search attachments`}
              placeholder={gt`Search attachments`}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
          </div>
          {search ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Clear search`}
              onClick={() => setSearch("")}
            >
              <XIcon />
            </Button>
          ) : null}
          <ToggleGroup
            aria-label={gt`View`}
            value={[viewMode]}
            onValueChange={([value]) => {
              if (value === "list" || value === "grid") setViewMode(value);
            }}
          >
            <Toggle value="grid" aria-label={gt`Grid`}>
              <LayoutGridIcon className="size-3.5" />
            </Toggle>
            <Toggle value="list" aria-label={gt`List`}>
              <ListIcon className="size-3.5" />
            </Toggle>
          </ToggleGroup>
        </div>
        <ToggleGroup
          aria-label={gt`Attachment creator`}
          value={[maker ?? "all"]}
          onValueChange={([value]) => {
            if (value === "user" || value === "agent" || value === "all") {
              setMaker(value === "all" ? null : value);
              setActiveKey(null);
            }
          }}
        >
          <Toggle value="all">
            <T>All</T>
          </Toggle>
          <Toggle value="user">
            <T>You</T>
          </Toggle>
          <Toggle value="agent">
            <T>Agents</T>
          </Toggle>
        </ToggleGroup>
        <div className="flex flex-wrap items-center gap-1.5">
          <ToggleGroup
            ref={scopeToggles}
            aria-label={gt`Threads to list`}
            value={[scope]}
            onValueChange={([value]) => {
              if (value !== "thread" && value !== "tree") return;
              setScope(value);
              setActiveKey(null);
            }}
          >
            <Toggle value="thread">
              <T>This thread</T>
            </Toggle>
            <Toggle value="tree">
              <T>All linked</T>
            </Toggle>
          </ToggleGroup>
          <div className="ms-auto flex min-w-0 items-center gap-1.5">
            {scope === "tree" && makers.length > 0 ? (
              <Select
                value={makerThreadId ?? EVERYONE}
                onValueChange={(value) => {
                  setMakerThreadId(
                    makers.find((maker) => maker.threadId === value)?.threadId ?? null,
                  );
                  setActiveKey(null);
                }}
              >
                <SelectTrigger
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Made by`}
                  className="min-w-0 max-w-40"
                >
                  <SelectValue>
                    {(makerThreadId && titles.get(makerThreadId)) ||
                      gt({ context: "attachments by any maker" })`Everyone`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false} matchTriggerWidth={false} align="end">
                  <SelectItem value={EVERYONE}>
                    <T context="attachments by any maker">Everyone</T>
                  </SelectItem>
                  {makers.map((maker) => (
                    <SelectItem key={maker.threadId} value={maker.threadId}>
                      <span className="block max-w-60 truncate" dir={textDirection(maker.title)}>
                        {maker.title}
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            {canSelect ? (
              <Button
                size="xs"
                variant="outline"
                disabled={entries.length === 0}
                onClick={() =>
                  setSelectedKeys(new Set(selecting ? entries.map((entry) => entry.key) : []))
                }
              >
                {selecting ? <T>Select all</T> : <T>Select</T>}
              </Button>
            ) : null}
          </div>
        </div>
        <ToggleGroup
          aria-label={gt`Kinds to list`}
          className="flex-wrap"
          value={[kind ?? "all"]}
          onValueChange={([value]) => {
            const chosen = KINDS.find((option) => option.value === value)?.value;
            if (chosen === undefined) return;
            setKind(chosen === "all" ? null : chosen);
            setActiveKey(null);
          }}
        >
          {KINDS.map(({ value, label }) => (
            <Toggle key={value} value={value}>
              {m(label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <div ref={measureGrid} className="h-0 shrink-0 mx-2.5" />
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      {list && list.remoteTasks.length > 0 ? (
        <div className="flex max-h-40 shrink-0 flex-col gap-1.5 overflow-y-auto px-2.5 py-2">
          {list.remoteTasks.map((task) => (
            <RemoteTaskRow
              key={`${task.environmentId}:${task.threadId}`}
              threadRef={threadRef}
              task={task}
              disabled={!isCurrent}
            />
          ))}
        </div>
      ) : null}
      {list ? (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-end gap-1.5 border-t px-2.5 py-1.5 text-xs text-muted-foreground">
          <span
            className={cn("min-w-0 flex-auto truncate", !isCurrent && "opacity-60")}
            role="status"
          >
            {!connected ? (
              <T>You are offline</T>
            ) : query.error !== null ? (
              <T>Could not load attachments</T>
            ) : selecting ? (
              <span className="font-medium text-foreground tabular-nums">
                {gt`${{ count: selected.length }} selected`}
              </span>
            ) : isUnknown ? null : (
              <AttachmentsSummary list={list} />
            )}
          </span>
          {connected && query.error !== null ? retry : null}
          {selecting ? (
            <>
              <Button size="sm" variant="ghost" onClick={leaveSelectMode}>
                <T>Cancel</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!connected || !isReady || !selected.length}
                onClick={() => {
                  setPending("download");
                  void download(environmentId, selected).finally(() => setPending(null));
                }}
              >
                <DownloadIcon aria-hidden />
                <T>Download</T>
              </Button>
              {canOperate ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canDelete || !isReady || selected.length === 0}
                  onClick={() => askToDelete(selected)}
                >
                  <Trash2Icon aria-hidden />
                  <T>Delete</T>
                </Button>
              ) : null}
              {onAddToChat ? (
                <Button
                  size="sm"
                  disabled={!canAdd || !isReady || selected.length === 0}
                  onClick={() => void addToChat()}
                >
                  <MessageSquarePlusIcon aria-hidden />
                  {pending === "add" ? <T>Adding…</T> : <T>Add to chat</T>}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      {deleting ? (
        <DeleteAttachmentsDialog
          request={deleting.request}
          open={deleting.open}
          finalFocus={lastingControl}
          onClose={() => setDeleting({ ...deleting, open: false })}
          onConfirm={() => void confirmDelete(deleting.request)}
        />
      ) : null}
    </div>
  );
}
