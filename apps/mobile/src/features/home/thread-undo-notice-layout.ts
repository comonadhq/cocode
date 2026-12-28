import type { DeviceType } from "../../lib/device-type";
import type { NativeLayoutMetrics } from "../../lib/reserved-regions";
import {
  workspaceSearchBottomClearance,
  type WorkspaceSearchMode,
} from "../layout/workspace/workspace-tabs-state";

export interface ThreadUndoNoticeBottomInput {
  readonly platform: string;
  readonly deviceType: DeviceType;
  readonly insetsBottom: number;
  readonly columnSafeAreaBottom?: number | undefined;
  readonly rootMetrics: NativeLayoutMetrics | null;
  readonly duoBottomBarInset?: number | undefined;
  readonly workspaceBottomClearance?: number | undefined;
  readonly searchMode?: WorkspaceSearchMode | undefined;
  readonly keyboardHeight: number;
  readonly floatingTabsEnabled: boolean;
  readonly fabTop?: number | null | undefined;
}

export function deriveThreadUndoNoticeBottom(input: ThreadUndoNoticeBottomInput): number {
  const {
    platform,
    deviceType,
    insetsBottom,
    columnSafeAreaBottom,
    rootMetrics,
    duoBottomBarInset,
    workspaceBottomClearance,
    searchMode,
    keyboardHeight,
    floatingTabsEnabled,
    fabTop,
  } = input;

  if (platform !== "ios") {
    return floatingTabsEnabled && keyboardHeight === 0
      ? Math.max(insetsBottom + 12, workspaceBottomClearance ?? 0)
      : Math.max(insetsBottom, fabTop ?? 0) + 12;
  }

  // The Duo's native tab pill extends above the 48-point toolbar reservation.
  const workspacePadding =
    duoBottomBarInset === undefined
      ? deviceType === "phone" && keyboardHeight === 0
        ? Math.min(32, insetsBottom)
        : 16
      : 8;

  const foldedResting =
    rootMetrics?.hasHinge === true &&
    rootMetrics.horizontalSizeClass === "compact" &&
    rootMetrics.verticalBarEdge !== "none" &&
    searchMode === "resting";

  if (foldedResting) {
    // Sit level with the rail's tab pill, which floats inside the bottom safe area.
    return Math.max(
      rootMetrics.bottomBarInset ?? rootMetrics.safeArea.bottom + 8,
      keyboardHeight + 8,
    );
  }

  if (rootMetrics?.hasHinge === true && rootMetrics.verticalBarEdge !== "none") {
    // The column's safe area already includes UIKit's search toolbar in this posture.
    return (
      workspaceSearchBottomClearance({
        bottomInset: rootMetrics.safeArea.bottom,
        bottomBarInset: rootMetrics.bottomBarInset,
        keyboardHeight,
      }) -
      16 +
      8
    );
  }

  return (
    Math.max(
      insetsBottom,
      columnSafeAreaBottom ?? 0,
      (workspaceBottomClearance ?? 0) - workspacePadding,
    ) + 8
  );
}
