import { use, useState, type ReactNode } from "react";
import { useKeyboardState } from "react-native-keyboard-controller";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../../components/ui/Button";
import { Toast } from "../../components/ui/Toast";
import {
  useDeviceType,
  useDuoBottomBarInset,
  useNativeLayoutMetrics,
  useNativeColumnLayoutMetrics,
} from "../../native/native-layout-metrics";
import { workspaceSearchBottomClearance } from "../layout/workspace/workspace-tabs-state";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { FabTopContext } from "./FabScrollContext";
import { HostPressurePill, type OpenThread } from "./HostPressurePill";
import {
  dismissThreadUndoNotice,
  readThreadUndoNotice,
  useThreadUndoNotice,
} from "./thread-undo-notice";

/** The bottom notice slot: an undo while one is offered, otherwise the machine load pill. */
export function ThreadUndoNotice(props: {
  readonly visible: boolean;
  readonly selectionBar?: ReactNode;
  readonly onOpenThread: OpenThread;
}) {
  const notice = useThreadUndoNotice();
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const rootMetrics = useNativeLayoutMetrics();
  const workspace = useWorkspaceTabs();
  const deviceType = useDeviceType();
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const fabTop = use(FabTopContext);
  const horizontalInsets =
    Platform.OS === "ios"
      ? deviceType === "phone"
        ? { left: 29, right: 23 }
        : { left: 20, right: 20 }
      : { left: 12, right: 12 };
  // The Duo's native tab pill extends above the 48-point toolbar reservation.
  const workspacePadding =
    useDuoBottomBarInset() === undefined
      ? deviceType === "phone" && keyboardHeight === 0
        ? 32
        : 16
      : 8;
  // Replacing a notice must also cancel the native gesture tracking the old one.
  const [instance, setInstance] = useState({ notice, key: 0 });
  if (instance.notice !== notice) setInstance({ notice, key: instance.key + 1 });
  if (!props.visible) return null;
  const foldedResting =
    rootMetrics?.hasHinge &&
    rootMetrics.horizontalSizeClass === "compact" &&
    workspace?.state.tabs.threads.searchMode === "resting";
  const bottom =
    Platform.OS === "ios"
      ? foldedResting
        ? // Sit level with the rail's tab pill, which floats inside the bottom safe area.
          Math.max(
            rootMetrics.bottomBarInset ?? rootMetrics.safeArea.bottom + 8,
            keyboardHeight + 8,
          )
        : rootMetrics?.hasHinge && rootMetrics.verticalBarEdge !== "none"
          ? // The column's safe area already includes UIKit's search toolbar in this posture.
            workspaceSearchBottomClearance({
              bottomInset: rootMetrics.safeArea.bottom,
              bottomBarInset: rootMetrics.bottomBarInset,
              keyboardHeight,
            }) -
            16 +
            8
          : Math.max(
              insets.bottom,
              columnMetrics?.safeArea.bottom ?? 0,
              (workspace?.bottomClearance ?? 0) - workspacePadding,
            ) + 8
      : Math.max(insets.bottom, fabTop ?? 0) + 12;
  return (
    <View
      collapsable={false}
      className="absolute z-[100]"
      style={{ bottom, ...horizontalInsets }}
      pointerEvents="box-none"
    >
      {notice === null ? (
        props.selectionBar ? null : (
          <HostPressurePill onOpenThread={props.onOpenThread} />
        )
      ) : (
        <Toast
          key={instance.key}
          message={
            notice.count && notice.count > 1
              ? `${notice.action} ${notice.count} threads`
              : `${notice.action} thread`
          }
          description={notice.description}
          action={{
            label: "Undo",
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
      {props.selectionBar}
    </View>
  );
}
