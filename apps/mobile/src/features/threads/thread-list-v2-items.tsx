import { formatModelSlugName } from "@cocode/shared/model";
import type { ThreadGroupRow } from "@cocode/client-runtime/state/thread-groups";
import { useAtomValue } from "@effect/atom-react";
import * as Dialog from "../../components/ui/Dialog";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_V2_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_DIVIDERS,
  THREAD_LIST_V2_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME,
  selectedThreadRowColors,
  getThreadListV2NewBranchMenuTitle,
  getThreadListV2RowAppearance,
} from "./thread-list-v2-row-appearance";
import { RowPressable } from "../../components/ui/RowPressable";
import { ROW_MIN_HEIGHT } from "../../components/ui/listMetrics";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { staleThreadRowEnvironmentIdsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import type { ThreadMoveDestination } from "./threadOrder";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@cocode/client-runtime/state/shell";
import type { EnvironmentThreadSearchMatch } from "@cocode/client-runtime/state/thread-search";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
  workingDurationShownMs,
} from "@cocode/client-runtime/state/models";
import { groupIconFallbacks } from "@cocode/client-runtime/state/project-grouping";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type EnvironmentMachineKind,
} from "@cocode/contracts";
import { toServerClock } from "@cocode/client-runtime/clock";
import type { SnoozePresetSetting } from "@cocode/contracts/settings";
import { canSnooze } from "@cocode/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@cocode/client-runtime/thread-reference";
import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import { memo, useCallback, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  Text as RNText,
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type TextLayoutEvent,
} from "react-native";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { ProviderInstanceIcon, providerInstanceNameLabel } from "../../components/ProviderIcon";
import { useNowAfter } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  pendingDraftBranchNeedsRefs,
  resolvePendingDraftBranch,
} from "../../state/pending-new-tasks-model";
import { useBranches } from "../../state/queries";
import { useNewTaskProjectDefaults } from "./use-new-task-project-defaults";
import {
  resolveThreadPrBadgeAction,
  type ThreadPrPresentation,
} from "../../state/thread-pr-presentation";
import { useThreadPr } from "../../state/use-thread-pr";
import { useSwipeRowDormant } from "../home/swipe-row-activation";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import type { HomeProjectScope } from "../home/homeThreadList";
import { buildThreadTitleRegenerationMenuItems } from "./thread-title-regeneration-menu";
import { canTurnThreadIntoProject, turnThreadIntoProject } from "./turnThreadIntoProject";
import { threadCanArchive } from "../home/threadArchive";
import { useCanShareWithGuest } from "./useCanShareWithGuest";
import { useCanMoveThreadWorkspace } from "./useThreadWorkspace";
import { threadCanStartHandoff } from "@cocode/client-runtime/state/peerLinks";
import { useCanMoveThreads } from "../../state/threadHandoff";
import {
  threadListV2ShowMoreAccessibilityLabel,
  resolveThreadListV2SnoozeGateExpiryMs,
  resolveThreadListV2SnoozeMenuSelection,
  resolveThreadListV2SnoozePresets,
  threadHasUnseenCompletion,
  resolveThreadListV2RowStatus,
  resolveThreadListV2Status,
  resolveThreadListV2SwipeActions,
  layoutThreadListV2RowMenuActions,
  threadListV2RowAccessibilityLabel,
  type ProjectFolderDot,
  type ThreadListV2ProjectFolderListItem,
  type ThreadListV2ProjectFolderMoreListItem,
  type ThreadListV2Status,
  type ThreadListV2Variant,
} from "./threadListV2";
import { QueuedMessageIcon } from "./queued-message-icon";
import { shouldRecedeThreadRow } from "./thread-row-emphasis";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import {
  ThreadHostPressureIcon,
  showThreadHostPressureNote,
  useThreadHostPressureNote,
} from "./ThreadHostPressureIcon";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";
import {
  resolveSidebarRowLines,
  type SidebarRowLayout,
  type SidebarRowToken,
} from "@cocode/client-runtime/thread-row-layout";

interface StatusLabel {
  readonly label: string | null;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}
const STATUS_LABEL_BY_STATUS: Partial<Record<ThreadListV2Status, StatusLabel>> = {
  connecting: {
    label: "Connecting",
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  reconnecting: {
    label: "Reconnecting",
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  offline: {
    label: "Offline",
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  approval: {
    label: "Approval",
    icon: "exclamationmark.shield",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
  input: {
    label: "Input",
    icon: "questionmark.bubble",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  request: {
    label: "Request",
    icon: "person.crop.circle",
    className: "text-adaptive-fuchsia-600-300",
    iconTintClassName: "accent-adaptive-fuchsia-600-300",
  },
  working: {
    label: null,
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
  },
  waiting: {
    label: null,
    icon: "circle.dashed.inset.filled",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  failed: {
    label: "Failed",
    icon: "exclamationmark.circle",
    className: "text-danger-foreground",
    iconTintClassName: "accent-danger-foreground",
  },
  limited: {
    label: "Limited",
    icon: "exclamationmark.circle",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
};
const SYNC_DIMMED_STYLE = { opacity: 0.76 } as const;
const DONE_STATUS_LABEL: StatusLabel = {
  label: "Done",
  icon: "checkmark.circle",
  className: "text-adaptive-emerald-700-300",
  iconTintClassName: "accent-adaptive-emerald-700-300",
};

// DM Sans has no tabular figures, so a ticking timer in it reflows the row every second.
const TABULAR_DURATION_STYLE = {
  fontFamily: Platform.OS === "ios" ? "System" : "sans-serif",
  fontWeight: "700",
  fontVariant: ["tabular-nums"],
} as const;

function ThreadListV2Duration(props: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
  readonly leadingSpace: boolean;
}) {
  const startedAtMs = Date.parse(props.startedAt ?? "");
  const active = Number.isFinite(startedAtMs);
  const shownMs = useVisibleSecondClock(active, (nowMs) =>
    active ? workingDurationShownMs(toServerClock(props.environmentId, nowMs) - startedAtMs) : 0,
  );
  if (!active) return null;
  return (
    <>
      {props.leadingSpace ? " " : null}
      <RNText style={TABULAR_DURATION_STYLE}>{formatWorkingDurationLabel(shownMs)}</RNText>
    </>
  );
}

/** The status a row with `status` shows, or undefined when it shows none. */
export function threadRowStatusLabel(
  status: ThreadListV2Status,
  options: { readonly goalActive: boolean; readonly unread: boolean },
): StatusLabel | undefined {
  const label = STATUS_LABEL_BY_STATUS[status];
  if (label && status === "working" && options.goalActive) {
    return { ...label, label: "Goal" };
  }
  return label ?? (options.unread ? DONE_STATUS_LABEL : undefined);
}

export type ThreadRowStatusValue =
  | { readonly kind: "woke"; readonly onDismiss: () => void }
  | {
      readonly kind: "run";
      readonly label: StatusLabel;
      /** When the timer after the label started, or null for no timer. */
      readonly timerStartedAt: string | null;
    };

/** A thread row's run status, shared by the thread list and the Thread rows preview. */
export function ThreadRowStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  readonly value: ThreadRowStatusValue;
}) {
  const { selected, value } = props;
  if (value.kind === "woke") {
    return (
      <Pressable
        className="-m-2.5 flex-row items-center gap-1 p-2.5"
        accessibilityRole="button"
        accessibilityLabel="Dismiss Woke notification"
        onPress={value.onDismiss}
        onLongPress={() => undefined}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <SymbolView
          name="bell.badge"
          size={13}
          tintColorClassName={
            selected ? selectedThreadRowColors.iconTintClassName : "accent-warning-foreground"
          }
          type="monochrome"
          weight="semibold"
        />
        <Text
          className={cn(
            "text-xs font-cocode-bold",
            selected ? selectedThreadRowColors.foregroundClassName : "text-warning-foreground",
          )}
        >
          Woke
        </Text>
      </Pressable>
    );
  }
  const { label } = value;
  return (
    <View className="flex-row items-center gap-1">
      <SymbolView
        name={label.icon}
        size={13}
        tintColorClassName={
          selected ? selectedThreadRowColors.iconTintClassName : label.iconTintClassName
        }
        type="monochrome"
        weight="semibold"
      />
      <Text
        className={cn(
          "text-xs font-cocode-bold",
          selected ? selectedThreadRowColors.foregroundClassName : label.className,
        )}
      >
        {label.label}
        {value.timerStartedAt === null ? null : (
          <ThreadListV2Duration
            environmentId={props.environmentId}
            startedAt={value.timerStartedAt}
            leadingSpace={label.label !== null}
          />
        )}
      </Text>
    </View>
  );
}

const CARD_MENU_ACTIONS: MenuAction[] = [
  { id: "settle", title: "Settle", image: "checkmark" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const SLIM_MENU_ACTIONS: MenuAction[] = [
  { id: "unsettle", title: "Un-settle", image: "arrow.uturn.backward" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const SNOOZED_MENU_ACTIONS: MenuAction[] = [
  { id: "unsnooze", title: "Wake thread", image: "clock" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const LEGACY_MENU_ACTIONS: MenuAction[] = [
  { id: "archive", title: "Archive", image: "archivebox" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

function ThreadListV2Section(props: {
  readonly label: string;
  readonly pane?: "screen" | "sidebar";
  readonly tone?: "default" | "snoozed";
  readonly disclosure?: {
    readonly expanded: boolean;
    readonly disabled?: boolean;
    readonly onToggle: () => void;
    readonly accessibilityLabel: string;
    readonly accessibilityHint: string;
  };
}) {
  const snoozed = props.tone === "snoozed";
  const sidebarPane = props.pane === "sidebar";
  const className = cn(
    "mb-1.5 mt-4 flex-row items-center gap-2.5",
    props.pane === "sidebar" ? "px-3" : "px-5",
  );
  const content = (
    <>
      <Text
        className={cn(
          "text-xs font-cocode-medium",
          sidebarPane
            ? "text-drawer-foreground-muted"
            : snoozed
              ? "text-foreground-secondary"
              : "text-foreground-tertiary",
        )}
      >
        {props.label}
      </Text>
      <View
        className={cn(
          "h-px flex-1",
          snoozed ? "bg-primary/20" : sidebarPane ? "bg-drawer-border" : "bg-border",
        )}
      />
      {props.disclosure ? (
        <SymbolView
          name="chevron.down"
          size={10}
          tintColorClassName={
            sidebarPane
              ? "accent-drawer-foreground-muted"
              : snoozed
                ? "accent-icon-muted"
                : "accent-foreground-muted"
          }
          type="monochrome"
          style={{ transform: [{ rotate: props.disclosure.expanded ? "180deg" : "0deg" }] }}
        />
      ) : null}
    </>
  );

  return props.disclosure ? (
    <Pressable
      accessibilityHint={props.disclosure.accessibilityHint}
      accessibilityLabel={props.disclosure.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{
        disabled: props.disclosure.disabled,
        expanded: props.disclosure.expanded,
      }}
      className={className}
      disabled={props.disclosure.disabled}
      onPress={props.disclosure.onToggle}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {content}
    </Pressable>
  ) : (
    <View className={className}>{content}</View>
  );
}

const ThreadListV2SectionDivider = memo(function ThreadListV2SectionDivider(props: {
  readonly label: string;
  readonly pane?: "screen" | "sidebar";
}) {
  return <ThreadListV2Section {...props} />;
});

type ThreadListV2ShelfHeaderProps = {
  readonly count: number;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
};

const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle", "snooze", "unsettle", "unsnooze"]);

const SHELF_LABEL = { working: "Working", snoozed: "Snoozed", settled: "Settled" } as const;

function ThreadListV2ShelfHeader(
  props: ThreadListV2ShelfHeaderProps & { readonly kind: keyof typeof SHELF_LABEL },
) {
  const label = SHELF_LABEL[props.kind];
  return (
    <ThreadListV2Section
      label={props.expanded ? label : `${label} (${props.count})`}
      pane={props.pane}
      tone={props.kind === "snoozed" ? "snoozed" : "default"}
      disclosure={{
        expanded: props.expanded,
        disabled: props.disabled,
        onToggle: props.onToggle,
        accessibilityLabel: `${props.count} ${props.kind} ${props.count === 1 ? "thread" : "threads"}`,
        accessibilityHint: `${props.expanded ? "Collapses" : "Expands"} the ${props.kind} threads.`,
      }}
    />
  );
}

export const ThreadListV2WorkingShelfHeader = memo(function ThreadListV2WorkingShelfHeader(
  props: ThreadListV2ShelfHeaderProps,
) {
  return <ThreadListV2ShelfHeader {...props} kind="working" />;
});

export const ThreadListV2SnoozedShelfHeader = memo(function ThreadListV2SnoozedShelfHeader(
  props: ThreadListV2ShelfHeaderProps,
) {
  return <ThreadListV2ShelfHeader {...props} kind="snoozed" />;
});

export const ThreadListV2SettledShelfHeader = memo(function ThreadListV2SettledShelfHeader(
  props: ThreadListV2ShelfHeaderProps,
) {
  return <ThreadListV2ShelfHeader {...props} kind="settled" />;
});

const PROJECT_FOLDER_STATUS: Record<ProjectFolderDot, { label: string; dotClassName: string }> = {
  attention: { label: "needs you", dotClassName: "bg-warning-foreground" },
  failed: { label: "failed", dotClassName: "bg-danger-foreground" },
  unread: { label: "done", dotClassName: "bg-adaptive-emerald-600-400" },
  working: { label: "working", dotClassName: "bg-adaptive-sky-600-400" },
};

const PROJECT_FOLDER_CONTROL_SIZE = Platform.OS === "android" ? 48 : ROW_MIN_HEIGHT.control;

export function renderThreadListV2ProjectFolderRow(input: {
  readonly item: ThreadListV2ProjectFolderListItem | ThreadListV2ProjectFolderMoreListItem;
  readonly scopeByKey: ReadonlyMap<string, HomeProjectScope>;
  readonly resolveNewThreadProject: (scope: HomeProjectScope) => EnvironmentProject | undefined;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onToggle: (folderKey: string) => void;
  readonly onToggleShowAll: (folderKey: string) => void;
  readonly pane: "screen" | "sidebar";
}) {
  const { item, onToggle, onToggleShowAll, onNewThreadInProject } = input;
  const sidebar = input.pane === "sidebar";
  const mutedText = sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  if (item.type === "v2-project-folder-more") {
    const showLess = item.hiddenCount === 0;
    const label = showLess ? "Show less" : `Show ${item.hiddenCount} more`;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => onToggleShowAll(item.folderKey)}
        className={cn(
          "flex-row items-center gap-2",
          sidebar
            ? THREAD_LIST_V2_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME
            : THREAD_LIST_V2_FOLDER_ROW_CONTENT_CLASS_NAME,
        )}
        style={({ pressed }) => ({
          minHeight: PROJECT_FOLDER_CONTROL_SIZE,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <SymbolView
          name={showLess ? "chevron.up" : "chevron.down"}
          size={13}
          tintColorClassName={mutedTint}
          type="monochrome"
        />
        <Text className={cn("text-sm", mutedText)}>{label}</Text>
      </Pressable>
    );
  }
  const scope = input.scopeByKey.get(item.folderKey);
  if (scope === undefined) return null;
  const project = scope.representative;
  const targetProject = input.resolveNewThreadProject(scope);
  const status = item.dot === null ? null : PROJECT_FOLDER_STATUS[item.dot];
  return (
    <View className={cn("mt-2 flex-row items-center", sidebar ? "pl-3 pr-1" : "pl-5 pr-3")}>
      <Pressable
        accessibilityLabel={status === null ? scope.title : `${scope.title}, ${status.label}`}
        accessibilityRole="button"
        accessibilityState={{ disabled: item.disabled, expanded: !item.collapsed }}
        className="flex-1 flex-row items-center gap-2 pr-2"
        disabled={item.disabled}
        onPress={() => onToggle(item.folderKey)}
        style={({ pressed }) => ({
          minHeight: PROJECT_FOLDER_CONTROL_SIZE,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <ProjectFavicon
          environmentId={project.environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          fallbackProjects={groupIconFallbacks(scope.projects, project)}
          size={20}
        />
        <Text
          className={cn(
            "min-w-0 flex-1 text-base font-cocode-medium",
            sidebar ? "text-drawer-foreground" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {scope.title}
        </Text>
        {status !== null ? (
          <View className={cn("h-1.5 w-1.5 rounded-full", status.dotClassName)} />
        ) : null}
        {item.collapsed && item.hiddenCount > 0 ? (
          <Text className={cn("text-xs tabular-nums", mutedText)}>{item.hiddenCount}</Text>
        ) : null}
        <SymbolView
          name={item.collapsed ? "chevron.right" : "chevron.down"}
          size={12}
          tintColorClassName={mutedTint}
          type="monochrome"
        />
      </Pressable>
      {targetProject !== undefined ? (
        <Pressable
          accessibilityLabel={`New thread in ${scope.title}`}
          accessibilityRole="button"
          className="items-center justify-center"
          onPress={() => onNewThreadInProject(targetProject)}
          style={({ pressed }) => ({
            width: PROJECT_FOLDER_CONTROL_SIZE,
            height: PROJECT_FOLDER_CONTROL_SIZE,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <SymbolView name="plus" size={14} tintColorClassName={mutedTint} type="monochrome" />
        </Pressable>
      ) : null}
    </View>
  );
}

export const ThreadListV2ShowMoreRow = memo(function ThreadListV2ShowMoreRow(props: {
  readonly pane?: "screen" | "sidebar";
  readonly hiddenCount: number;
  /** Older settled threads are loading, or their last read failed. */
  readonly state?: "loading" | "failed";
  readonly onPress: () => void;
}) {
  const label =
    props.state === "loading"
      ? "Loading"
      : props.state === "failed"
        ? "Could not load older threads. Retry"
        : `Show more (${props.hiddenCount} settled hidden)`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.state === undefined
          ? threadListV2ShowMoreAccessibilityLabel(props.hiddenCount)
          : label
      }
      disabled={props.state === "loading"}
      onPress={props.onPress}
      className="mx-4 mt-2 items-center rounded-lg border border-dashed border-border py-2.5"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text
        className={
          props.pane === "sidebar"
            ? "text-xs font-cocode-medium text-drawer-foreground-muted"
            : "text-xs font-cocode-medium text-foreground-muted"
        }
      >
        {label}
      </Text>
    </Pressable>
  );
});

const PENDING_TASK_MENU_ACTIONS: MenuAction[] = [
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const DRAFT_TASK_MENU_ACTIONS: MenuAction[] = [
  { id: "delete", title: "Discard", image: "trash", attributes: { destructive: true } },
];

export const ThreadListV2PendingRow = memo(function ThreadListV2PendingRow(props: {
  readonly pendingTask: PendingNewTask;
  readonly selected?: boolean;
  readonly project: EnvironmentProject | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly pane?: "screen" | "sidebar";
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider?: boolean;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly fullSwipeWidth?: number;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { pendingTask, onSelectPendingTask, onDeletePendingTask } = props;
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const metadataTypography = useScaledTextRole("label");
  const projectIconSize = titleTypography.fontSize * 1.25 * fontScale;
  const machineIconSize = metadataTypography.fontSize * fontScale;
  const titleLineHeight = titleTypography.lineHeight * fontScale;
  const dormant = useSwipeRowDormant(props.activationKey);
  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected ?? false;
  const rowAppearance = getThreadListV2RowAppearance(theme, sidebarPane, selected);
  const isDraft = pendingTask.kind === "draft";
  const deleteLabel = isDraft ? "Discard" : "Delete";
  const handleDelete = useCallback(
    () => onDeletePendingTask(pendingTask),
    [onDeletePendingTask, pendingTask],
  );
  const deleteAction = useMemo(
    () => ({
      accessibilityLabel: `${deleteLabel} ${pendingTask.title}`,
      destructive: true,
      icon: "trash" as const,
      label: deleteLabel,
      onPress: handleDelete,
    }),
    [deleteLabel, handleDelete, pendingTask.title],
  );
  const projectCwd = props.project?.workspaceRoot || null;
  // Drafts only; the reads are shared per-project atoms, and queued rows skip them.
  const projectDefaults = useNewTaskProjectDefaults(isDraft ? props.project : null);
  const draftDefaults = {
    canChooseWorkspace: !projectDefaults.isScratch,
    defaultMode: projectDefaults.defaultWorkspaceMode,
    defaultModeSettled: projectDefaults.defaultWorkspaceModeSettled,
  };
  const draftBranchRefs = useBranches({
    environmentId: pendingTask.environmentId,
    cwd:
      isDraft && pendingDraftBranchNeedsRefs(pendingTask.draft, draftDefaults) ? projectCwd : null,
  });
  const branch = isDraft
    ? resolvePendingDraftBranch({
        draft: pendingTask.draft,
        defaults: draftDefaults,
        isGitRepo: draftBranchRefs.data?.isRepo ?? true,
        branches: draftBranchRefs.data?.refs ?? [],
        projectCwd,
      })
    : pendingTask.branch;

  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (nativeEvent.event === "delete") onDeletePendingTask(pendingTask);
    },
    [onDeletePendingTask, pendingTask],
  );

  const titleTextInset = props.project ? projectIconSize + 8 : 0;
  const rowContent = (
    <>
      <View className="flex-row items-start gap-2">
        {props.project ? (
          <View className="justify-center" style={{ height: titleLineHeight }}>
            <ProjectFavicon
              environmentId={pendingTask.environmentId}
              faviconPath={props.project.faviconPath}
              projectIcon={props.project.projectIcon}
              size={projectIconSize}
              projectTitle={props.project.title}
              workspaceRoot={props.project.workspaceRoot}
            />
          </View>
        ) : null}
        <Text
          className={cn(
            "flex-1 text-base font-cocode-medium",
            selected
              ? selectedThreadRowColors.foregroundClassName
              : rowAppearance.foregroundClassName,
          )}
          numberOfLines={2}
        >
          {pendingTask.title}
        </Text>
        {isDraft ? (
          <View className="flex-row items-center gap-1" style={{ minHeight: titleLineHeight }}>
            <SymbolView
              name="square.and.pencil"
              size={13}
              tintColorClassName={
                selected
                  ? selectedThreadRowColors.iconTintClassName
                  : "accent-adaptive-amber-700-300"
              }
              type="monochrome"
              weight="semibold"
            />
            <Text
              className={cn(
                "text-xs font-cocode-bold",
                selected
                  ? selectedThreadRowColors.foregroundClassName
                  : "text-adaptive-amber-700-300",
              )}
            >
              Draft
            </Text>
          </View>
        ) : null}
      </View>
      {!isDraft ? (
        <View className="mt-1" style={{ paddingLeft: titleTextInset }}>
          <Text
            className={cn(
              "text-xs",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : rowAppearance.tertiaryForegroundClassName,
            )}
          >
            Sends on reconnect
          </Text>
        </View>
      ) : null}
      {branch || props.environmentLabel ? (
        <View className="mt-1 flex-row items-center gap-1" style={{ paddingLeft: titleTextInset }}>
          {props.environmentLabel && props.environmentMachine ? (
            <EnvironmentMachineSymbol
              kind={props.environmentMachine}
              size={machineIconSize}
              tintColorClassName={
                selected
                  ? selectedThreadRowColors.mutedIconTintClassName
                  : rowAppearance.tertiaryIconTintClassName
              }
            />
          ) : null}
          <Text
            className={cn(
              "shrink text-xs text-foreground-muted",
              selected
                ? selectedThreadRowColors.mutedForegroundClassName
                : rowAppearance.mutedForegroundClassName,
            )}
            numberOfLines={1}
          >
            {branch ? (
              <Text
                className={cn(
                  "font-mono text-xs",
                  selected
                    ? selectedThreadRowColors.mutedForegroundClassName
                    : rowAppearance.mutedForegroundClassName,
                )}
              >
                {branch}
              </Text>
            ) : null}
            {branch && props.environmentLabel ? "  ·  " : null}
            {props.environmentLabel ? (
              <Text
                className={cn(
                  "text-xs",
                  selected
                    ? selectedThreadRowColors.mutedForegroundClassName
                    : rowAppearance.tertiaryForegroundClassName,
                )}
              >
                {props.environmentLabel}
              </Text>
            ) : null}
          </Text>
        </View>
      ) : null}
    </>
  );

  return (
    <>
      {props.showPendingDivider ? (
        <ThreadListV2SectionDivider label="Unsent" pane={props.pane} />
      ) : null}
      <ThreadSwipeable
        dormant={dormant}
        threadKey={pendingTask.key}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        containerStyle={rowAppearance.swipeContainerStyle}
        enableTrackpadSwipe
        fullSwipeAction="primary"
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onDelete={handleDelete}
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        primaryAction={deleteAction}
        secondaryAction={null}
        resetKey={pendingTask.key}
        simultaneousWith={props.simultaneousSwipeGesture}
        threadTitle={pendingTask.title}
      >
        {() => (
          <Menu
            actions={isDraft ? DRAFT_TASK_MENU_ACTIONS : PENDING_TASK_MENU_ACTIONS}
            onPressAction={handleMenuAction}
            shouldOpenOnLongPress
          >
            <RowPressable
              accessibilityHint={
                isDraft
                  ? `Opens the draft in the new task composer. Swipe left to ${deleteLabel.toLowerCase()}.`
                  : `Sends when the environment reconnects. Opens the task for editing. Swipe left to ${deleteLabel.toLowerCase()}.`
              }
              accessibilityLabel={pendingTask.title}
              accessibilityRole="button"
              accessibilityState={{ selected: props.selected ?? false }}
              key={pendingTask.key}
              className={rowAppearance.className}
              interactionClassName={rowAppearance.interactionClassName}
              interactionOpacity={rowAppearance.interactionOpacity}
              onPress={() => onSelectPendingTask(pendingTask)}
              style={rowAppearance.cardStyle}
            >
              {sidebarPane ? (
                rowContent
              ) : (
                <View>
                  <View className={THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME}>{rowContent}</View>
                  {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
                    <View className="ml-5 h-px bg-border-subtle" />
                  ) : null}
                </View>
              )}
            </RowPressable>
          </Menu>
        )}
      </ThreadSwipeable>
    </>
  );
});

export const ThreadListV2Row = memo(function ThreadListV2Row(props: {
  readonly outline?: ThreadGroupRow | undefined;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListV2Variant;
  readonly hasQueuedMessages?: boolean;
  readonly snoozed?: boolean;
  readonly pinned?: boolean;
  readonly wokeAt: string | null;
  readonly snoozeWakeLabelText?: string;
  readonly timeLabel: string;
  readonly snoozePresetMinute: string;
  readonly project: EnvironmentProject | null;
  readonly providers: ReadonlyArray<ThreadListProvider> | undefined;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly rowLayout: SidebarRowLayout;
  readonly pane?: "screen" | "sidebar";
  readonly showTrailingDivider?: boolean;
  readonly selected?: boolean;
  readonly selectionMode?: boolean;
  readonly selectionBusy?: boolean;
  readonly multiSelected?: boolean;
  readonly onStartMultiSelect?: ((thread: EnvironmentThreadShell) => void) | undefined;
  readonly onToggleMultiSelect?: (thread: EnvironmentThreadShell) => void;
  readonly fullSwipeWidth?: number;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => void;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => void;
  readonly onSetThreadAutoSettle: (thread: EnvironmentThreadShell, enabled: boolean) => void;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozePresets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly pinningSupported: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly titleRegenerationSupported: boolean;
  readonly reorderSupported?: boolean;
  readonly onMoveThread?: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => void;
  readonly canMoveUp?: boolean;
  readonly canMoveDown?: boolean;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly searchMatch?: EnvironmentThreadSearchMatch;
  readonly searchQuery?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { width: windowWidth } = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const {
    thread,
    variant,
    rowLayout,
    onSelectThread,
    onOpenThreadPullRequests,
    onDeleteThread,
    onRenameThread,
    onRegenerateThreadTitle,
    onNewThreadOnBranch,
    onSettleThread,
    onSnoozeThread,
    onUnsnoozeThread,
    onUnsettleThread,
    onArchiveThread,
    onPinThread,
    onUnpinThread,
    onSetThreadAutoSettle,
    onMoveThread,
    onStartMultiSelect,
    onToggleMultiSelect,
  } = props;
  const selectionMode = props.selectionMode === true;
  const checked = props.multiSelected === true;
  const snoozedRow = props.snoozed === true;
  const pinnedRow = props.pinned === true;
  const inFolder = variant === "folder";
  const dormant = useSwipeRowDormant(props.activationKey);

  const selectThread = () => {
    if (selectionMode) onToggleMultiSelect?.(thread);
    else onSelectThread(thread);
  };
  const providerIconUrl = props.providers?.find(
    (candidate) =>
      candidate.instanceId ===
      (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId),
  )?.iconUrl;

  const providerInstance = props.providerInstance;
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        iconUrl: providerIconUrl,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
      })
    : null;
  const pr = useThreadPr(thread);
  const prBadgeLabel = pr ? resolveThreadPrBadgeAction(pr).accessibilityLabel : null;
  const handleOpenPullRequests = useCallback(() => {
    if (pr) onOpenThreadPullRequests(thread, pr);
  }, [onOpenThreadPullRequests, pr, thread]);

  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected === true;
  const rowAppearance = getThreadListV2RowAppearance(theme, sidebarPane, selected);

  const rawStatus = resolveThreadListV2Status(thread);
  const status = resolveThreadListV2RowStatus(thread);
  const isUnread = status === "ready" && threadHasUnseenCompletion(thread);
  const showsWoke = status === "ready" && props.wokeAt !== null;
  const syncing = useAtomValue(staleThreadRowEnvironmentIdsAtom, (ids) =>
    ids.has(thread.environmentId),
  );
  const statusEntry = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: isUnread && !syncing,
  });
  const statusLabel = statusEntry;
  const recede = shouldRecedeThreadRow({ status, selected });
  const pendingSync = useAtomValue(
    threadEnvironment.pendingSyncAtom(thread.environmentId),
    (threads) => threads.has(thread.id),
  );
  const syncDimmed = syncing && status === "ready" && !pendingSync && !props.hasQueuedMessages;
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const timeLabel = pendingSync
    ? "Waiting to sync"
    : ((variant === "slim" && snoozedRow ? props.snoozeWakeLabelText : undefined) ??
      props.timeLabel);
  const hostPressure = useThreadHostPressureNote(thread.environmentId, thread.id);
  const baseAccessibilityLabel = threadListV2RowAccessibilityLabel({
    title: thread.title,
    variant,
    woke: showsWoke,
    status,
    statusLabel: statusLabel?.label,
    timeLabel,
    providerNameLabel: inFolder ? null : providerNameLabel,
    hasQueuedMessages: props.hasQueuedMessages === true,
    regeneratingTitle: isRegeneratingTitle,
  });
  const threadAccessibilityLabel =
    hostPressure === null
      ? baseAccessibilityLabel
      : `${baseAccessibilityLabel}, ${hostPressure.title}`;
  const rowAccessibilityLabel = props.outline?.heading
    ? `${props.outline.heading}, ${threadAccessibilityLabel}`
    : threadAccessibilityLabel;

  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  const handleAcknowledgeWoke = useCallback(() => {
    if (props.wokeAt === null) return;
    void visitThread({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, visitedAt: props.wokeAt },
    });
  }, [props.wokeAt, thread.environmentId, thread.id, visitThread]);
  // VoiceOver cannot focus buttons inside the accessible row.
  const rowAccessibilityActions = useMemo(
    () => [
      ...(prBadgeLabel ? [{ name: "openPullRequests", label: prBadgeLabel }] : []),
      ...(showsWoke ? [{ name: "dismissWoke", label: "Dismiss Woke notification" }] : []),
      ...(hostPressure ? [{ name: "hostPressure", label: hostPressure.title }] : []),
    ],
    [hostPressure, prBadgeLabel, showsWoke],
  );

  const handleDelete = useCallback(() => onDeleteThread(thread), [onDeleteThread, thread]);
  const handleRename = useCallback(() => onRenameThread(thread), [onRenameThread, thread]);
  const canOperateThread = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  // Until the host answers, only settle, snooze and their undo are offered: they can queue.
  const triageOnly =
    !useEnvironmentScopeDenied(thread.environmentId, AuthOrchestrationOperateScope) &&
    !canOperateThread;
  const canShareWithGuest = useCanShareWithGuest(thread.environmentId);
  const canContinueElsewhere =
    useCanMoveThreads(thread.environmentId) && threadCanStartHandoff(thread.handoff);
  const navigation = useNavigation();
  const handleRegenerateTitle = useCallback(
    () => onRegenerateThreadTitle(thread),
    [onRegenerateThreadTitle, thread],
  );
  const handleSettle = useCallback(() => onSettleThread(thread), [onSettleThread, thread]);
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  // Recycling changes identity without remounting; clear local UI directly because equality may skip the render closure.
  const rowIdentity = `${thread.environmentId}:${thread.id}`;
  const [boundIdentity, setBoundIdentity] = useState(rowIdentity);
  if (boundIdentity !== rowIdentity) {
    setBoundIdentity(rowIdentity);
    setCustomSnoozeOpen(false);
  }
  const handleSnooze = useCallback(
    (snoozedUntil: string) => onSnoozeThread(thread, snoozedUntil),
    [onSnoozeThread, thread],
  );
  const handleUnsnooze = useCallback(() => onUnsnoozeThread(thread), [onUnsnoozeThread, thread]);
  const handleUnsettle = useCallback(() => onUnsettleThread(thread), [onUnsettleThread, thread]);
  const handlePin = useCallback(() => onPinThread(thread), [onPinThread, thread]);
  const handleUnpin = useCallback(() => onUnpinThread(thread), [onUnpinThread, thread]);
  const handleSetAutoSettle = useCallback(
    (enabled: boolean) => onSetThreadAutoSettle(thread, enabled),
    [onSetThreadAutoSettle, thread],
  );
  const handleMoveUp = useCallback(() => onMoveThread?.(thread, "up"), [onMoveThread, thread]);
  const handleMoveDown = useCallback(() => onMoveThread?.(thread, "down"), [onMoveThread, thread]);
  const handleArchive = useCallback(() => onArchiveThread(thread), [onArchiveThread, thread]);

  const canUnsettle = variant === "slim";
  // The gate's only time-dependent edge is the queued-turn grace window, so its
  // expiry is known without a clock: evaluate at the message's own timestamp.
  // A gate held by runtime status has no expiry, and no clock tick opens it.
  const snoozeGateExpiryMs = props.snoozeSupported
    ? resolveThreadListV2SnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
    : null;
  // The window is inclusive, so wake just past it.
  const snoozeGateNowMs = useNowAfter(snoozeGateExpiryMs === null ? null : snoozeGateExpiryMs + 1);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  const swipeActions = resolveThreadListV2SwipeActions({
    variant,
    settlementSupported: props.settlementSupported,
    snoozeSupported: props.snoozeSupported,
    snoozable: canSnooze(thread, { now: snoozeGateNow }),
    snoozed: snoozedRow,
  });
  const snoozePresets = resolveThreadListV2SnoozePresets({
    secondary: swipeActions.secondary,
    now: props.snoozePresetMinute || snoozeGateNow,
    presets: props.snoozePresets,
  });
  const snoozePresetActions = useMemo<MenuAction[]>(
    () => [
      ...snoozePresets.map((preset) => ({
        id: `snooze:${preset.id}`,
        title: preset.label,
        subtitle: preset.whenLabel,
      })),
      { id: "snooze:custom", title: "Custom…" },
    ],
    [snoozePresets],
  );
  const reorderMenuItems = useMemo<MenuAction[]>(
    () =>
      props.reorderSupported === true
        ? [
            { id: "arrange", title: "Arrange threads…", image: "line.3.horizontal" },
            {
              id: "move-up",
              title: "Move up",
              image: "arrow.up",
              attributes: { disabled: props.canMoveUp !== true },
            } satisfies MenuAction,
            {
              id: "move-down",
              title: "Move down",
              image: "arrow.down",
              attributes: { disabled: props.canMoveDown !== true },
            } satisfies MenuAction,
          ]
        : props.pinningSupported
          ? [{ id: "arrange", title: "Arrange threads…", image: "line.3.horizontal" }]
          : [],
    [props.canMoveDown, props.canMoveUp, props.pinningSupported, props.reorderSupported],
  );
  const pinMenuItems = useMemo<MenuAction[]>(
    () =>
      props.pinningSupported
        ? [
            thread.pinnedAt != null
              ? { id: "unpin", title: "Unpin", image: "pin.slash" }
              : { id: "pin", title: "Pin", image: "pin" },
          ]
        : [],
    [props.pinningSupported, thread.pinnedAt],
  );
  const autoSettleMenuItems = useMemo<MenuAction[]>(
    () =>
      props.autoSettleOptOutSupported
        ? [
            {
              id: "auto-settle",
              title: "Auto-settle behavior",
              image: "timer",
              subactions: [
                {
                  id: "auto-settle:enabled",
                  title: "Follow settings",
                  state: thread.autoSettleDisabledAt == null ? "on" : "off",
                },
                {
                  id: "auto-settle:disabled",
                  title: "Never",
                  state: thread.autoSettleDisabledAt == null ? "off" : "on",
                },
              ],
            } satisfies MenuAction,
          ]
        : [],
    [props.autoSettleOptOutSupported, thread.autoSettleDisabledAt],
  );
  const canTurnIntoProject = canTurnThreadIntoProject(thread);
  const canMoveWorkspace = useCanMoveThreadWorkspace(thread);
  const titleMenuItems = useMemo<MenuAction[]>(
    () => [
      { id: "rename", title: "Rename", image: "square.and.pencil" },
      ...buildThreadTitleRegenerationMenuItems({
        supported: props.titleRegenerationSupported,
        isRegenerating: isRegeneratingTitle,
      }),
      ...(thread.latestRun?.completedAt != null && threadCanArchive(thread.runtime)
        ? [{ id: "mark-unread", title: "Mark unread", image: "envelope.badge" }]
        : []),
      ...(canTurnIntoProject
        ? [
            {
              id: "turn-into-project",
              title: "Turn into project",
              image: "folder.badge.plus",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
    ],
    [
      canTurnIntoProject,
      props.titleRegenerationSupported,
      thread.latestRun,
      thread.runtime,
      isRegeneratingTitle,
    ],
  );
  const menuActions = useMemo<MenuAction[]>(() => {
    const nested = Platform.OS === "ios";
    const direct: MenuAction[] = [
      ...(onStartMultiSelect ? [{ id: "select", title: "Select", image: "checkmark.circle" }] : []),
      ...(thread.branch
        ? [
            {
              id: "new-thread-on-branch",
              title: getThreadListV2NewBranchMenuTitle(thread.branch),
              image: "square.and.pencil",
            },
          ]
        : []),
      { id: "copy-thread", title: "Copy thread", image: "text.bubble" },
      { id: "copy-thread-id", title: "Copy thread ID", image: "doc.on.doc" },
      ...(canShareWithGuest
        ? [{ id: "share-guest", title: "Share with guest", image: "person.badge.plus" }]
        : []),
      ...(canMoveWorkspace
        ? [
            {
              id: "move-workspace",
              title: "Move to project…",
              image: "folder",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            },
          ]
        : []),
      ...(canContinueElsewhere
        ? [
            {
              id: "continue-elsewhere",
              title: "Continue on another machine",
              image: "arrow.up.right",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
    ];
    if (snoozedRow) {
      return layoutThreadListV2RowMenuActions({
        nested,
        direct: [...direct, SNOOZED_MENU_ACTIONS[0]!],
        reorder: [],
        pin: [],
        secondary: [
          ...titleMenuItems,
          ...autoSettleMenuItems,
          LEGACY_MENU_ACTIONS[0]!,
          SNOOZED_MENU_ACTIONS[1]!,
        ],
      });
    }
    if (!props.settlementSupported) {
      return layoutThreadListV2RowMenuActions({
        nested,
        direct: [...direct, LEGACY_MENU_ACTIONS[0]!],
        reorder: reorderMenuItems,
        pin: pinMenuItems,
        secondary: [...titleMenuItems, LEGACY_MENU_ACTIONS[1]!],
      });
    }
    if (canUnsettle) {
      return layoutThreadListV2RowMenuActions({
        nested,
        direct: [...direct, SLIM_MENU_ACTIONS[0]!],
        reorder: reorderMenuItems.filter(
          (action) => action.id !== "move-up" && action.id !== "move-down",
        ),
        pin: pinMenuItems,
        secondary: [
          ...titleMenuItems,
          ...autoSettleMenuItems,
          LEGACY_MENU_ACTIONS[0]!,
          SLIM_MENU_ACTIONS[1]!,
        ],
      });
    }
    return layoutThreadListV2RowMenuActions({
      nested,
      direct: [
        ...direct,
        CARD_MENU_ACTIONS[0]!,
        ...(swipeActions.secondary === "snooze"
          ? [{ id: "snooze", title: "Snooze", image: "clock", subactions: snoozePresetActions }]
          : []),
      ],
      reorder: reorderMenuItems,
      pin: pinMenuItems,
      secondary: [
        ...titleMenuItems,
        ...autoSettleMenuItems,
        LEGACY_MENU_ACTIONS[0]!,
        CARD_MENU_ACTIONS[1]!,
      ],
    });
  }, [
    autoSettleMenuItems,
    canMoveWorkspace,
    canShareWithGuest,
    canContinueElsewhere,
    onStartMultiSelect,
    thread.runtime,
    canUnsettle,
    pinMenuItems,
    props.settlementSupported,
    reorderMenuItems,
    snoozePresetActions,
    snoozedRow,
    swipeActions.secondary,
    thread.branch,
    thread.runtime,
    titleMenuItems,
  ]);
  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (nativeEvent.event === "select") {
        onStartMultiSelect?.(thread);
        return;
      }
      if (nativeEvent.event === "new-thread-on-branch") onNewThreadOnBranch(thread);
      if (nativeEvent.event === "settle") handleSettle();
      if (nativeEvent.event === "unsettle") handleUnsettle();
      if (nativeEvent.event === "unsnooze") handleUnsnooze();
      if (nativeEvent.event === "pin") handlePin();
      if (nativeEvent.event === "unpin") handleUnpin();
      if (nativeEvent.event === "auto-settle:enabled") handleSetAutoSettle(true);
      if (nativeEvent.event === "auto-settle:disabled") handleSetAutoSettle(false);
      if (nativeEvent.event === "arrange") appAtomRegistry.set(threadArrangementOpenAtom, true);
      if (nativeEvent.event === "move-up") handleMoveUp();
      if (nativeEvent.event === "move-down") handleMoveDown();
      if (nativeEvent.event === "archive") handleArchive();
      if (nativeEvent.event === "rename") handleRename();
      if (nativeEvent.event === "regenerate-title") handleRegenerateTitle();
      if (nativeEvent.event === "turn-into-project") void turnThreadIntoProject(thread);
      if (nativeEvent.event === "mark-unread") {
        void markThreadUnread({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
      }
      if (nativeEvent.event === "copy-thread") {
        const target = threadChipCopyTarget(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.title,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, "Try copying this thread again.");
        });
      }
      if (nativeEvent.event === "copy-thread-id") {
        copyTextWithHaptic(thread.id, { target: "thread-id" });
      }
      if (nativeEvent.event === "share-guest") {
        navigation.navigate("ThreadGuestShare", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "move-workspace" && canMoveWorkspace) {
        navigation.navigate("ThreadWorkspace", {
          environmentId: thread.environmentId,
          threadId: thread.id,
          mode: "project",
        });
      }
      if (nativeEvent.event === "continue-elsewhere" && canContinueElsewhere) {
        navigation.navigate("ThreadHandoff", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "delete") handleDelete();
      if (nativeEvent.event === "snooze:custom") {
        setCustomSnoozeOpen(true);
        return;
      }
      const snoozeSelection = resolveThreadListV2SnoozeMenuSelection({
        event: nativeEvent.event,
        displayedPresets: snoozePresets,
        now: new Date(),
        presets: props.snoozePresets,
      });
      if (snoozeSelection._tag === "selected") {
        handleSnooze(snoozeSelection.preset.snoozedUntil);
      } else if (snoozeSelection._tag === "expired") {
        Dialog.alert(
          "Could not snooze thread",
          "That snooze time has passed. Choose another time.",
        );
      }
    },
    [
      canMoveWorkspace,
      canContinueElsewhere,
      onNewThreadOnBranch,
      onStartMultiSelect,
      thread,
      navigation,
      handleArchive,
      handleDelete,
      handleRegenerateTitle,
      handleRename,
      handleMoveDown,
      handleMoveUp,
      handlePin,
      handleSettle,
      handleSnooze,
      handleSetAutoSettle,
      handleUnpin,
      handleUnsettle,
      handleUnsnooze,
      markThreadUnread,
      setCustomSnoozeOpen,
      snoozePresets,
      props.snoozePresets,
    ],
  );
  const primaryAction = useMemo(() => {
    if (swipeActions.primary === "archive") {
      return {
        accessibilityLabel: `Archive ${thread.title}`,
        icon: "archivebox" as const,
        label: "Archive",
        onPress: handleArchive,
      };
    }
    if (swipeActions.primary === "unsnooze") {
      return {
        accessibilityLabel: `Wake ${thread.title} now`,
        icon: "clock" as const,
        label: "Wake",
        onPress: handleUnsnooze,
      };
    }
    return swipeActions.primary === "unsettle"
      ? {
          accessibilityLabel: `Un-settle ${thread.title}`,
          icon: "arrow.uturn.backward" as const,
          label: "Un-settle",
          onPress: handleUnsettle,
        }
      : {
          accessibilityLabel: `Settle ${thread.title}`,
          icon: "checkmark" as const,
          label: "Settle",
          onPress: handleSettle,
        };
  }, [
    handleArchive,
    handleSettle,
    handleUnsettle,
    handleUnsnooze,
    swipeActions.primary,
    thread.title,
  ]);
  const secondaryAction = useMemo(
    () =>
      swipeActions.secondary === "snooze"
        ? {
            accessibilityLabel: `Choose when to snooze ${thread.title}`,
            icon: "clock" as const,
            label: "Snooze",
            menu: {
              actions: snoozePresetActions,
              onPressAction: handleMenuAction,
              title: "Snooze until",
            },
            onPress: () => undefined,
          }
        : null,
    [handleMenuAction, snoozePresetActions, swipeActions.secondary, thread.title],
  );
  const canSwipe =
    canOperateThread || (triageOnly && TRIAGE_MENU_ACTION_IDS.has(swipeActions.primary));
  const swipeAccessibilityHint = !canSwipe
    ? "Opens the thread"
    : secondaryAction === null
      ? `Opens the thread. Swipe left to ${primaryAction.label.toLowerCase()}.`
      : `Opens the thread. Swipe left for ${primaryAction.label.toLowerCase()} and snooze actions.`;

  const rowItemContent: ThreadRowItemContent = {
    environmentId: thread.environmentId,
    title: thread.title,
    titleClassName: cn(
      "text-base",
      !recede && "font-cocode-medium",
      selected ? selectedThreadRowColors.foregroundClassName : rowAppearance.foregroundClassName,
      isRegeneratingTitle && "opacity-55",
    ),
    project: props.project,
    branch: thread.branch,
    issues: thread.issues,
    pr,
    pullRequestAction:
      !selectionMode && prBadgeLabel
        ? { label: prBadgeLabel, onPress: handleOpenPullRequests }
        : null,
    environmentLabel: props.environmentLabel,
    environmentMachine: props.environmentMachine,
    agents: providerInstance
      ? {
          instance: providerInstance,
          iconUrl: providerIconUrl,
          nameLabel: props.outline?.differences.model
            ? formatModelSlugName(thread.modelSelection.model)
            : providerNameLabel,
        }
      : null,
    subagents: thread.runningSubagentCount ?? 0,
    timeLabel,
    metrics,
    tone: {
      text: selected
        ? selectedThreadRowColors.mutedForegroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      icon: selected
        ? selectedThreadRowColors.mutedIconTintClassName
        : rowAppearance.tertiaryIconTintClassName,
      mutedIcon: rowAppearance.mutedIconTintClassName,
      time: selected
        ? selectedThreadRowColors.foregroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      providerSurfaceColor: rowAppearance.providerIconSurfaceColor,
    },
  };
  const showsError =
    (rawStatus === "failed" || rawStatus === "limited") && Boolean(thread.runtime?.lastError);
  const statusNode = showsWoke ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      value={{ kind: "woke", onDismiss: handleAcknowledgeWoke }}
    />
  ) : statusEntry ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      value={{
        kind: "run",
        label: statusEntry,
        timerStartedAt:
          status === "working"
            ? resolveThreadWorkingStartedAt(thread)
            : status === "waiting"
              ? (thread.latestRun?.completedAt ?? null)
              : null,
      }}
    />
  ) : undefined;
  const cardContent = (
    <ThreadRowLines
      content={rowItemContent}
      layout={props.outline?.differences.layout ?? rowLayout}
      error={
        showsError
          ? {
              text: thread.runtime?.lastError ?? "",
              className: selected
                ? selectedThreadRowColors.mutedForegroundClassName
                : status === "limited"
                  ? "text-warning-foreground"
                  : "text-danger-foreground",
            }
          : null
      }
      topTrailing={
        <>
          {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
          {pinnedRow ? (
            <SymbolView
              name="pin"
              size={11}
              tintColorClassName={rowAppearance.mutedIconTintClassName}
              type="monochrome"
            />
          ) : null}
          {hostPressure ? (
            <ThreadHostPressureIcon
              note={hostPressure}
              tintColorClassName={
                selected ? selectedThreadRowColors.iconTintClassName : "accent-warning-foreground"
              }
            />
          ) : null}
        </>
      }
      status={statusNode}
      belowTitle={
        props.searchMatch ? (
          <ThreadSearchMatchExcerpt
            sidebar={sidebarPane}
            match={props.searchMatch}
            query={props.searchQuery ?? ""}
            selected={selected}
          />
        ) : null
      }
    />
  );

  const visibleCard = recede ? (
    <View style={{ opacity: 0.55 }}>{cardContent}</View>
  ) : syncDimmed ? (
    <View style={SYNC_DIMMED_STYLE}>{cardContent}</View>
  ) : (
    cardContent
  );
  const fadedCardContent = props.outline ? (
    <View>
      {props.outline.heading ? (
        <Text
          className={cn(
            "mb-2 font-cocode-medium text-sm",
            selected
              ? selectedThreadRowColors.foregroundClassName
              : rowAppearance.foregroundClassName,
          )}
          numberOfLines={1}
        >
          {props.outline.heading}
        </Text>
      ) : null}
      <View className="ml-1 border-l border-border-subtle pl-3">
        {visibleCard}
        {snoozedRow && props.snoozeWakeLabelText ? (
          <Text className={cn("text-xs", rowItemContent.tone.text)}>
            {props.snoozeWakeLabelText}
          </Text>
        ) : null}
      </View>
    </View>
  ) : (
    visibleCard
  );

  const handleRowAccessibilityAction = ({ nativeEvent }: AccessibilityActionEvent) => {
    if (nativeEvent.actionName === "openPullRequests") handleOpenPullRequests();
    if (nativeEvent.actionName === "dismissWoke") handleAcknowledgeWoke();
    if (nativeEvent.actionName === "hostPressure" && hostPressure) {
      showThreadHostPressureNote(hostPressure);
    }
  };
  const checkbox = selectionMode ? (
    <SymbolView
      name={checked ? "checkmark.circle.fill" : "circle"}
      size={22}
      tintColorClassName={checked ? "accent-primary" : "accent-icon-muted"}
    />
  ) : null;
  const card = selectionMode ? (
    <View pointerEvents="none" className="flex-row items-start gap-3">
      {checkbox}
      <View className="min-w-0 flex-1">{fadedCardContent}</View>
    </View>
  ) : (
    fadedCardContent
  );
  const rowContent = (close: () => void) =>
    variant === "card" || props.outline ? (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        className={rowAppearance.className}
        accessibilityHint={
          selectionMode
            ? checked
              ? "Deselects this thread"
              : "Selects this thread"
            : swipeAccessibilityHint
        }
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        disabled={selectionMode && props.selectionBusy}
        accessibilityState={
          selectionMode ? { checked, disabled: props.selectionBusy === true } : { selected }
        }
        accessibilityActions={selectionMode ? undefined : rowAccessibilityActions}
        onAccessibilityAction={selectionMode ? undefined : handleRowAccessibilityAction}
        onPress={() => {
          close();
          selectThread();
        }}
        style={rowAppearance.cardStyle}
      >
        {sidebarPane ? (
          card
        ) : (
          <View>
            <View className={THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME}>{card}</View>
            {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
              <View className="ml-5 h-px bg-border-subtle" />
            ) : null}
          </View>
        )}
      </RowPressable>
    ) : (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        accessibilityHint={
          selectionMode
            ? checked
              ? "Deselects this thread"
              : "Selects this thread"
            : swipeAccessibilityHint
        }
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        disabled={selectionMode && props.selectionBusy}
        accessibilityState={
          selectionMode ? { checked, disabled: props.selectionBusy === true } : { selected }
        }
        accessibilityActions={!selectionMode && inFolder ? rowAccessibilityActions : undefined}
        onAccessibilityAction={
          !selectionMode && inFolder ? handleRowAccessibilityAction : undefined
        }
        className={rowAppearance.className}
        onPress={() => {
          close();
          selectThread();
        }}
        style={rowAppearance.style}
      >
        <View
          style={syncDimmed ? SYNC_DIMMED_STYLE : undefined}
          pointerEvents={selectionMode ? "none" : "auto"}
          className={cn(
            "min-h-11 flex-row items-center gap-2",
            inFolder
              ? cn(
                  "py-1.5",
                  sidebarPane
                    ? THREAD_LIST_V2_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME
                    : THREAD_LIST_V2_FOLDER_ROW_CONTENT_CLASS_NAME,
                )
              : cn(THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME, "py-2", sidebarPane && "px-3"),
          )}
        >
          {checkbox}
          {!inFolder && props.project ? (
            <View className="opacity-40">
              <ProjectFavicon
                environmentId={thread.environmentId}
                faviconPath={props.project.faviconPath}
                projectIcon={props.project.projectIcon}
                size={metrics.projectIconSize}
                projectTitle={props.project.title}
                workspaceRoot={props.project.workspaceRoot}
              />
            </View>
          ) : null}
          <View className="min-w-0 flex-1">
            <Text
              className={cn(
                "text-base",
                inFolder && !recede && "font-cocode-medium",
                selected
                  ? selectedThreadRowColors.foregroundClassName
                  : inFolder
                    ? rowAppearance.foregroundClassName
                    : rowAppearance.mutedForegroundClassName,
                (isRegeneratingTitle || (inFolder && recede)) && "opacity-55",
              )}
              numberOfLines={1}
            >
              {thread.title}
            </Text>
            {!inFolder && providerNameLabel ? (
              <Text
                className={cn(
                  "text-xs",
                  selected
                    ? selectedThreadRowColors.mutedForegroundClassName
                    : rowAppearance.tertiaryForegroundClassName,
                )}
                ellipsizeMode="middle"
                numberOfLines={1}
              >
                {providerNameLabel}
              </Text>
            ) : null}
            {props.searchMatch ? (
              <ThreadSearchMatchExcerpt
                sidebar={sidebarPane}
                match={props.searchMatch}
                query={props.searchQuery ?? ""}
                selected={selected}
              />
            ) : null}
          </View>
          {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
          {inFolder && hostPressure ? (
            <ThreadHostPressureIcon
              note={hostPressure}
              tintColorClassName={
                selected ? selectedThreadRowColors.iconTintClassName : "accent-warning-foreground"
              }
            />
          ) : null}
          {inFolder && statusNode && !pendingSync ? (
            statusNode
          ) : (
            <Text
              className={cn(
                inFolder ? "text-xs tabular-nums" : "font-mono text-sm tabular-nums",
                selected
                  ? selectedThreadRowColors.mutedForegroundClassName
                  : snoozedRow
                    ? rowAppearance.mutedForegroundClassName
                    : rowAppearance.tertiaryForegroundClassName,
              )}
            >
              {timeLabel}
            </Text>
          )}
        </View>
      </RowPressable>
    );

  if (selectionMode || !canSwipe)
    return <View style={rowAppearance.swipeContainerStyle}>{rowContent(() => {})}</View>;

  return (
    <View collapsable={false}>
      {customSnoozeOpen && (
        <CustomSnoozeSheet onClose={() => setCustomSnoozeOpen(false)} onSnooze={handleSnooze} />
      )}
      <ThreadSwipeable
        dormant={dormant}
        threadKey={`${thread.environmentId}:${thread.id}`}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        compactActions={variant !== "card"}
        containerStyle={rowAppearance.swipeContainerStyle}
        enableTrackpadSwipe
        fullSwipeAction="primary"
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onDelete={handleDelete}
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        resetKey={`${thread.environmentId}:${thread.id}:${variant}:${snoozedRow}:${thread.settledAt}:${thread.unsettledAt}:${thread.snoozedUntil}:${thread.pinnedAt}`}
        simultaneousWith={props.simultaneousSwipeGesture}
        threadTitle={thread.title}
      >
        {(close) => (
          <Menu
            accessibilityLabel={rowAccessibilityLabel}
            actions={
              triageOnly
                ? menuActions.filter((action) => TRIAGE_MENU_ACTION_IDS.has(action.id ?? ""))
                : menuActions
            }
            onPressAction={handleMenuAction}
            shouldOpenOnLongPress
          >
            {rowContent(close)}
          </Menu>
        )}
      </ThreadSwipeable>
    </View>
  );
});

export type ThreadRowMetrics = ReturnType<typeof useThreadRowMetrics>;

export function useThreadRowMetrics() {
  const { fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const metadataTypography = useScaledTextRole("label");
  // Android's nonlinear system text scaling can differ from the fontScale estimate.
  const [androidTitleLineHeight, setTitleLineHeight] = useState(
    titleTypography.lineHeight * fontScale,
  );
  const titleLineHeight =
    Platform.OS === "android" ? androidTitleLineHeight : titleTypography.lineHeight * fontScale;
  return {
    titleLineHeight,
    metadataLineHeight: metadataTypography.lineHeight * fontScale,
    projectIconSize: titleTypography.fontSize * 1.25 * fontScale,
    machineIconSize: metadataTypography.fontSize * fontScale,
    onTitleTextLayout:
      Platform.OS === "android"
        ? ({ nativeEvent }: TextLayoutEvent) => {
            const firstLine = nativeEvent.lines[0];
            if (firstLine && Math.abs(firstLine.height - titleLineHeight) > 0.5) {
              setTitleLineHeight(firstLine.height);
            }
          }
        : undefined,
  };
}

/** What a thread row shows for each layout item, so the list and the settings preview match. */
export interface ThreadRowItemContent {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly titleClassName: string;
  readonly project:
    | (Pick<
        ComponentProps<typeof ProjectFavicon>,
        "faviconPath" | "projectIcon" | "workspaceRoot"
      > & {
        readonly title: string;
      })
    | null;
  readonly branch: string | null;
  readonly issues: ReadonlyArray<{ readonly displayKey: string }> | undefined;
  readonly pr: ThreadPrPresentation | null;
  /** Makes the pull request badge a button; the settings preview leaves it inert. */
  readonly pullRequestAction?: { readonly label: string; readonly onPress: () => void } | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind | undefined;
  readonly agents: {
    readonly instance: ThreadRowProviderInstance;
    readonly iconUrl: string | null | undefined;
    readonly nameLabel: string | null;
  } | null;
  /** Subagents the thread is running. */
  readonly subagents: number;
  readonly timeLabel: string;
  readonly metrics: ThreadRowMetrics;
  readonly tone: {
    readonly text: string;
    readonly icon: string;
    readonly mutedIcon: string;
    readonly time: string;
    readonly providerSurfaceColor: string | undefined;
  };
}

/** Null when the thread has nothing to show for the item. */
export function threadRowItemNode(
  token: SidebarRowToken,
  content: ThreadRowItemContent,
): ReactNode {
  const { metrics, tone, project, pr, agents } = content;
  switch (token.id) {
    case "title":
      return (
        <Text
          className={content.titleClassName}
          numberOfLines={token.form === "truncate" ? 1 : 2}
          onTextLayout={metrics.onTitleTextLayout}
        >
          {content.title}
        </Text>
      );
    case "projectIcon":
      return project ? (
        <View className="justify-center" style={{ height: metrics.titleLineHeight }}>
          <ProjectFavicon
            environmentId={content.environmentId}
            faviconPath={project.faviconPath}
            projectIcon={project.projectIcon}
            size={metrics.projectIconSize}
            projectTitle={project.title}
            workspaceRoot={project.workspaceRoot}
          />
        </View>
      ) : null;
    case "projectName":
      return project ? (
        <Text className={cn("text-xs", tone.text)} numberOfLines={1}>
          {project.title}
        </Text>
      ) : null;
    case "environment":
      return content.environmentLabel ? (
        <View className="min-w-0 flex-row items-center gap-1">
          {content.environmentMachine ? (
            <EnvironmentMachineSymbol
              kind={content.environmentMachine}
              size={metrics.machineIconSize}
              tintColorClassName={tone.icon}
            />
          ) : null}
          {/* Icon only needs an icon: a machine of unknown kind shows its name instead. */}
          {token.form === "compact" && content.environmentMachine ? null : (
            <Text className={cn("shrink text-xs", tone.text)} numberOfLines={1}>
              {content.environmentLabel}
            </Text>
          )}
        </View>
      ) : null;
    case "branch":
      return content.branch ? (
        <View className="min-w-0 flex-row items-center gap-1">
          <SymbolView
            name="arrow.triangle.branch"
            size={metrics.machineIconSize}
            tintColorClassName={tone.icon}
          />
          {token.form === "compact" ? null : (
            <Text
              className={cn("shrink text-xs", tone.text)}
              ellipsizeMode="middle"
              numberOfLines={1}
            >
              {content.branch}
            </Text>
          )}
        </View>
      ) : null;
    case "issues":
      return content.issues?.[0] ? (
        <View className="flex-row items-center gap-1">
          <SymbolView name="git.issue" size={12} tintColorClassName={tone.icon} />
          <Text className={cn("font-mono text-xs", tone.text)}>
            {content.issues.length === 1
              ? content.issues[0].displayKey.replace(/^#/, "")
              : content.issues.length}
          </Text>
        </View>
      ) : null;
    case "pullRequest": {
      if (!pr) return null;
      const badge = (
        <>
          <SymbolView
            name={
              pr.kind === "stack"
                ? PullRequestGlyph.stack
                : pr.state === null
                  ? PullRequestGlyph.pullRequest
                  : pullRequestStatus({ state: pr.state, isDraft: pr.isDraft }).icon
            }
            size={12}
            tintColorClassName={
              pr.state === null || pr.isDraft
                ? tone.mutedIcon
                : pr.state === "open"
                  ? "accent-adaptive-emerald-600-400"
                  : pr.state === "closed"
                    ? "accent-adaptive-rose-600-400"
                    : "accent-adaptive-violet-600-400"
            }
          />
          <Text
            accessibilityLabel={pr.accessibilityLabel}
            className={cn("font-mono text-xs", pr.textClassName)}
          >
            {pr.label}
          </Text>
        </>
      );
      return content.pullRequestAction ? (
        <Pressable
          // Padding cancelled by negative margin grows the touch target into
          // the row padding without moving the badge.
          className="-m-2.5 flex-row items-center gap-1 p-2.5"
          accessibilityRole="button"
          accessibilityLabel={content.pullRequestAction.label}
          onPress={content.pullRequestAction.onPress}
          // Handle long-press so opening the iOS row menu cannot also open the PR on release.
          onLongPress={() => undefined}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {badge}
        </Pressable>
      ) : (
        <View className="flex-row items-center gap-1">{badge}</View>
      );
    }
    case "agents":
      return agents ? (
        <View className="flex-row items-center">
          <ProviderInstanceIcon
            iconUrl={agents.iconUrl}
            provider={agents.instance.driverKind}
            size={14}
            displayName={agents.instance.displayName}
            accentColor={agents.instance.accentColor}
            showBadge={agents.instance.showBadge}
            surfaceColor={tone.providerSurfaceColor}
          />
          {agents.nameLabel ? (
            <Text
              className={cn("ml-1.5 text-xs", tone.text)}
              ellipsizeMode="middle"
              numberOfLines={1}
              style={{ maxWidth: 140 }}
            >
              {agents.nameLabel}
            </Text>
          ) : null}
        </View>
      ) : null;
    case "subagents":
      return content.subagents > 0 ? (
        <View className="flex-row items-center gap-1">
          <SymbolView name="person.2" size={12} tintColorClassName={tone.icon} />
          <Text className={cn("font-mono text-xs", tone.text)}>{content.subagents}</Text>
        </View>
      ) : null;
    case "time":
      return content.timeLabel ? (
        <Text className={cn("text-xs tabular-nums", tone.time)}>{content.timeLabel}</Text>
      ) : null;
    case "spacer":
      return <View className="flex-1" />;
    case "terminals":
      return null;
  }
}

const isTextItem = (token: SidebarRowToken) =>
  token.id === "title" ||
  token.id === "projectName" ||
  ((token.id === "branch" || token.id === "environment") && token.form !== "compact");

/** The lines of a thread card, laid out as `layout` says. */
export function ThreadRowLines(props: {
  readonly content: ThreadRowItemContent;
  readonly layout: SidebarRowLayout;
  /** A failed run's error, shown on the line under the title. */
  readonly error?: { readonly text: string; readonly className: string } | null;
  /** The run status. It takes the Time item's place, or ends the top line when Time is hidden. */
  readonly status?: ReactNode;
  readonly topTrailing?: ReactNode;
  readonly belowTitle?: ReactNode;
}) {
  const { content, layout } = props;
  const { metrics } = content;
  const status = props.status ?? null;
  const itemNode = (token: SidebarRowToken) =>
    token.id === "time" && status !== null ? status : threadRowItemNode(token, content);
  const titleLine =
    (["top", "middle", "bottom"] as const).find((line) =>
      layout[line].some((token) => token.id === "title"),
    ) ?? "top";
  // A failed run's error takes the line under the title, as it always has, even when that line
  // would fold. It replaces the line's text items and keeps its badges.
  const errorLine = props.error ? (titleLine === "bottom" ? "middle" : "bottom") : null;
  const resolvedLines = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: errorLine ? [...layout.keepLines, errorLine] : layout.keepLines,
    hasContent: (token) => itemNode(token) !== null,
  });
  // A line with no items still folds, so the error gets an empty one.
  const lines =
    errorLine && resolvedLines[errorLine] === null
      ? { ...resolvedLines, [errorLine]: [] }
      : resolvedLines;
  // A time that ends the top line sits in the trailing slot. Agents from a folded line join
  // after it, so the slot reads the layout, not the resolved line.
  const slotTime = layout.top.at(-1)?.id === "time" ? layout.top.at(-1) : undefined;
  // A hidden time leaves the status in the trailing slot, so a status is never lost.
  const timeShown = (["top", "middle", "bottom"] as const).some((line) =>
    layout[line].some((token) => token.id === "time"),
  );
  const trailing = slotTime ? itemNode(slotTime) : timeShown ? null : status;
  // Lines under the title start where the title text does.
  const titleTextInset = layout[titleLine]
    .slice(
      0,
      layout[titleLine].findIndex((token) => token.id === "title"),
    )
    .some((token) => token.id === "projectIcon" && content.project)
    ? metrics.projectIconSize + 8
    : 0;
  const renderItems = (tokens: ReadonlyArray<SidebarRowToken>) =>
    tokens.map((token) => {
      const node = itemNode(token);
      if (node === null) return null;
      const grows =
        token.id === "spacer" ||
        (token.id === "title" && !tokens.some((other) => other.id === "spacer"));
      return (
        <View
          key={token.key}
          className={cn("min-w-0", grows ? "flex-1" : isTextItem(token) ? "shrink" : "shrink-0")}
        >
          {node}
        </View>
      );
    });
  return (
    <>
      {(["top", "middle", "bottom"] as const).map((line) => {
        const tokens = lines[line];
        if (tokens === null) return null;
        const isTitleLine = line === titleLine;
        const shown =
          line === "top" && slotTime ? tokens.filter((token) => token !== slotTime) : tokens;
        return (
          <View key={line}>
            <View
              className={cn("flex-row gap-2", isTitleLine ? "items-start" : "mt-1 items-center")}
              style={{
                // A kept line holds one line of metadata even when it has nothing to show.
                minHeight: isTitleLine ? metrics.titleLineHeight : metrics.metadataLineHeight,
                paddingLeft: isTitleLine ? 0 : titleTextInset,
              }}
            >
              {line === errorLine && props.error ? (
                <>
                  <Text className={cn("flex-1 text-xs", props.error.className)} numberOfLines={1}>
                    {props.error.text}
                  </Text>
                  {renderItems(
                    shown.filter((token) => !isTextItem(token) && token.id !== "spacer"),
                  )}
                </>
              ) : (
                renderItems(shown)
              )}
              {line === "top" ? (
                <View
                  className="ml-auto flex-row items-center gap-1.5"
                  style={{ minHeight: metrics.titleLineHeight }}
                >
                  {props.topTrailing}
                  {trailing}
                </View>
              ) : null}
            </View>
            {isTitleLine && props.belowTitle ? (
              <View className="mt-1" style={{ paddingLeft: titleTextInset }}>
                {props.belowTitle}
              </View>
            ) : null}
          </View>
        );
      })}
    </>
  );
}
