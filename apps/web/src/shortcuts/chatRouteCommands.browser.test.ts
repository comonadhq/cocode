import { EnvironmentId, ProjectId, DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts";
import { selectProjectGroupingSettings } from "@cocode/client-runtime/state/project-grouping";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import * as newThread from "../hooks/useHandleNewThread";
import * as entities from "../state/entities";
import * as palette from "../commandPaletteBus";
import { useUiStateStore } from "../uiStateStore";
import * as settings from "../hooks/useSettings";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { isMacPlatform } from "../lib/utils";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { installChatRouteCommands } from "./chatRouteCommands";

import * as chatThreadActions from "../lib/chatThreadActions";

vi.mock(import("../hooks/useHandleNewThread"), { spy: true });
vi.mock(import("../state/entities"), { spy: true });
vi.mock(import("../commandPaletteBus"), { spy: true });
vi.mock(import("../hooks/useSettings"), { spy: true });
vi.mock(import("../lib/chatThreadActions"), { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig, mergeWithDefaultKeybindings } =
    await import("@cocode/shared/keybindings");
  const bindings = mergeWithDefaultKeybindings(
    compileResolvedKeybindingsConfig([
      { key: "mod+j", command: "chat.newLocal", when: "draftThreadRoute" },
    ]),
  );
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(bindings) };
});

type Match = {
  readonly routeId: string;
  readonly pathname: string;
  readonly params?:
    | { readonly draftId: string }
    | { readonly environmentId: string; readonly threadId: string };
};

function routerAt(matches: Match[]) {
  const state = { matches: matches.map((match) => ({ ...match, params: match.params ?? {} })) };
  return {
    router: { state } as unknown as AnyRouter,
    navigate: (next: Match[]) => {
      state.matches = next.map((match) => ({ ...match, params: match.params ?? {} }));
    },
  };
}

const CHAT: Match[] = [
  { routeId: "__root__", pathname: "/" },
  { routeId: "/_chat", pathname: "/" },
];

function pressEscape(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
  window.dispatchEvent(event);
  return event;
}

function pressMod(key: string): KeyboardEvent {
  const mac = isMacPlatform(navigator.platform);
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: mac,
    ctrlKey: !mac,
    cancelable: true,
    bubbles: true,
  });
  document.activeElement?.dispatchEvent(event);
  return event;
}

function selectThread(threadKey: string) {
  useThreadSelectionStore.getState().clearSelection();
  useThreadSelectionStore.getState().toggleThread(threadKey);
}

describe("chat route commands", () => {
  it("[control:sync-fix-51780] starts a local thread only on a draft when the binding requires it", () => {
    const { router, navigate } = routerAt([
      ...CHAT,
      { routeId: "/_chat/draft/$draftId", pathname: "/draft/d1", params: { draftId: "d1" } },
    ]);
    using start = vi.spyOn(chatThreadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    expect(pressMod("j").defaultPrevented).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    navigate([
      ...CHAT,
      {
        routeId: "/_chat/$environmentId/$threadId",
        pathname: "/local/t1",
        params: { environmentId: "local", threadId: "t1" },
      },
    ]);
    expect(pressMod("j").defaultPrevented).toBe(false);
    expect(start).toHaveBeenCalledOnce();
  });

  it("[control:sync-fix-51778] starts a thread in the single project selected in the sidebar", () => {
    const { router } = routerAt(CHAT);
    const environmentId = EnvironmentId.make("local");
    const projects = ["active", "idle"].map((title) => ({
      id: ProjectId.make(title),
      environmentId,
      title,
      workspaceRoot: "/work/" + title,
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      scripts: [],
    }));
    using _settings = vi
      .spyOn(settings, "getClientSettings")
      .mockReturnValue(DEFAULT_CLIENT_SETTINGS);
    using _projects = vi.spyOn(entities, "readProjects").mockReturnValue(projects);
    using picker = vi.spyOn(palette, "openCommandPalette").mockImplementation(() => {});
    const create = vi.fn(async () => null);
    using _handler = vi.spyOn(newThread, "createNewThreadHandler").mockReturnValue(create);
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const initial = useUiStateStore.getState().sidebarProjectScopeKeys;
    stack.defer(() => useUiStateStore.setState({ sidebarProjectScopeKeys: initial }));
    const groups = buildSidebarProjectSnapshots({
      projects,
      groupScratchProjects: true,
      settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
      primaryEnvironmentId: null,
      resolveEnvironmentLabel: () => null,
    });
    const idle = groups.find((group) => group.id === "idle");
    if (!idle) throw new Error("Missing idle project");
    useUiStateStore.setState({ sidebarProjectScopeKeys: [idle.projectKey] });
    expect(pressMod("n").defaultPrevented).toBe(true);
    expect(create).toHaveBeenCalledExactlyOnceWith({ environmentId, projectId: "idle" });
    expect(picker).not.toHaveBeenCalled();
    useUiStateStore.setState({ sidebarProjectScopeKeys: groups.map((group) => group.projectKey) });
    expect(pressMod("n").defaultPrevented).toBe(true);
    expect(picker).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
    expect(create).toHaveBeenCalledOnce();
  });

  it("stays out of the way off the chat route and under modal pages", () => {
    const { router, navigate } = routerAt([{ routeId: "__root__", pathname: "/pair" }]);
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    stack.defer(() => useThreadSelectionStore.getState().clearSelection());
    selectThread("env:thread-1");

    expect(pressEscape().defaultPrevented).toBe(false);

    navigate([...CHAT, { routeId: "/_chat/settings", pathname: "/settings" }]);
    expect(pressEscape().defaultPrevented).toBe(false);
    expect(useThreadSelectionStore.getState().selectedThreadKeys.size).toBe(1);

    navigate(CHAT);
    expect(pressEscape().defaultPrevented).toBe(true);
  });

  it("[control:sync-fix-50258] leaves browser shortcuts to the app unless the focused right panel shows a browser", () => {
    const { router } = routerAt(CHAT);
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const panel = document.createElement("div");
    panel.setAttribute("data-preview-panel-mode", "inline");
    const pullRequestTab = document.createElement("button");
    panel.append(pullRequestTab);
    document.body.append(panel);
    stack.defer(() => panel.remove());
    pullRequestTab.focus();

    for (const key of ["r", "l", "=", "+", "-", "0"])
      expect(pressMod(key).defaultPrevented).toBe(false);

    const browser = document.createElement("div");
    browser.setAttribute("data-preview-view", "");
    panel.append(browser);
    for (const key of ["r", "l", "=", "+", "-", "0"])
      expect(pressMod(key).defaultPrevented).toBe(true);
  });
});
