import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { type ReactNode, use, useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { part, plural, useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../../components/ui/Button";
import { Toast } from "../../components/ui/Toast";
import {
  useDeviceType,
  useDuoBottomBarInset,
  useNativeLayoutMetrics,
  useNativeColumnLayoutMetrics,
} from "../../native/native-layout-metrics";
import { usePageKeyboardHeight } from "../keyboard/usePageKeyboardHeight";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { StoreUpdateToast } from "../app-store/StoreUpdateToast";
import { FabTopContext } from "./FabScrollContext";
import { HostPressurePill, type OpenThread } from "./HostPressurePill";
import { deriveThreadUndoNoticeBottom } from "./thread-undo-notice-layout";
import {
  dismissThreadUndoNotice,
  readThreadUndoNotice,
  registerUndoNoticeList,
  useThreadUndoNotice,
} from "./thread-undo-notice";

/**
 * The bottom notice slot: an undo while one is offered, then the machine load pill, then a store
 * update.
 * `onClearanceChange` reports how far above the bottom a list must end to stay clear of the
 * pill. The brief undo notice keeps what was reserved, so the list does not jump around it.
 */
export function ThreadUndoNotice(props: {
  readonly visible: boolean;
  readonly onOpenThread: OpenThread;
  readonly onClearanceChange: (clearance: number) => void;
  /** Shown in place of the load pill and undo toast while selecting threads. */
  readonly selectionBar?: ReactNode;
}) {
  const gt = useGT();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const notice = useThreadUndoNotice();
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const rootMetrics = useNativeLayoutMetrics();
  const workspace = useWorkspaceTabControls();
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const deviceType = useDeviceType();
  const keyboardHeight = usePageKeyboardHeight();
  const fabTop = use(FabTopContext);
  const horizontalInsets =
    Platform.OS === "ios"
      ? deviceType === "phone"
        ? { left: 29, right: 23 }
        : { left: 20, right: 20 }
      : { left: 12, right: 12 };
  const duoBottomBarInset = useDuoBottomBarInset();
  // Replacing a notice must also cancel the native gesture tracking the old one.
  const [instance, setInstance] = useState({ notice, key: 0 });
  // Kept while the undo notice stands in for the pill; cleared once the slot is empty.
  const pillHeight = useRef<number | null>(null);
  if (instance.notice !== notice) setInstance({ notice, key: instance.key + 1 });
  const hasSelectionBar = props.selectionBar !== undefined && props.selectionBar !== null;
  const showsNotice = props.visible && !hasSelectionBar;
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- tells screens beside the list that the module-level notice already shows here
  useEffect(() => (showsNotice ? registerUndoNoticeList() : undefined), [showsNotice]);
  if (!props.visible) return null;
  const bottom = deriveThreadUndoNoticeBottom({
    platform: Platform.OS,
    deviceType,
    // The compact workspace zeroes `insets.bottom` for its content; rootMetrics has the real one.
    insetsBottom: rootMetrics?.safeArea.bottom ?? insets.bottom,
    columnSafeAreaBottom: columnMetrics?.safeArea.bottom,
    rootMetrics,
    duoBottomBarInset,
    workspaceBottomClearance: workspace?.bottomClearance,
    searchMode: threadsTab?.searchMode,
    keyboardHeight,
    floatingTabsEnabled,
    fabTop,
  });
  const reportClearance = (measuredHeight?: number) => {
    const height = measuredHeight ?? pillHeight.current;
    props.onClearanceChange(height === null ? 0 : bottom + height + 8);
  };
  const reportPillHeight = (height: number) => {
    pillHeight.current = height;
    reportClearance();
  };
  const noticeCount = notice?.count ?? 1;
  const undoMessage =
    notice === null
      ? ""
      : noticeCount > 1
        ? notice.action === "Settled"
          ? gt`${plural(
              { count: noticeCount },
              {
                one: part`Settled ${{ count: noticeCount }} thread`,
                other: part`Settled ${{ count: noticeCount }} threads`,
              },
            )}`
          : notice.action === "Snoozed"
            ? gt`${plural(
                { count: noticeCount },
                {
                  one: part`Snoozed ${{ count: noticeCount }} thread`,
                  other: part`Snoozed ${{ count: noticeCount }} threads`,
                },
              )}`
            : notice.action === "Archived"
              ? gt`${plural(
                  { count: noticeCount },
                  {
                    one: part`Archived ${{ count: noticeCount }} thread`,
                    other: part`Archived ${{ count: noticeCount }} threads`,
                  },
                )}`
              : gt`${plural(
                  { count: noticeCount },
                  {
                    one: part`Unpinned ${{ count: noticeCount }} thread`,
                    other: part`Unpinned ${{ count: noticeCount }} threads`,
                  },
                )}`
        : notice.action === "Settled"
          ? gt`Settled thread`
          : notice.action === "Snoozed"
            ? gt`Snoozed thread`
            : notice.action === "Archived"
              ? gt`Archived thread`
              : notice.action === "MovedToCaptain"
                ? gt`Moved to captain`
                : notice.action === "RemovedFromCaptain"
                  ? gt`Removed from captain`
                  : gt`Unpinned thread`;
  return (
    <View
      key={hasSelectionBar ? "selection-bar" : instance.key}
      collapsable={false}
      className="absolute z-[100]"
      style={{ bottom, ...horizontalInsets }}
      pointerEvents="box-none"
      // Also fires when the slot moves, such as above the keyboard, so the clearance follows it.
      onLayout={(event) => {
        const height = event.nativeEvent.layout.height;
        if (hasSelectionBar) {
          reportClearance(height > 0 ? height : undefined);
          return;
        }
        if (height === 0) pillHeight.current = null;
        reportClearance();
      }}
    >
      {hasSelectionBar ? (
        props.selectionBar
      ) : notice === null ? (
        <HostPressurePill
          onOpenThread={props.onOpenThread}
          onCollapsedHeightChange={reportPillHeight}
          fallback={<StoreUpdateToast onCollapsedHeightChange={reportPillHeight} />}
        />
      ) : (
        <Toast
          message={undoMessage}
          description={notice.description}
          action={{
            label: gt`Undo`,
            onPress: () => {
              void notice.undo();
            },
          }}
          expanded={notice.followUp !== undefined}
          dismissMode="swipe"
          onDismiss={() => {
            // A newer action can replace the notice while the swipe is animating out.
            if (readThreadUndoNotice() === notice) dismissThreadUndoNotice();
          }}
        >
          {notice.followUp === undefined ? null : (
            <View className="flex-row justify-end">
              <Button
                label={notice.followUp.label}
                tone="danger"
                size="compact"
                onPress={() => {
                  const followUp = notice.followUp;
                  if (readThreadUndoNotice() === notice) dismissThreadUndoNotice();
                  followUp?.onPress();
                }}
              />
            </View>
          )}
        </Toast>
      )}
    </View>
  );
}
