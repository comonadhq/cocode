import { describe, expect, it } from "vite-plus/test";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("offers one local window action to read-only users only when available", () => {
    const menu = (canPopout: boolean, isPoppedOut: boolean) =>
      buildThreadActionMenuItems({ ...baseState, canOperate: false, canPopout, isPoppedOut })
        .filter((item) => item.id === "popout" && !item.disabled)
        .map((item) => item.label);
    expect(menu(false, false)).toEqual([]);
    expect(menu(true, false)).toEqual(["Pop out into window"]);
    expect(menu(true, true)).toEqual(["Return to main window"]);
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        grouped: reversed,
        groups: [{ id: "one", name: "One" }],
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "groups",
            "ungroup",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "groups",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(
        items
          .find((item) => item.id === "groups")
          ?.children?.map((entry) => [entry.id, entry.disabled]),
      ).toEqual([
        ["group:one", true],
        ["group", true],
      ]);
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("[control:sync-shortcut-53166] keeps custom shortcuts on the open thread and preserves snooze times", () => {
    const details = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).flatMap((item) =>
        item.detail ? [[item.id, item.detail]] : [],
      );
    const open: ThreadActionMenuState = {
      ...baseState,
      shortcutLabel: (command) => {
        if (command === "thread.popout") return "Alt+W";
        if (command === "thread.pin") return "Ctrl+P";
        if (command === "thread.settle") return "Ctrl+S";
        if (command === "thread.regenerateTitle") return "Alt+R";
        return null;
      },
    };
    expect(details(open)).toEqual([
      ["pin", "Ctrl+P"],
      ["settle", "Ctrl+S"],
      ["regenerate-title", "Alt+R"],
    ]);
    expect(
      details({
        ...open,
        isPinned: true,
        isSettled: true,
        supports: { ...open.supports, titleRegeneration: false },
      }),
    ).toEqual([
      ["unpin", "Ctrl+P"],
      ["unsettle", "Ctrl+S"],
    ]);
    for (const isPoppedOut of [false, true]) {
      expect(details({ ...open, canPopout: true, isPoppedOut })).toContainEqual([
        "popout",
        "Alt+W",
      ]);
    }
    expect(details(baseState)).toEqual([]);
    expect(details({ ...open, shortcutLabel: () => null })).toEqual([]);
    expect(
      buildThreadActionMenuItems(open).find((item) => item.id === "snooze")?.children?.[0]?.detail,
    ).toBe("3:00 PM");
  });

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
  });
});

it("[control:sync-fix-53110] keeps group choices, custom shortcuts and scoped actions in the sidebar menu", () => {
  const state: ThreadActionMenuState = {
    ...baseState,
    canOperate: false,
    canTriage: true,
    canShareWithGuest: true,
    canMoveWorkspace: true,
    canContinueElsewhere: true,
    canPopout: true,
    isPoppedOut: true,
    grouped: true,
    groups: [{ id: "one", name: "One" }],
    branch: "main",
    projectFilter: { label: "Example", isActive: false },
    shortcutLabel: (command) => (command === "thread.popout" ? "Alt+W" : null),
  };
  const menu = buildSidebarThreadMenuItems(state);
  const organize = menu.find((item) => item.id === "organize");
  expect(organize?.disabled).toBe(true);
  expect(organize?.children?.map((item) => item.id)).toEqual([
    "groups",
    "ungroup",
    "move-workspace",
  ]);
  expect(organize?.children?.[0]?.children?.map((child) => [child.id, child.disabled])).toEqual([
    ["group:one", true],
    ["group", true],
  ]);
  const transfer = menu.find((item) => item.id === "hand-off");
  expect(transfer?.disabled).toBe(false);
  expect(transfer?.children?.map((item) => [item.id, item.disabled === true])).toEqual([
    ["share-guest", false],
    ["continue-elsewhere", true],
  ]);
  expect(menu.find((item) => item.id === "popout")).toMatchObject({
    label: "Return to main window",
    detail: "Alt+W",
  });
  expect(menu.find((item) => item.id === "settle")?.disabled).not.toBe(true);
  expect(
    menu
      .flatMap((item) =>
        item.id === "organize" || item.id === "hand-off" ? (item.children ?? []) : [item],
      )
      .map((item) => item.id)
      .sort(),
  ).toEqual(
    buildThreadActionMenuItems(state)
      .map((item) => item.id)
      .sort(),
  );
});
