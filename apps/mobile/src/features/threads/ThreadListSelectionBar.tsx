import { sessionDeniesScope } from "@cocode/client-runtime/state/session";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@cocode/contracts";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { useStableCallback } from "../../lib/useStableCallback";
import { environmentSession, sessionHasScope } from "../../state/session";
import type { ThreadListEnvironments } from "../../state/thread-list-environments";
import type { useThreadListActions } from "../home/useThreadListActions";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import {
  resolveThreadListV2SnoozeMenuSelection,
  resolveThreadListV2SnoozePresets,
  type ThreadListV2ListItem,
} from "./threadListV2";
import {
  areAllVisibleThreadsSelected,
  beginThreadSelectionAction,
  enterThreadSelection,
  exitThreadSelection,
  finishThreadSelectionAction,
  IDLE_THREAD_SELECTION,
  pruneThreadSelection,
  resolveBulkThreadActions,
  threadSelectionKey,
  toggleSelectAllThreads,
  toggleThreadSelection,
  type SelectionAction,
  type ThreadSelectionState,
} from "./threadSelection";

interface ListContext {
  readonly listEnvironments: ThreadListEnvironments;
  readonly now: string;
  readonly queuedThreadKeys: ReadonlySet<string>;
}

export function useThreadListSelection(
  input: ListContext & {
    readonly items: ReadonlyArray<ThreadListV2ListItem>;
    readonly active: boolean;
    readonly resetKey: string;
    readonly applySelection: ReturnType<typeof useThreadListActions>["applySelection"];
    readonly onBeforeEnter: () => void;
  },
) {
  const [state, setState] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const [height, setHeight] = useState(0);
  const [scope, setScope] = useState(input.resetKey);
  const enabled = Platform.OS === "ios" && input.active;
  const visible = useMemo(() => {
    const rows = new Map<string, EnvironmentThreadShell>();
    if (state.active) {
      for (const item of input.items) {
        if (item.type === "v2-thread")
          rows.set(threadSelectionKey(item.item.thread), item.item.thread);
      }
    }
    return rows;
  }, [state.active, input.items]);
  const keys = useMemo(() => [...visible.keys()], [visible]);
  if (scope !== input.resetKey) setScope(input.resetKey);
  if (state.active) {
    if (!enabled || scope !== input.resetKey) setState(exitThreadSelection());
    else if (state.phase === "selecting") {
      const pruned = pruneThreadSelection(state, new Set(keys));
      if (pruned !== state) setState(pruned);
    }
  }
  const busy = state.active && state.phase === "applying";
  const start = useStableCallback((thread?: EnvironmentThreadShell) => {
    if (!enabled || state.active) return;
    input.onBeforeEnter();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setState(enterThreadSelection(thread ? threadSelectionKey(thread) : undefined));
  });
  const toggle = useStableCallback((thread: EnvironmentThreadShell) => {
    if (!state.active || busy) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setState((current) => toggleThreadSelection(current, threadSelectionKey(thread)));
  });
  const cancel = useStableCallback(() => {
    if (busy) return;
    setState(exitThreadSelection());
  });
  const apply = async (action: SelectionAction, targets: ReadonlyArray<EnvironmentThreadShell>) => {
    if (!state.active || busy || targets.length === 0) return;
    const applying = beginThreadSelectionAction(state);
    setState((current) => (current === state ? applying : current));
    let completed: ReadonlySet<string> = new Set();
    const update = async () => {
      try {
        completed = await input.applySelection(action, targets);
      } catch (error) {
        Dialog.alert(
          "Could not update threads",
          error instanceof Error ? error.message : "Try again.",
        );
      }
    };
    return update().finally(() => {
      setState((current) =>
        current === applying ? finishThreadSelectionAction(current, completed) : current,
      );
    });
  };
  const selected = useMemo(
    () =>
      state.active
        ? [...visible.values()].filter((thread) =>
            state.selectedKeys.has(threadSelectionKey(thread)),
          )
        : [],
    [visible, state],
  );
  return {
    active: state.active,
    busy,
    start: Platform.OS === "ios" ? start : undefined,
    toggle,
    toggleMode: state.active ? cancel : () => start(),
    selectedKeys: state.active ? state.selectedKeys : undefined,
    clearance: state.active ? height + 12 : 0,
    bar: state.active ? (
      <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
        <ThreadListSelectionBar
          listEnvironments={input.listEnvironments}
          now={input.now}
          queuedThreadKeys={input.queuedThreadKeys}
          busy={busy}
          selected={selected}
          canSelectAll={keys.length > 0}
          allSelected={areAllVisibleThreadsSelected(state, keys)}
          onToggleAll={() => setState((current) => toggleSelectAllThreads(current, keys))}
          onCancel={cancel}
          onApply={apply}
        />
      </View>
    ) : null,
  };
}

const dismissCommands = ["back", "paletteDismiss"] as const;
const actions = [
  ["settle", "Settle", "checkmark"],
  ["unsettle", "Un-settle", "arrow.uturn.backward"],
  ["unsnooze", "Wake", "clock"],
  ["snooze", "Snooze", "clock"],
  ["pin", "Pin", "pin"],
  ["unpin", "Unpin", "pin.slash"],
  ["regenerateTitle", "Regenerate titles", "arrow.clockwise"],
  ["markUnread", "Mark unread", "envelope.badge"],
  ["archive", "Archive", "archivebox"],
  ["delete", "Delete", "trash"],
] as const;

function ThreadListSelectionBar(
  props: ListContext & {
    readonly busy: boolean;
    readonly selected: ReadonlyArray<EnvironmentThreadShell>;
    readonly canSelectAll: boolean;
    readonly allSelected: boolean;
    readonly onToggleAll: () => void;
    readonly onCancel: () => void;
    readonly onApply: (
      action: SelectionAction,
      targets: ReadonlyArray<EnvironmentThreadShell>,
    ) => Promise<void>;
  },
) {
  const [customOpen, setCustomOpen] = useState(false);
  const { busy, selected, listEnvironments, now, queuedThreadKeys } = props;
  const dismiss = useStableCallback(() => {
    if (customOpen) setCustomOpen(false);
    else props.onCancel();
    return true;
  });
  useHardwareKeyboardCommand(dismissCommands, dismiss);
  const plan = useAtomValue(
    useMemo(
      () =>
        Atom.make((get) => {
          const sessions = new Map(
            [...new Set(selected.map((thread) => thread.environmentId))].map((id) => [
              id,
              get(environmentSession.sessionStateAtom(id)),
            ]),
          );
          return resolveBulkThreadActions({
            ...listEnvironments,
            threads: selected,
            now,
            queuedThreadKeys,
            canOperateEnvironment: (id) => {
              const session = sessions.get(id);
              return (
                session !== undefined && sessionHasScope(session, AuthOrchestrationOperateScope)
              );
            },
            isTriageAllowed: (id) => {
              const session = sessions.get(id);
              return (
                session !== undefined && !sessionDeniesScope(session, AuthOrchestrationOperateScope)
              );
            },
          });
        }),
      [selected, listEnvironments, now, queuedThreadKeys],
    ),
  );
  const first = plan.snooze[0];
  const presets = first
    ? listEnvironments.snoozePresetsByEnvironmentId.get(first.environmentId)
    : undefined;
  const displayedPresets = resolveThreadListV2SnoozePresets({
    secondary: first ? "snooze" : null,
    now,
    presets,
  });
  const snoozeMenu: MenuAction[] = [
    ...displayedPresets.map((preset) => ({
      id: `snooze:${preset.id}`,
      title: preset.label,
      subtitle: preset.whenLabel,
    })),
    { id: "snooze:custom", title: "Custom…" },
  ];
  const primary = plan.primaryAction ?? "settle";
  const secondary = plan.secondaryAction;
  const count = selected.length;
  const label = (id: (typeof actions)[number][0]) => {
    const title = actions.find(([key]) => key === id)?.[1] ?? "";
    const size = plan[id].length;
    return size > 0 && size < count ? `${title} (${size})` : title;
  };
  const more: MenuAction[] = actions.flatMap(([id, , image]) =>
    id === primary || id === secondary || plan[id].length === 0
      ? []
      : [
          {
            id,
            title: label(id),
            image,
            ...(id === "delete" ? { attributes: { destructive: true } } : {}),
            ...(id === "snooze" ? { subactions: snoozeMenu } : {}),
          },
        ],
  );
  const handleMenu = (event: string) => {
    if (busy) return;
    if (event === "snooze:custom") {
      setCustomOpen(true);
      return;
    }
    const selection = resolveThreadListV2SnoozeMenuSelection({
      event,
      displayedPresets,
      presets,
      now: new Date(),
    });
    if (selection._tag === "selected") {
      void props.onApply({ snoozedUntil: selection.preset.snoozedUntil }, plan.snooze);
    } else if (selection._tag === "expired") {
      Dialog.alert("Could not snooze threads", "That snooze time has passed. Choose another time.");
    } else {
      const action = actions.find(([id]) => id === event)?.[0];
      if (action && action !== "snooze") void props.onApply(action, plan[action]);
    }
  };
  return (
    <>
      {customOpen ? (
        <CustomSnoozeSheet
          onClose={() => setCustomOpen(false)}
          onSnooze={(snoozedUntil) => {
            setCustomOpen(false);
            void props.onApply({ snoozedUntil }, plan.snooze);
          }}
        />
      ) : null}
      <GlassSurface style={{ borderRadius: 24 }} tintColor={null}>
        <View className="gap-1 px-3 pb-3 pt-2">
          <View className="flex-row items-center gap-2">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel selection"
              disabled={busy}
              onPress={props.onCancel}
              className="h-10 w-10 items-center justify-center rounded-full active:bg-subtle"
            >
              <SymbolView name="xmark" size={16} tintColorClassName="accent-icon-muted" />
            </Pressable>
            <View className="min-w-0 flex-1" accessibilityLiveRegion="polite">
              <AppText
                textRole="footnote"
                numberOfLines={1}
                className="font-cocode-semibold text-foreground"
              >
                {count ? `${count} selected` : "Select threads"}
              </AppText>
            </View>
            <Button
              tone="text"
              size="compact"
              disabled={busy || !props.canSelectAll}
              label={props.allSelected ? "Deselect all" : "Select all"}
              onPress={props.onToggleAll}
            />
          </View>
          <View className="flex-row items-center gap-2">
            <View className="min-w-0 flex-1">
              <Button
                size="compact"
                fullWidth
                tone="primary"
                label={label(primary)}
                disabled={busy || plan[primary].length === 0}
                onPress={() => void props.onApply(primary, plan[primary])}
              />
            </View>
            {secondary === "snooze" && first && !busy ? (
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel={label(secondary)}
                title="Snooze until"
                style={{ flex: 1 }}
                actions={snoozeMenu}
                onPressAction={({ nativeEvent }) => handleMenu(nativeEvent.event)}
              >
                <View className="min-h-10 items-center justify-center rounded-full bg-secondary px-2">
                  <AppText
                    numberOfLines={1}
                    className="font-cocode-medium text-secondary-foreground"
                  >
                    {label(secondary)}
                  </AppText>
                </View>
              </Menu>
            ) : (
              <View className="min-w-0 flex-1">
                <Button
                  size="compact"
                  fullWidth
                  label={label(secondary)}
                  disabled={busy || secondary !== "unsnooze"}
                  onPress={() => void props.onApply("unsnooze", plan.unsnooze)}
                />
              </View>
            )}
            {more.length > 0 && !busy ? (
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel="More actions"
                actions={more}
                onPressAction={({ nativeEvent }) => handleMenu(nativeEvent.event)}
              >
                <View className="h-10 w-10 items-center justify-center rounded-full bg-secondary">
                  <SymbolView
                    name="ellipsis"
                    size={18}
                    tintColorClassName="accent-secondary-foreground"
                  />
                </View>
              </Menu>
            ) : null}
          </View>
        </View>
      </GlassSurface>
    </>
  );
}
