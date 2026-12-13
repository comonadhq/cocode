import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@cocode/client-runtime/environment";
import type {
  DeviceServiceState,
  DeviceSession,
  EnvironmentId,
  PreviewSessionSnapshot,
  ScopedThreadRef,
  ThreadId,
} from "@cocode/contracts";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import { getClientSettings } from "../../hooks/useSettings";
import {
  browserMiniPlayerSource,
  type PreviewMiniPlayerSource,
  usePreviewMiniPlayerStore,
} from "../../previewMiniPlayerStore";
import {
  previewNavStatus,
  previewStateAtom,
  previewThreadRefsAtom,
  setActivePreviewTab,
  type ThreadPreviewState,
} from "../../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { deviceEnvironment } from "../../state/device";
import { readEnvironmentSupportsServerBrowser } from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { environmentServerConfigsAtom } from "../../state/server";

function dockFloatingBrowser(threadRef: ScopedThreadRef): void {
  const miniPlayer = usePreviewMiniPlayerStore.getState();
  const source = miniPlayer.byThreadKey[scopedThreadKey(threadRef)]?.source;
  if (source?.kind !== "browser") return;
  const active = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  if (active?.kind === "preview" && active.resourceId === source.tabId) miniPlayer.close(threadRef);
}

/**
 * Shows browsers an agent or another client revealed for a thread: floating
 * over chat, or focusing an existing panel tab when the reveal is forced.
 */
export function revealServerTabs(
  threadRef: ScopedThreadRef,
  sessions: ReadonlyArray<PreviewSessionSnapshot>,
  options: { readonly autoShowFloatingPreview: boolean },
): void {
  if (!readEnvironmentSupportsServerBrowser(threadRef.environmentId)) return;
  for (const session of sessions) {
    const force = session.revealRequest?.force === true;
    if (!options.autoShowFloatingPreview && !force) continue;
    const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    const surface = panel?.surfaces.find(
      (surface) => surface.kind === "preview" && surface.resourceId === session.tabId,
    );
    if (surface && force) {
      useRightPanelStore.getState().revealSurface(threadRef, surface.id);
      setActivePreviewTab(threadRef, session.tabId);
      dockFloatingBrowser(threadRef);
    } else if (!surface || !panel?.isOpen) {
      usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(session.tabId));
    }
  }
}

function hiddenBrowserTab(session: PreviewSessionSnapshot, state: ThreadPreviewState) {
  return (
    (session.runtime === "server" && session.reveal === false) ||
    state.suppressedTabIds.has(session.tabId) ||
    state.closingTabIds.has(session.tabId)
  );
}

export function panelBrowserTabId(
  state: ThreadPreviewState,
  selected: string | null,
): string | null {
  const visible = (id: string | null) => {
    const session = id ? state.sessions[id] : undefined;
    return session && !hiddenBrowserTab(session, state) ? session.tabId : null;
  };
  return (
    visible(state.activeTabId) ??
    visible(selected) ??
    Object.values(state.sessions).findLast((session) => !hiddenBrowserTab(session, state))?.tabId ??
    null
  );
}

/**
 * Keeps a thread's browser panel tabs and floating browser in step with its
 * preview sessions. Server-hosted sessions are only complete once the first
 * list has loaded; before that, a missing session is not a closed one.
 */
export function followPreviewSessions(
  threadRef: ScopedThreadRef,
  state: ThreadPreviewState,
  previous?: ThreadPreviewState,
): void {
  if (readEnvironmentSupportsServerBrowser(threadRef.environmentId) && !state.listLoaded) return;
  const sessions = Object.values(state.sessions);
  const openerTabIds = new Map<string, string>();
  for (const closed of Object.values(previous?.sessions ?? {})) {
    const opener = closed.openerTabId ? state.sessions[closed.openerTabId] : undefined;
    if (opener && !state.sessions[closed.tabId] && !hiddenBrowserTab(opener, state))
      openerTabIds.set(closed.tabId, opener.tabId);
  }
  const panelSurface = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const panelTabId = panelSurface?.kind === "preview" ? panelSurface.resourceId : null;
  useRightPanelStore.getState().reconcileBrowserSurfaces(
    threadRef,
    sessions.map((session) => session.tabId),
    new Set(
      sessions
        .filter((session) => hiddenBrowserTab(session, state))
        .map((session) => session.tabId),
    ),
    openerTabIds,
  );
  if (panelTabId && !state.sessions[panelTabId]) {
    const next = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    );
    if (next?.kind === "preview" && next.resourceId)
      setActivePreviewTab(threadRef, next.resourceId);
  }
  const miniPlayer = usePreviewMiniPlayerStore.getState();
  const source = miniPlayer.byThreadKey[scopedThreadKey(threadRef)]?.source;
  if (source?.kind === "browser" && !state.sessions[source.tabId]) {
    const openerTabId = openerTabIds.get(source.tabId);
    if (openerTabId) miniPlayer.open(threadRef, browserMiniPlayerSource(openerTabId));
    else miniPlayer.close(threadRef);
  }
  dockFloatingBrowser(threadRef);
}

/**
 * Server tabs that are new, or carry a new reveal request, since `previous`.
 * Nothing is fresh until the first list has loaded: that list is the baseline,
 * so a reload never reopens previews the user dismissed. A tab this client was
 * closing comes back without a reveal if the close fails.
 */
function freshlyRevealedServerTabs(
  previous: ThreadPreviewState,
  next: ThreadPreviewState,
): ReadonlyArray<PreviewSessionSnapshot> {
  if (!previous.listLoaded || previous.sessions === next.sessions) return [];
  return Object.values(next.sessions).filter((session) => {
    if (session.runtime !== "server" || session.reveal !== true) return false;
    if (previous.suppressedTabIds.has(session.tabId) || next.closingTabIds.has(session.tabId))
      return false;
    const before = previous.sessions[session.tabId];
    const requested = session.revealRequest;
    return requested ? before?.revealRequest?.id !== requested.id : before === undefined;
  });
}

function followThread(threadKey: string, threadRef: ScopedThreadRef): () => void {
  const atom = previewStateAtom(threadKey);
  let previous = appAtomRegistry.get(atom);
  return appAtomRegistry.subscribe(atom, (next) => {
    const before = previous;
    previous = next;
    // Reveals run first so a revealed tab floats before it gains a panel tab.
    const revealed = freshlyRevealedServerTabs(before, next);
    if (revealed.length > 0) {
      revealServerTabs(threadRef, revealed, {
        autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
      });
    }
    if (
      before.sessions !== next.sessions ||
      before.listLoaded !== next.listLoaded ||
      before.closingTabIds !== next.closingTabIds
    ) {
      followPreviewSessions(threadRef, next, before);
    }
  });
}

// `openedAt` tells a session apart from one that ended and reopened on the same device while
// this client was disconnected.
const sessionKey = (session: DeviceSession) =>
  JSON.stringify([session.threadId, session.hostId, session.deviceId, session.openedAt]);

/**
 * Per environment: the device sessions seen in the last snapshot. The first
 * snapshot is a baseline, so persisted tabs restore themselves and existing
 * sessions never resurrect tabs the user closed. Baselines outlive a
 * disconnect, so a device an agent opened during the gap still shows.
 */
const deviceSessionBaselines = new Map<EnvironmentId, Set<string>>();
const pendingDeviceOpens = new Map<string, { count: number; reveals: Map<string, () => void> }>();

function deviceOpenScope(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  device: Pick<DeviceSession, "hostId" | "platform">,
) {
  return JSON.stringify([environmentId, threadId, device.hostId, device.platform]);
}

export function trackUserDeviceOpen(
  ref: ScopedThreadRef,
  device: Pick<DeviceSession, "hostId" | "platform">,
) {
  const key = deviceOpenScope(ref.environmentId, ref.threadId, device);
  const pending = pendingDeviceOpens.get(key) ?? {
    count: 0,
    reveals: new Map<string, () => void>(),
  };
  pending.count++;
  pendingDeviceOpens.set(key, pending);
  return (session: DeviceSession | undefined) => {
    const live = deviceSessionBaselines.get(ref.environmentId);
    if (session) {
      const id = sessionKey(session);
      pending.reveals.delete(id);
      live?.add(id);
    }
    if (--pending.count > 0) return;
    pendingDeviceOpens.delete(key);
    for (const [id, reveal] of pending.reveals) if (live?.has(id)) reveal();
  };
}

function hasLiveSession(
  state: DeviceServiceState,
  threadId: ThreadId,
  target: { readonly hostId: string; readonly deviceId: string },
): boolean {
  return state.sessions.some(
    (session) =>
      session.threadId === threadId &&
      session.hostId === target.hostId &&
      session.deviceId === target.deviceId,
  );
}

/**
 * A device the agent opens floats over its thread's chat, or becomes a panel tab
 * when floating previews are off; sheet layouts get neither. A session without a
 * device summary yet stays out of the baseline so a later snapshot opens it.
 * Floating devices whose session ended close here.
 */
export function applyDeviceSnapshot(
  environmentId: EnvironmentId,
  state: DeviceServiceState,
  options: { readonly sheetLayout: boolean; readonly autoShowFloatingPreview: boolean },
): void {
  const deviceFor = (session: DeviceSession) =>
    state.devices.find((entry) => entry.hostId === session.hostId && entry.id === session.deviceId);

  const previous = deviceSessionBaselines.get(environmentId);
  deviceSessionBaselines.set(
    environmentId,
    new Set(
      state.sessions
        .filter((session) => previous?.has(sessionKey(session)) || deviceFor(session) !== undefined)
        .map(sessionKey),
    ),
  );

  const miniPlayer = usePreviewMiniPlayerStore.getState();
  for (const [threadKey, entry] of Object.entries(miniPlayer.byThreadKey)) {
    if (entry.source.kind !== "device") continue;
    const ref = parseScopedThreadKey(threadKey);
    if (ref?.environmentId === environmentId && !hasLiveSession(state, ref.threadId, entry.source))
      miniPlayer.close(ref);
  }

  if (!previous || options.sheetLayout) return;
  for (const session of state.sessions) {
    if (previous.has(sessionKey(session))) continue;
    const device = deviceFor(session);
    if (!device) continue;
    const reveal = () => {
      const threadRef = scopeThreadRef(environmentId, session.threadId);
      const target = {
        hostId: session.hostId,
        deviceId: session.deviceId,
        platform: device.platform,
        name: device.name,
      };
      if (options.autoShowFloatingPreview) {
        usePreviewMiniPlayerStore.getState().open(threadRef, { kind: "device", ...target });
        return;
      }
      const existing = useRightPanelStore
        .getState()
        .byThreadKey[scopedThreadKey(threadRef)]?.surfaces.some(
          (surface) =>
            surface.kind === "device" &&
            surface.target?.hostId === session.hostId &&
            surface.target.deviceId === session.deviceId,
        );
      if (existing) return;
      useRightPanelStore.getState().openDevice(threadRef, target, true);
    };
    const pending = pendingDeviceOpens.get(
      deviceOpenScope(environmentId, session.threadId, session),
    );
    if (pending) pending.reveals.set(sessionKey(session), reveal);
    else reveal();
  }
}

/**
 * Floats a device panel tab over chat. A tab whose device session already
 * ended has nothing to stream, so it only closes the panel. Before the first
 * device snapshot the tab floats, and that snapshot closes it if needed.
 */
function floatDeviceSurface(
  threadRef: ScopedThreadRef,
  source: Extract<PreviewMiniPlayerSource, { kind: "device" }>,
  state: DeviceServiceState | null,
): void {
  if (state !== null && !hasLiveSession(state, threadRef.threadId, source)) return;
  usePreviewMiniPlayerStore.getState().open(threadRef, source);
}

/** Floats a browser panel tab over chat, unless it never navigated. */
function floatBrowserSurface(
  threadRef: ScopedThreadRef,
  tabId: string,
  state: ThreadPreviewState,
): void {
  const snapshot = state.sessions[tabId] ?? null;
  if (previewNavStatus(snapshot, state.desktopByTabId[tabId] ?? null)._tag === "Idle") return;
  usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(tabId));
}

/** Floats a panel's browser or device as the panel closes, when Auto-show floating preview is on. */
export function floatPanelSurfaceOnClose(
  threadRef: ScopedThreadRef,
  source: PreviewMiniPlayerSource,
  options: {
    readonly autoShowFloatingPreview: boolean;
    readonly previewState: ThreadPreviewState;
    readonly deviceState: DeviceServiceState | null;
  },
): void {
  if (!options.autoShowFloatingPreview) return;
  if (source.kind === "browser") {
    floatBrowserSurface(threadRef, source.tabId, options.previewState);
  } else {
    floatDeviceSurface(threadRef, source, options.deviceState);
  }
}

export function resetDeviceSessionBaselinesForTests(): void {
  deviceSessionBaselines.clear();
  pendingDeviceOpens.clear();
}

interface DeviceSettings {
  readonly settings: {
    readonly enableDeviceSupport: boolean;
    readonly enableAgentDeviceAccess: boolean;
  };
}
export function shouldWatchEnvironmentDevices(
  config: DeviceSettings | undefined,
  hasFloatingDevice: boolean,
): boolean {
  return (
    hasFloatingDevice ||
    (config?.settings.enableDeviceSupport === true &&
      config.settings.enableAgentDeviceAccess === true)
  );
}

function watchEnvironmentDevices(environmentId: EnvironmentId): () => void {
  return appAtomRegistry.subscribe(
    deviceEnvironment.state({ environmentId, input: {} }),
    (result) => {
      const state = AsyncResult.getOrElse(result, () => null);
      if (state === null) return;
      applyDeviceSnapshot(environmentId, state, {
        sheetLayout: window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches,
        autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
      });
    },
    { immediate: true },
  );
}

export function startEnvironmentDeviceWatches(deps: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, DeviceSettings>>;
  readonly watchEnvironment: (environmentId: EnvironmentId) => () => void;
}): () => void {
  const watchedEnvironments = new Map<EnvironmentId, () => void>();
  let syncing = false;
  let needsResync = false;
  let disposed = false;

  const syncWatchedEnvironments = () => {
    if (disposed) return;
    if (syncing) {
      needsResync = true;
      return;
    }
    syncing = true;
    try {
      do {
        if (disposed) return;
        needsResync = false;
        const connectedIds = deps.registry.get(deps.connectedEnvironmentIdsAtom);
        const serverConfigs = deps.registry.get(deps.serverConfigsAtom);
        const floatingEnvironments = new Set<EnvironmentId>();
        for (const [threadKey, entry] of Object.entries(
          usePreviewMiniPlayerStore.getState().byThreadKey,
        )) {
          if (entry.source.kind !== "device") continue;
          const ref = parseScopedThreadKey(threadKey);
          if (ref !== null) floatingEnvironments.add(ref.environmentId);
        }
        const desired = new Set<EnvironmentId>();
        for (const environmentId of connectedIds) {
          if (
            shouldWatchEnvironmentDevices(
              serverConfigs.get(environmentId),
              floatingEnvironments.has(environmentId),
            )
          ) {
            desired.add(environmentId);
          }
        }
        for (const [environmentId, stop] of watchedEnvironments) {
          if (desired.has(environmentId)) continue;
          watchedEnvironments.delete(environmentId);
          stop();
          if (disposed) return;
          if (needsResync) break;
        }
        if (needsResync) continue;
        for (const environmentId of deviceSessionBaselines.keys()) {
          if (
            !shouldWatchEnvironmentDevices(
              serverConfigs.get(environmentId),
              floatingEnvironments.has(environmentId),
            )
          ) {
            deviceSessionBaselines.delete(environmentId);
          }
        }
        for (const environmentId of desired) {
          if (watchedEnvironments.has(environmentId)) continue;
          const stop = deps.watchEnvironment(environmentId);
          if (disposed) {
            stop();
            return;
          }
          watchedEnvironments.set(environmentId, stop);
          if (needsResync) break;
        }
      } while (needsResync);
    } finally {
      syncing = false;
      needsResync = false;
    }
  };
  const stopEnvironments = deps.registry.subscribe(
    deps.connectedEnvironmentIdsAtom,
    syncWatchedEnvironments,
  );
  const stopConfigs = deps.registry.subscribe(deps.serverConfigsAtom, syncWatchedEnvironments);
  const stopMiniPlayers = usePreviewMiniPlayerStore.subscribe(syncWatchedEnvironments);
  syncWatchedEnvironments();
  return () => {
    disposed = true;
    stopEnvironments();
    stopConfigs();
    stopMiniPlayers();
    for (const stop of watchedEnvironments.values()) stop();
    watchedEnvironments.clear();
  };
}

export function startAgentOpenedPreviews(): () => void {
  const followed = new Map<string, () => void>();
  const followNewThreads = (refs: ReadonlyMap<string, ScopedThreadRef>) => {
    for (const [threadKey, threadRef] of refs) {
      if (!followed.has(threadKey)) followed.set(threadKey, followThread(threadKey, threadRef));
    }
  };
  const stopIndex = appAtomRegistry.subscribe(previewThreadRefsAtom, followNewThreads, {
    immediate: true,
  });
  const stopDeviceWatches = startEnvironmentDeviceWatches({
    registry: appAtomRegistry,
    connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
    serverConfigsAtom: environmentServerConfigsAtom,
    watchEnvironment: watchEnvironmentDevices,
  });
  return () => {
    stopIndex();
    stopDeviceWatches();
    for (const stop of followed.values()) stop();
  };
}
