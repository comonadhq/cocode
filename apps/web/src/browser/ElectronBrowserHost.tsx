import { parseScopedThreadKey } from "@cocode/client-runtime/environment";
import { AuthPreviewOperateScope } from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import type {
  DesktopPreviewBridge,
  DesktopPreviewCloseTabRequest,
  DesktopPreviewOpenLinkEvent,
} from "@cocode/contracts/ipc";
import { FILL_PREVIEW_VIEWPORT } from "@cocode/contracts/preview";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@cocode/client-runtime/state/runtime";
import { type ComponentProps, useState, useSyncExternalStore } from "react";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { isElectron } from "~/env";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { closePreviewSession } from "~/components/preview/closePreviewSession";
import { useDesktopHostedPreviewSessions } from "~/components/preview/usePreviewSession";
import {
  applyPreviewServerSnapshot,
  readActivePreviewSessions,
  readThreadPreviewState,
  setActivePreviewTab,
  type ThreadPreviewState,
  updatePreviewServerSnapshot,
  useActivePreviewSessions,
} from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectSelectedRightPanelSurface,
  startPanelOpen,
  useRightPanelStore,
} from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readPreviewTunnelUrl } from "~/state/previewTunnel";
import { useEnvironmentScope } from "~/state/session";

import { readPreviewAnnotationTheme } from "./annotationTheme";
import { resolveBrowserDefaults } from "./browserDefaults";
import { useBrowserPointerStore } from "./browserPointerStore";
import { HostedBrowserWebview } from "./HostedBrowserWebview";
import { openUrlInPreview } from "./openFileInPreview";
import { previewRuntimeFor, rendersServerTabNatively } from "./previewRuntime";
import { previewRuntimeTabId } from "./previewRuntimeTabId";
import {
  resolvePreviewOpenProfileId,
  useThreadEffectiveBrowserProfileId,
} from "./projectBrowserProfile";

const pendingExtensionUrls = new Map<string, string>();
const pendingExtensionUrlListeners = new Set<() => void>();
let pendingExtensionUrlsVersion = 0;

function notifyPendingExtensionUrls(): void {
  pendingExtensionUrlsVersion += 1;
  for (const listener of pendingExtensionUrlListeners) listener();
}

function setPendingExtensionUrl(runtimeTabId: string, url: string): void {
  pendingExtensionUrls.set(runtimeTabId, url);
  notifyPendingExtensionUrls();
}

function consumePendingExtensionUrl(runtimeTabId: string): void {
  if (!pendingExtensionUrls.delete(runtimeTabId)) return;
  notifyPendingExtensionUrls();
}

function usePendingExtensionUrlsVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      pendingExtensionUrlListeners.add(listener);
      return () => {
        pendingExtensionUrlListeners.delete(listener);
      };
    },
    () => pendingExtensionUrlsVersion,
    () => 0,
  );
}

/** Every session this window renders as a hosted webview, in a fixed (non-display) order. */
function hostedBrowserSessions(
  previewByThreadKey: Record<string, ThreadPreviewState>,
  primaryEnvironmentId: EnvironmentId | null,
) {
  const activeSessions = Object.entries(previewByThreadKey).flatMap(([threadKey, previewState]) => {
    const threadRef = parseScopedThreadKey(threadKey);
    return threadRef
      ? Object.values(previewState.sessions)
          .filter(
            (snapshot) =>
              snapshot.runtime !== "server" ||
              rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot),
          )
          .map((snapshot) => ({
            threadRef,
            snapshot,
            runtimeTabId: previewRuntimeTabId(threadRef, previewState.serverEpoch, snapshot.tabId),
            pictureInPicture:
              previewState.desktopByTabId[snapshot.tabId]?.pictureInPicture ?? false,
            zoomFactor: previewState.desktopByTabId[snapshot.tabId]?.zoomFactor ?? 1,
          }))
      : [];
  });
  // Electron destroys a moved webview's guest, so the render order must not follow the server's
  // updatedAt order. Any fixed order works; this one is not a display order.
  return activeSessions.toSorted((left, right) =>
    left.runtimeTabId < right.runtimeTabId ? -1 : left.runtimeTabId > right.runtimeTabId ? 1 : 0,
  );
}

function startAnnotationThemeSync(preview: DesktopPreviewBridge): () => void {
  let lastSerializedTheme = "";
  const syncTheme = () => {
    const theme = readPreviewAnnotationTheme();
    const serializedTheme = JSON.stringify(theme);
    if (serializedTheme === lastSerializedTheme) return;
    lastSerializedTheme = serializedTheme;
    void preview.setAnnotationTheme(theme).catch(() => {
      lastSerializedTheme = "";
    });
  };
  // App services start before the first paint, when the theme styles may not be applied yet.
  const frameId = window.requestAnimationFrame(syncTheme);
  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const headObserver = new MutationObserver(syncTheme);
  headObserver.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return () => {
    window.cancelAnimationFrame(frameId);
    observer.disconnect();
    headObserver.disconnect();
  };
}

async function openDesktopExtensionUrlInPreview(input: {
  readonly threadRef: ScopedThreadRef;
  readonly url: string;
  readonly profileId?: string;
  readonly background?: boolean;
}): Promise<string | null> {
  const threadRef = rightPanelHostRef(input.threadRef);
  const openPanel = startPanelOpen();
  const defaults = await resolveBrowserDefaults().catch(() => null);
  if (defaults === null) return null;
  const runtime = previewRuntimeFor(threadRef.environmentId);
  const profileId = await resolvePreviewOpenProfileId({
    threadRef,
    defaults,
    runtime,
    explicitProfileId: input.profileId,
  });
  const previousActiveTabId = readThreadPreviewState(threadRef).activeTabId;
  const selectedSurface = () =>
    selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.id ??
    null;
  const surfaceBeforeOpen = selectedSurface();
  // Open an idle tab on the server so preview.open keeps HTTP(S)-only URL validation;
  // HostedBrowserWebview navigates the newly leased desktop tab to the authorized extension URL.
  const result = await runAtomCommand(appAtomRegistry, previewEnvironment.open, {
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      viewport: defaults.viewport,
      ...(profileId === undefined ? {} : { profileId }),
      ...(runtime === undefined
        ? {}
        : { runtime, zoomFactor: defaults.zoomFactor, colorScheme: defaults.appearance }),
    },
  });
  if (result._tag !== "Success") return null;
  const snapshot = result.value;
  const serverEpoch = readThreadPreviewState(threadRef).serverEpoch;
  const runtimeTabId = previewRuntimeTabId(threadRef, serverEpoch, snapshot.tabId);
  setPendingExtensionUrl(runtimeTabId, input.url);
  if (input.background) {
    updatePreviewServerSnapshot(threadRef, snapshot);
    if (
      previousActiveTabId &&
      readThreadPreviewState(threadRef).activeTabId === snapshot.tabId &&
      selectedSurface() === surfaceBeforeOpen
    ) {
      setActivePreviewTab(threadRef, previousActiveTabId);
    }
    return runtimeTabId;
  }
  applyPreviewServerSnapshot(threadRef, snapshot);
  openPanel(() => useRightPanelStore.getState().openBrowser(threadRef, snapshot.tabId));
  return runtimeTabId;
}

function openLinkInPreview({
  tabId,
  url,
  background,
  requestId,
}: DesktopPreviewOpenLinkEvent): void {
  const preview = window.desktopBridge?.preview;
  const resolveOpen = (createdRuntimeTabId: string | null) => {
    if (requestId !== undefined) {
      void preview?.resolveOpenLink?.(requestId, createdRuntimeTabId);
    }
  };
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === tabId);
  if (!source) {
    resolveOpen(null);
    return;
  }
  if (url.startsWith("chrome-extension://")) {
    void openDesktopExtensionUrlInPreview({
      threadRef: source.threadRef,
      url,
      ...(source.snapshot.profileId === undefined ? {} : { profileId: source.snapshot.profileId }),
      ...(background === undefined ? {} : { background }),
    }).then(resolveOpen, () => resolveOpen(null));
    return;
  }
  let createdRuntimeTabId: string | null = null;
  void openUrlInPreview({
    threadRef: source.threadRef,
    url,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    profileId: source.snapshot.profileId,
    background,
    onOpened: (snapshot, hostThreadRef) => {
      const serverEpoch = readThreadPreviewState(hostThreadRef).serverEpoch;
      createdRuntimeTabId = previewRuntimeTabId(hostThreadRef, serverEpoch, snapshot.tabId);
    },
  }).then(
    (result) => resolveOpen(result._tag === "Success" ? createdRuntimeTabId : null),
    () => resolveOpen(null),
  );
}

async function closeTabInPreview({
  requestId,
  tabId,
}: DesktopPreviewCloseTabRequest): Promise<void> {
  const preview = window.desktopBridge?.preview;
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === tabId);
  if (!source) {
    void preview?.resolveCloseTab?.(requestId, false);
    return;
  }
  const result = await closePreviewSession({
    closePreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.close, input),
    keepMounted: true,
    snapshot: source.snapshot,
    tabId: source.snapshot.tabId,
    threadRef: source.threadRef,
  });
  if (result._tag === "Success") {
    useRightPanelStore
      .getState()
      .closeSurfaces(source.threadRef, [`browser:${source.snapshot.tabId}`]);
  }
  void preview?.resolveCloseTab?.(requestId, result._tag === "Success");
}

/** App-lifetime listeners for the desktop preview bridge: annotation theme, agent pointer, links. */
export function startElectronBrowserHost(): () => void {
  const preview = window.desktopBridge?.preview;
  if (!preview) return () => {};
  const disposers = [
    startAnnotationThemeSync(preview),
    preview.onPointerEvent((event) => {
      useBrowserPointerStore.getState().apply(event);
    }),
    preview.onOpenLink(openLinkInPreview),
    ...(preview.onCloseTab
      ? [
          preview.onCloseTab((request) => {
            void closeTabInPreview(request);
          }),
        ]
      : []),
    preview.onTunnelAccessRequest(({ requestId, environmentId }) => {
      void readPreviewTunnelUrl(environmentId).then((url) =>
        preview.resolveTunnelAccess(requestId, url),
      );
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export function ElectronBrowserHost() {
  const previewByThreadKey = useActivePreviewSessions();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  usePendingExtensionUrlsVersion();
  useDesktopHostedPreviewSessions(primaryEnvironmentId);
  const sessions = hostedBrowserSessions(previewByThreadKey, primaryEnvironmentId);

  if (!isElectron) return null;
  return (
    <div className="contents" data-electron-browser-host>
      {sessions.map(({ threadRef, snapshot, runtimeTabId, pictureInPicture, zoomFactor }) => {
        const url = snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
        const pendingExtensionUrl = pendingExtensionUrls.get(runtimeTabId);
        return (
          <AuthorizedBrowserWebview
            key={runtimeTabId}
            threadRef={threadRef}
            tabId={snapshot.tabId}
            runtimeTabId={runtimeTabId}
            initialUrl={url}
            pendingExtensionUrl={pendingExtensionUrl}
            onConsumePendingExtensionUrl={consumePendingExtensionUrl}
            viewport={snapshot.viewport ?? FILL_PREVIEW_VIEWPORT}
            pictureInPicture={pictureInPicture}
            profileId={snapshot.profileId}
            zoomFactor={zoomFactor}
            serverDriven={snapshot.runtime === "server"}
            {...(snapshot.runtime === "server"
              ? {
                  serverRendering: {
                    colorScheme: snapshot.colorScheme ?? "system",
                    zoomFactor: snapshot.zoomFactor ?? 1,
                  },
                }
              : {})}
          />
        );
      })}
    </div>
  );
}

function AuthorizedBrowserWebview(props: ComponentProps<typeof HostedBrowserWebview>) {
  const canOperatePreview = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthPreviewOperateScope,
  );
  const profileId = useTabProfileId(props.threadRef, props.profileId);
  return canOperatePreview && profileId !== undefined ? (
    <HostedBrowserWebview {...props} profileId={profileId} />
  ) : null;
}

// Latch after hydration: Electron fixes the partition when the guest attaches.
function useTabProfileId(
  threadRef: ScopedThreadRef,
  profileId: string | undefined,
): string | undefined {
  const hydrated = useClientSettingsHydrated();
  const [fallback, setFallback] = useState<string | undefined>(undefined);
  const needsFallback = profileId === undefined && fallback === undefined;
  const resolution = useThreadEffectiveBrowserProfileId(threadRef, needsFallback);
  if (needsFallback && hydrated && resolution.ready) {
    setFallback(resolution.profileId);
  }
  return profileId ?? fallback;
}
