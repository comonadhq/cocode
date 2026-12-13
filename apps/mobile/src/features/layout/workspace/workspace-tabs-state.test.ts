import { describe, expect, it } from "vite-plus/test";
import {
  duoSidebarBottomClearance,
  initialWorkspaceTabsState,
  workspaceTabsReducer,
  workspaceComposePlacement,
} from "./workspace-tabs-state";

describe("Duo list clearance", () => {
  it.each([
    { sidebarPicker: true, keyboardHeight: 0, clearance: 114 },
    { sidebarPicker: true, keyboardHeight: 70, clearance: 114 },
    { sidebarPicker: true, keyboardHeight: 300, clearance: 316 },
    { sidebarPicker: false, keyboardHeight: 0, clearance: 50 },
  ])(
    "[control:selected-composer-placement] clears the picker or keyboard: %j",
    ({ clearance, ...input }) => {
      expect(duoSidebarBottomClearance({ bottomInset: 34, ...input })).toBe(clearance);
    },
  );
});

describe("workspace root navigation", () => {
  it("retains separate queries and positions across tabs, and cancels only the current search", () => {
    let state = initialWorkspaceTabsState();
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 640 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "keyboard" });
    state = workspaceTabsReducer(state, { type: "scroll", tab: "threads", offset: 160 });
    state = workspaceTabsReducer(state, { type: "expand" });
    state = workspaceTabsReducer(state, { type: "select", tab: "pullRequests" });
    expect(state.tabs.pullRequests.query).toBe("");
    state = workspaceTabsReducer(state, { type: "scroll", tab: "pullRequests", offset: 240 });
    state = workspaceTabsReducer(state, { type: "search" });
    state = workspaceTabsReducer(state, { type: "query", query: "navigation" });
    state = workspaceTabsReducer(state, { type: "select", tab: "threads" });
    expect(state.tabs.threads).toMatchObject({
      query: "keyboard",
      scrollOffset: 160,
      searchMode: "expanded",
    });
    state = workspaceTabsReducer(state, { type: "cancel" });
    expect(state.tabs.threads).toMatchObject({
      query: "",
      scrollOffset: 640,
      searchMode: "resting",
    });
    expect(state.tabs.pullRequests).toMatchObject({
      query: "navigation",
      scrollOffset: 240,
      searchMode: "active",
    });
  });
});

it("[control:sync-sidebar-49673] keeps compose with the list on either side of a fold or split", () => {
  const regular = { floating: false, sidebarPicker: false, split: true, page: false };
  const duo = { ...regular, device: "duo-unfolded" } as const;
  expect(workspaceComposePlacement({ ...duo, sidebarPicker: true })).toBe("dock");
  expect(workspaceComposePlacement(duo)).toBe("search");
  expect(workspaceComposePlacement({ ...duo, page: true })).toBe("header");
  expect(workspaceComposePlacement({ ...regular, device: "pad" })).toBe("dock");
  expect(workspaceComposePlacement({ ...regular, device: "duo-folded", split: false })).toBe(
    "header",
  );
  expect(
    workspaceComposePlacement({ ...regular, device: "phone", split: false, floating: true }),
  ).toBe("dock");
  expect(workspaceComposePlacement({ ...regular, device: "phone", split: false })).toBe("header");
});
