import { describe, expect, it } from "vite-plus/test";
import type { NativeLayoutMetrics } from "../../lib/reserved-regions";
import { deriveThreadUndoNoticeBottom } from "./thread-undo-notice-layout";

const bottomTabBarFoldedDuo: NativeLayoutMetrics = {
  width: 402,
  height: 874,
  hasHinge: true,
  horizontalSizeClass: "compact",
  verticalBarEdge: "none",
  safeArea: { top: 62, bottom: 34, left: 0, right: 0 },
  reservedRegions: [],
  bottomBarInset: 34,
};

const sideRailFoldedDuo: NativeLayoutMetrics = {
  width: 466,
  height: 678,
  hasHinge: true,
  horizontalSizeClass: "compact",
  verticalBarEdge: "right",
  safeArea: { top: 0, bottom: 34, left: 0, right: 84 },
  reservedRegions: [],
  bottomBarInset: 24,
};

const portraitPhone: NativeLayoutMetrics = {
  width: 402,
  height: 874,
  hasHinge: false,
  horizontalSizeClass: "compact",
  verticalBarEdge: "none",
  safeArea: { top: 62, bottom: 34, left: 0, right: 0 },
  reservedRegions: [],
  bottomBarInset: 34,
};

describe("[control:mobile-notice-bottom-clearance] deriveThreadUndoNoticeBottom", () => {
  it("clears the 83pt bottom UITabBar on compact hinge postures when verticalBarEdge is none", () => {
    const restingBottom = deriveThreadUndoNoticeBottom({
      platform: "ios",
      deviceType: "duo-folded",
      insetsBottom: 83,
      columnSafeAreaBottom: 83,
      rootMetrics: bottomTabBarFoldedDuo,
      duoBottomBarInset: 83,
      workspaceBottomClearance: 99,
      searchMode: "resting",
      keyboardHeight: 0,
      floatingTabsEnabled: false,
      fabTop: null,
    });
    expect(restingBottom).toBe(99);

    const searchingBottom = deriveThreadUndoNoticeBottom({
      platform: "ios",
      deviceType: "duo-folded",
      insetsBottom: 83,
      columnSafeAreaBottom: 83,
      rootMetrics: bottomTabBarFoldedDuo,
      duoBottomBarInset: 83,
      workspaceBottomClearance: 99,
      searchMode: "active",
      keyboardHeight: 0,
      floatingTabsEnabled: false,
      fabTop: null,
    });
    expect(searchingBottom).toBe(99);

    const restingWithoutDuoInset = deriveThreadUndoNoticeBottom({
      platform: "ios",
      deviceType: "duo-folded",
      insetsBottom: 83,
      columnSafeAreaBottom: 83,
      rootMetrics: { ...bottomTabBarFoldedDuo, bottomBarInset: undefined },
      duoBottomBarInset: undefined,
      workspaceBottomClearance: 99,
      searchMode: "resting",
      keyboardHeight: 0,
      floatingTabsEnabled: false,
      fabTop: null,
    });
    expect(restingWithoutDuoInset).toBe(91);
  });

  it("keeps side-rail folded Duo notices level with the rail when resting and above search when active", () => {
    expect(
      deriveThreadUndoNoticeBottom({
        platform: "ios",
        deviceType: "duo-folded",
        insetsBottom: 34,
        columnSafeAreaBottom: 34,
        rootMetrics: sideRailFoldedDuo,
        duoBottomBarInset: 24,
        workspaceBottomClearance: 50,
        searchMode: "resting",
        keyboardHeight: 0,
        floatingTabsEnabled: false,
        fabTop: null,
      }),
    ).toBe(24);

    expect(
      deriveThreadUndoNoticeBottom({
        platform: "ios",
        deviceType: "duo-folded",
        insetsBottom: 34,
        columnSafeAreaBottom: 34,
        rootMetrics: sideRailFoldedDuo,
        duoBottomBarInset: 24,
        workspaceBottomClearance: 50,
        searchMode: "active",
        keyboardHeight: 0,
        floatingTabsEnabled: false,
        fabTop: null,
      }),
    ).toBe(80);
  });

  it("preserves regular iPhone, iPad, keyboard-open, and Android notice placement", () => {
    expect(
      deriveThreadUndoNoticeBottom({
        platform: "ios",
        deviceType: "phone",
        insetsBottom: 0,
        columnSafeAreaBottom: 34,
        rootMetrics: portraitPhone,
        duoBottomBarInset: undefined,
        workspaceBottomClearance: 114,
        searchMode: "resting",
        keyboardHeight: 0,
        floatingTabsEnabled: false,
        fabTop: null,
      }),
    ).toBe(122);

    expect(
      deriveThreadUndoNoticeBottom({
        platform: "ios",
        deviceType: "pad",
        insetsBottom: 20,
        columnSafeAreaBottom: 20,
        rootMetrics: null,
        duoBottomBarInset: undefined,
        workspaceBottomClearance: 100,
        searchMode: "resting",
        keyboardHeight: 0,
        floatingTabsEnabled: false,
        fabTop: null,
      }),
    ).toBe(92);

    expect(
      deriveThreadUndoNoticeBottom({
        platform: "ios",
        deviceType: "phone",
        insetsBottom: 0,
        columnSafeAreaBottom: 34,
        rootMetrics: portraitPhone,
        duoBottomBarInset: undefined,
        workspaceBottomClearance: 380,
        searchMode: "active",
        keyboardHeight: 300,
        floatingTabsEnabled: false,
        fabTop: null,
      }),
    ).toBe(372);

    expect(
      deriveThreadUndoNoticeBottom({
        platform: "android",
        deviceType: "phone",
        insetsBottom: 24,
        rootMetrics: null,
        workspaceBottomClearance: 112,
        keyboardHeight: 0,
        floatingTabsEnabled: true,
        fabTop: null,
      }),
    ).toBe(112);

    expect(
      deriveThreadUndoNoticeBottom({
        platform: "android",
        deviceType: "phone",
        insetsBottom: 24,
        rootMetrics: null,
        workspaceBottomClearance: 112,
        keyboardHeight: 0,
        floatingTabsEnabled: false,
        fabTop: 72,
      }),
    ).toBe(84);
  });
});
