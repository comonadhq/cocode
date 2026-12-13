import type { NavigationState } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@cocode/contracts";
import * as Linking from "expo-linking";
import { AppState, Dimensions, Platform } from "react-native";

import { environmentCatalog } from "../../../connection/catalog";
import { deriveLayout } from "../../../lib/layout";
import {
  NATIVE_METRICS_TIMEOUT_MS,
  nativeWorkspaceColumnsSupportedFor,
} from "../../../native/NativeWorkspaceColumns";
import {
  currentNativeLayoutMetrics,
  firstNativeLayoutMetrics,
} from "../../../native/native-layout-metrics";
import { loadPreferences, savePreferencesPatch } from "../../../persistence/imperative";
import { rootStackState, type RootStackNavigation } from "../../../lib/root-stack-reset";
import { workspaceRoutesOf } from "../workspace-overlay-routes";
import type { ThreadWorkGroupScrollPosition } from "../../threads/thread-feed-scroll-position";
import type { WorkspaceSelections } from "../../../persistence/mobile-preferences";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentPresentations } from "../../../state/presentation";
import { environmentShell } from "../../../state/shell";
import { environmentThreadShells, startOpeningEnvironmentThread } from "../../../state/threads";
import {
  rememberedSettingsPage,
  rememberedThreadReopens,
  threadHasPageOpened,
  workspaceSelectionsIn,
  type WorkspaceSelectionCheck,
} from "./workspace-tab-navigation";

const REMEMBERS = Platform.OS === "ios";

let selections: WorkspaceSelections = {};
let saved = selections;
let hydration: Promise<void> | null = null;
let reopened: WorkspaceSelections["threads"];
let reopenings = 0;

function save() {
  const writing = selections;
  if (saved === writing) return;
  void savePreferencesPatch({ workspaceSelections: writing })
    .then(() => {
      saved = writing;
    })
    .catch(() => undefined);
}

function withoutRouteKeys(saved: WorkspaceSelections | undefined): WorkspaceSelections {
  const omitKey = <Selection extends { readonly key?: string }>({ key: _, ...rest }: Selection) =>
    rest;
  const {
    threads,
    pullRequests,
    issues,
    settingsKey: _,
    threadsDraft: _draft,
    ...rest
  } = saved ?? {};
  return {
    ...rest,
    ...(threads ? { threads: omitKey(threads) } : {}),
    ...(pullRequests ? { pullRequests: omitKey(pullRequests) } : {}),
    ...(issues ? { issues: omitKey(issues) } : {}),
  };
}

export function hydrateWorkspaceSelections() {
  if (!REMEMBERS) return Promise.resolve();
  hydration ??= loadPreferences()
    .then((preferences) => {
      selections = { ...withoutRouteKeys(preferences.workspaceSelections), ...selections };
      saved = selections;
      AppState.addEventListener("change", (status) => {
        if (status !== "active") save();
      });
    })
    .catch(() => undefined);
  return hydration;
}

export function currentWorkspaceSelections() {
  return selections;
}

export function recordWorkspaceSelections(state: NavigationState | undefined) {
  if (!REMEMBERS || !state) return;
  const routes = state.routes.slice(0, state.index + 1);
  selections = workspaceSelectionsIn(routes, selections);
  if (
    reopened &&
    (!sameThread(reopened, selections.threads) || threadHasPageOpened(routes, reopened))
  ) {
    reopened = undefined;
  }
}

function sameThread(
  left: { readonly environmentId: string; readonly threadId: string },
  right: { readonly environmentId: string; readonly threadId: string } | undefined,
) {
  return left.environmentId === right?.environmentId && left.threadId === right.threadId;
}

/** Marks the chat a tab switch reopened by itself; see `threadReopenedByTab`. */
export function markWorkspaceThreadReopened(thread: WorkspaceSelections["threads"]) {
  reopened = thread;
  if (thread) reopenings += 1;
}

/**
 * The number of the reopening that put this chat on screen, or null when somebody opened it.
 * Nobody asked for a reopened chat, so its screen closes it when it turns out archived or
 * deleted, where a chat somebody opened shows what it has. iOS keeps a screen mounted across tab
 * switches, so what the screen learned counts for one reopening only.
 */
export function workspaceThreadReopening(environmentId: EnvironmentId, threadId: ThreadId) {
  return reopened !== undefined && sameThread(reopened, { environmentId, threadId })
    ? reopenings
    : null;
}

function environmentRemoved(environmentId: string) {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  return (
    catalog.isReady &&
    !appAtomRegistry
      .get(environmentPresentations.presentationsAtom)
      .has(environmentId as EnvironmentId)
  );
}

export const workspaceSelectionCheck: WorkspaceSelectionCheck = {
  thread: (selection) => {
    if (environmentRemoved(selection.environmentId)) return false;
    const environmentId = selection.environmentId as EnvironmentId;
    const threadId = selection.threadId as ThreadId;
    return rememberedThreadReopens({
      listed: appAtomRegistry
        .get(environmentThreadShells.environmentThreadIndexAtom(environmentId))
        .has(threadId),
      removed: appAtomRegistry
        .get(environmentShell.stateValueAtom(environmentId))
        .removedAt.has(threadId),
    });
  },
  pullRequest: (selection) => !environmentRemoved(selection.environmentId),
  issue: (selection) => !environmentRemoved(selection.environmentId),
};

let leftPosition:
  | (ThreadWorkGroupScrollPosition & { readonly environmentId: string; readonly threadId: string })
  | undefined;

export function workspaceThreadKeepsPosition(environmentId: EnvironmentId, threadId: ThreadId) {
  return (
    REMEMBERS &&
    selections.threads !== undefined &&
    sameThread(selections.threads, { environmentId, threadId }) &&
    !workspaceHasColumns()
  );
}

export function leaveWorkspaceThreadPosition(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  position: ThreadWorkGroupScrollPosition | undefined,
) {
  leftPosition = position && { ...position, environmentId, threadId };
}

export function workspaceThreadReturnPosition(environmentId: EnvironmentId, threadId: ThreadId) {
  return workspaceThreadReopening(environmentId, threadId) !== null &&
    leftPosition !== undefined &&
    sameThread(leftPosition, { environmentId, threadId })
    ? leftPosition
    : undefined;
}

/** Stops reopening a chat its own screen found archived or deleted. */
export function forgetWorkspaceThread(environmentId: EnvironmentId, threadId: ThreadId) {
  const { threads, ...rest } = selections;
  if (threads && sameThread(threads, { environmentId, threadId })) selections = rest;
  if (reopened && sameThread(reopened, { environmentId, threadId })) reopened = undefined;
}

/** Whether the window lays the workspace out in columns, by the rule the layout itself uses. */
export function workspaceHasColumns() {
  const metrics = currentNativeLayoutMetrics();
  const { width, height } = metrics ?? Dimensions.get("window");
  return deriveLayout({
    width,
    height,
    nativeMetrics: metrics,
    nativeWorkspace: nativeWorkspaceColumnsSupportedFor(metrics),
  }).usesSplitView;
}

export function settingsLinkPage() {
  return REMEMBERS && workspaceHasColumns() ? rememberedSettingsPage(selections) : undefined;
}

export async function launchWorkspaceURL(): Promise<string | null> {
  if (!REMEMBERS) return null;
  const metrics = firstNativeLayoutMetrics(NATIVE_METRICS_TIMEOUT_MS);
  await hydrateWorkspaceSelections();
  const thread = selections.threads;
  if (thread) {
    startOpeningEnvironmentThread(
      thread.environmentId as EnvironmentId,
      thread.threadId as ThreadId,
    );
  }
  await metrics;
  if (!thread || !workspaceHasColumns() || !workspaceSelectionCheck.thread(thread)) return null;
  markWorkspaceThreadReopened(thread);
  // createURL runs encodeURI over its path, which would encode each segment a second time.
  return `${Linking.createURL("/")}threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

export function firstWorkspaceDetailOpen(navigation: RootStackNavigation) {
  const state = rootStackState(navigation);
  if (!state) return false;
  const { workspace, overlays } = workspaceRoutesOf(state.routes.slice(0, state.index + 1));
  const list = (name: string | undefined) => name === "Home" || name === "Settings";
  return overlays.length === 0 && !list(workspace.at(-1)?.name) && list(workspace.at(-2)?.name);
}
