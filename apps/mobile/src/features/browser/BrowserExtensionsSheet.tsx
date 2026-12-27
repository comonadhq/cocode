import {
  extensionPopupStreamUrl,
  type ExtensionPopupStreamTarget,
} from "@cocode/client-runtime/preview/server-browser-stream";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@cocode/contracts/auth";
import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  type BrowserExtensionId,
  type BrowserExtensionListResult,
  type InstalledBrowserExtension,
  isExtensionEligibleProfileId,
} from "@cocode/contracts/browserExtension";
import { DEFAULT_BROWSER_PROFILE_ID } from "@cocode/contracts/browserProfile";
import { managedCapabilityDenial } from "@cocode/contracts/managedPolicy";
import type { PreviewSessionSnapshot } from "@cocode/contracts/preview";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Clipboard from "expo-clipboard";
import { mSource, msg, T, useGT, useMessages, type M } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Image, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useEnvironmentServerConfig } from "../../state/entities";
import { previewEnvironment, usePreviewStreamAccess } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  selectPinnedMobileExtensions,
  useBrowserPinnedExtensionIds,
} from "./useBrowserPinnedExtensionIds";

export interface ActiveMobilePopup {
  readonly popupId: string;
  readonly extensionId: BrowserExtensionId;
  readonly extensionName: string;
  readonly width: number;
  readonly height: number;
}

const EMPTY_EXTENSIONS_QUERY_ATOM = Atom.make<
  AsyncResult.AsyncResult<BrowserExtensionListResult, never>
>(AsyncResult.success({ extensions: [] }));

function formatExtensionError(cause: unknown, resolve: M = mSource): string {
  if (cause instanceof Error && cause.message.trim() !== "") return cause.message;
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const raw = Reflect.get(cause, "message");
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  }
  return resolve(msg("The extension operation failed."));
}

async function runCommand<A, E>(
  call: () => Promise<AtomCommandResult<A, E>>,
  resolve: M = mSource,
): Promise<
  { readonly ok: true; readonly value: A } | { readonly ok: false; readonly message: string }
> {
  try {
    const result = await call();
    if (result._tag === "Failure") {
      return {
        ok: false,
        message: formatExtensionError(squashAtomCommandFailure(result), resolve),
      };
    }
    return { ok: true, value: result.value };
  } catch (cause) {
    return { ok: false, message: formatExtensionError(cause, resolve) };
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function buildPopupStreamDocument(
  wsUrl: string,
  background: string,
  labels: { readonly popup: string; readonly popupInput: string },
): string {
  const safeUrl = JSON.stringify(wsUrl).replace(/</g, "\\u003c");
  const safeBg = JSON.stringify(background).replace(/</g, "\\u003c");
  const popupLabel = escapeHtmlAttr(labels.popup);
  const popupInputLabel = escapeHtmlAttr(labels.popupInput);
  // oxlint-disable-next-line cocode/no-untranslated-copy -- Embedded WebView document for streaming extension popup frames
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: ${background}; }
  body { display: flex; align-items: center; justify-content: center; }
  canvas { max-width: 100%; max-height: 100%; object-fit: contain; touch-action: none; }
  textarea { position: fixed; left: 0; top: 0; width: 1px; height: 1px; opacity: 0; font-size: 16px; }
</style></head><body><canvas id="c" role="img" aria-label="${popupLabel}"></canvas><textarea id="i" aria-label="${popupInputLabel}" autocomplete="off" autocapitalize="none"></textarea><script>
(function(){
  document.body.style.background = ${safeBg};
  var canvas = document.getElementById("c");
  var ctx = canvas.getContext("2d");
  var input = document.getElementById("i");
  var vp = { width: 380, height: 520 };
  var ws = new WebSocket(${safeUrl});
  ws.binaryType = "arraybuffer";
  function post(m) { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
  function send(m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
  window.__pasteText = function(text) { if (text) send({ type: "paste", text: String(text) }); };
  ws.onopen = function() { post({ type: "open" }); };
  ws.onmessage = function(ev) {
    if (ev.data instanceof ArrayBuffer) {
      ws.send(JSON.stringify({ type: "ack" }));
      if (!ev.data.byteLength) return;
      createImageBitmap(new Blob([ev.data], { type: "image/jpeg" })).then(function(bm) {
        if (canvas.width !== bm.width || canvas.height !== bm.height) {
          canvas.width = bm.width;
          canvas.height = bm.height;
        }
        ctx.drawImage(bm, 0, 0);
        bm.close();
        post({ type: "frame" });
      }).catch(function(){});
      return;
    }
    try {
      var msg = JSON.parse(ev.data);
      if (msg && msg.type === "viewport" && typeof msg.width === "number" && typeof msg.height === "number") {
        vp = { width: msg.width, height: msg.height };
      }
    } catch {}
  };
  ws.onclose = function(ev) { post({ type: "closed", code: ev.code }); };
  function toPoint(x, y) {
    var r = canvas.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    return {
      x: Math.max(0, Math.min(vp.width, ((x - r.left) / r.width) * vp.width)),
      y: Math.max(0, Math.min(vp.height, ((y - r.top) / r.height) * vp.height))
    };
  }
  var touchStart = null;
  canvas.addEventListener("touchstart", function(e) {
    var t = e.changedTouches[0];
    if (!t) return;
    touchStart = { x: t.clientX, y: t.clientY, lastY: t.clientY, moved: false };
  }, { passive: true });
  canvas.addEventListener("touchmove", function(e) {
    var t = e.changedTouches[0];
    if (!t || !touchStart) return;
    var dy = touchStart.lastY - t.clientY;
    if (Math.abs(t.clientY - touchStart.y) > 8) touchStart.moved = true;
    touchStart.lastY = t.clientY;
    var pt = toPoint(t.clientX, t.clientY);
    if (pt && touchStart.moved) send({ type: "wheel", x: pt.x, y: pt.y, deltaX: 0, deltaY: dy, modifiers: 0 });
  }, { passive: true });
  canvas.addEventListener("touchend", function(e) {
    var t = e.changedTouches[0];
    var start = touchStart;
    touchStart = null;
    if (!t || !start || start.moved) return;
    var pt = toPoint(t.clientX, t.clientY);
    if (!pt) return;
    send({ type: "mouse", action: "move", x: pt.x, y: pt.y, button: "none", buttons: 0, clickCount: 0, modifiers: 0 });
    send({ type: "mouse", action: "down", x: pt.x, y: pt.y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 });
    send({ type: "mouse", action: "up", x: pt.x, y: pt.y, button: "left", buttons: 0, clickCount: 1, modifiers: 0 });
    input.focus();
  }, { passive: true });
  input.addEventListener("input", function() {
    var v = input.value;
    input.value = "";
    if (v) send({ type: "paste", text: v });
  });
  input.addEventListener("keydown", function(e) {
    if (e.key === "Backspace" || e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      send({ type: "key", action: "down", key: e.key, code: e.code || e.key, keyCode: e.keyCode, modifiers: 0 });
      send({ type: "key", action: "up", key: e.key, code: e.code || e.key, keyCode: e.keyCode, modifiers: 0 });
    }
  });
})();
</script></body></html>`;
}

export interface BrowserExtensionsSheetProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tab: PreviewSessionSnapshot;
  readonly canControlTab: boolean;
  readonly background: string;
  readonly initialPopup?: ActiveMobilePopup | null;
  readonly onClose: () => void;
}

export function BrowserExtensionsSheet(props: BrowserExtensionsSheetProps) {
  const { environmentId, threadId, tab, canControlTab, background, initialPopup, onClose } = props;
  const gt = useGT();
  const m = useMessages();
  const profileId = tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const isIncognito = !isExtensionEligibleProfileId(profileId);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const policyDenial = managedCapabilityDenial(serverConfig?.managedPolicy, "browserExtensions");
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const hasOperatePermission = useAtomValue(
    previewEnvironment.setExtensionsSuspended.permissionAtom(environmentId),
  );
  const hasWritePermission = useAtomValue(
    previewEnvironment.setExtensionEnabled.permissionAtom(environmentId),
  );
  const canOperate = policyDenial === undefined && hasOperatePermission;
  const canWrite = policyDenial === undefined && hasWritePermission;
  const { pinnedIds, togglePinned } = useBrowserPinnedExtensionIds();

  const query = useEnvironmentQuery(
    canRead && !isIncognito
      ? previewEnvironment.listExtensions({ environmentId, input: { profileId } })
      : EMPTY_EXTENSIONS_QUERY_ATOM,
  );
  const setSuspended = useAtomCommand(previewEnvironment.setExtensionsSuspended, {
    reportFailure: false,
  });
  const setEnabled = useAtomCommand(previewEnvironment.setExtensionEnabled, {
    reportFailure: false,
  });
  const triggerAction = useAtomCommand(previewEnvironment.triggerExtensionAction, {
    reportFailure: false,
  });
  const closePopup = useAtomCommand(previewEnvironment.closeExtensionPopup, {
    reportFailure: false,
  });
  const openOptions = useAtomCommand(previewEnvironment.openExtensionOptions, {
    reportFailure: false,
  });

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activePopup, setActivePopup] = useState<ActiveMobilePopup | null>(
    () => initialPopup ?? null,
  );
  const mountedRef = useRef(true);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- tracks mount state so late trigger responses close orphaned popups
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const extensions = query.data?.extensions ?? [];
  const suspended = !isIncognito && query.data?.suspended === true;
  const pinnedExtensions = selectPinnedMobileExtensions({
    extensions,
    pinnedIds,
    suspended,
  });

  const dismissPopup = () => {
    const current = activePopup;
    setActivePopup(null);
    if (current !== null) {
      void closePopup({
        environmentId,
        input: { threadId, tabId: tab.tabId, popupId: current.popupId },
      });
    }
  };

  const handleCloseSheet = () => {
    dismissPopup();
    onClose();
  };

  const handleToggleSuspended = async (nextSuspended: boolean) => {
    if (isIncognito || !canOperate || busyKey !== null) return;
    setErrorMessage(null);
    setBusyKey("hard-stop");
    dismissPopup();
    const outcome = await runCommand(
      () =>
        setSuspended({
          environmentId,
          input: { profileId, suspended: nextSuspended },
        }),
      m,
    );
    setBusyKey(null);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    query.refresh();
  };

  const handleTrigger = async (extension: InstalledBrowserExtension) => {
    if (isIncognito || suspended || !extension.enabled || !canOperate || busyKey !== null) return;
    if (!canControlTab) {
      Dialog.alert(
        gt`Take control first`,
        gt`Take control of the browser tab before running extensions.`,
      );
      return;
    }
    const originTabId = tab.tabId;
    setErrorMessage(null);
    setBusyKey(`trigger:${extension.extensionId}`);
    const outcome = await runCommand(
      () =>
        triggerAction({
          environmentId,
          input: { threadId, tabId: originTabId, extensionId: extension.extensionId },
        }),
      m,
    );
    if (!mountedRef.current) {
      if (outcome.ok && outcome.value.outcome === "popup") {
        void closePopup({
          environmentId,
          input: { threadId, tabId: originTabId, popupId: outcome.value.popup.popupId },
        });
      }
      return;
    }
    setBusyKey(null);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    if (outcome.value.outcome === "popup") {
      setActivePopup({
        popupId: outcome.value.popup.popupId,
        extensionId: extension.extensionId,
        extensionName: extension.name,
        width: outcome.value.popup.width,
        height: outcome.value.popup.height,
      });
    } else {
      handleCloseSheet();
    }
  };

  const handleToggleEnabled = async (extension: InstalledBrowserExtension, enabled: boolean) => {
    if (!canWrite || busyKey !== null) return;
    setErrorMessage(null);
    setBusyKey(`toggle:${extension.extensionId}`);
    const outcome = await runCommand(
      () =>
        setEnabled({
          environmentId,
          input: { profileId, extensionId: extension.extensionId, enabled },
        }),
      m,
    );
    setBusyKey(null);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    query.refresh();
  };

  const handleOpenOptions = async (extension: InstalledBrowserExtension) => {
    if (isIncognito || suspended || !canOperate || busyKey !== null) return;
    setErrorMessage(null);
    setBusyKey(`options:${extension.extensionId}`);
    const outcome = await runCommand(
      () =>
        openOptions({
          environmentId,
          input: { threadId, tabId: tab.tabId, extensionId: extension.extensionId },
        }),
      m,
    );
    setBusyKey(null);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    handleCloseSheet();
  };

  return (
    <Sheet
      title={gt`Extensions`}
      fullHeight={activePopup !== null}
      onClose={handleCloseSheet}
      pages={
        activePopup !== null
          ? [
              {
                key: activePopup.popupId,
                title: activePopup.extensionName,
                onBack: dismissPopup,
                children: (
                  <MobileExtensionPopupStreamView
                    environmentId={environmentId}
                    threadId={threadId}
                    tabId={tab.tabId}
                    popup={activePopup}
                    background={background}
                    onGone={handleCloseSheet}
                  />
                ),
              },
            ]
          : undefined
      }
    >
      <SheetScrollView className="flex-1" contentContainerStyle={{ padding: 16, gap: 16 }}>
        {policyDenial !== undefined ? (
          <View className="rounded-2xl border border-border-subtle bg-secondary p-4">
            <AppText className="text-sm text-foreground-muted">{policyDenial}</AppText>
          </View>
        ) : isIncognito ? (
          <View className="rounded-2xl border border-border-subtle bg-secondary p-4">
            <AppText className="text-sm text-foreground-muted">
              <T>Extensions are disabled in Incognito profiles.</T>
            </AppText>
          </View>
        ) : (
          <>
            <View className="gap-3 rounded-2xl border border-border-subtle bg-secondary p-4">
              <AppText className="text-sm font-cocode-medium text-foreground">
                {suspended ? gt`Extensions are Hard Stopped` : gt`Extension runtime`}
              </AppText>
              <AppText className="text-xs text-foreground-muted">
                {suspended
                  ? gt`All extensions are stopped for this profile. Your per-extension settings are preserved until you resume.`
                  : gt`Stop all extensions immediately for this profile without losing your enabled list.`}
              </AppText>
              <Button
                label={suspended ? gt`Resume extensions` : gt`Hard Stop all extensions`}
                tone={suspended ? "primary" : "danger"}
                fullWidth
                loading={busyKey === "hard-stop"}
                disabled={!canOperate || (busyKey !== null && busyKey !== "hard-stop")}
                onPress={() => void handleToggleSuspended(!suspended)}
              />
            </View>

            {pinnedExtensions.length > 0 ? (
              <View className="gap-2 rounded-2xl border border-border-subtle bg-secondary p-4">
                <AppText className="text-xs font-cocode-medium text-foreground-muted">
                  <T>Pinned</T>
                </AppText>
                <View className="flex-row flex-wrap gap-2">
                  {pinnedExtensions.map((extension) => {
                    const iconUri = extension.action?.defaultIconDataUrl ?? extension.iconDataUrl;
                    const canRun = canOperate && busyKey === null;
                    return (
                      <Pressable
                        key={`pinned:${extension.extensionId}`}
                        accessibilityRole="button"
                        accessibilityLabel={extension.name}
                        disabled={!canRun}
                        onPress={() => void handleTrigger(extension)}
                        className="flex-row items-center gap-2 rounded-full border border-border-subtle bg-sheet px-3 py-2 active:opacity-70"
                      >
                        {iconUri ? (
                          <Image
                            source={{ uri: iconUri }}
                            className="size-4 rounded-sm"
                            accessibilityIgnoresInvertColors
                          />
                        ) : (
                          <SymbolView
                            name={{ ios: "puzzlepiece.extension", android: "build" }}
                            size={14}
                            tintColorClassName="accent-icon"
                          />
                        )}
                        <AppText className="text-xs font-cocode-medium text-foreground">
                          {extension.name}
                        </AppText>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {errorMessage !== null ? (
              <AppText className="text-xs text-danger">{errorMessage}</AppText>
            ) : null}
            {query.error !== null ? (
              <AppText className="text-xs text-danger">{query.error}</AppText>
            ) : null}

            {extensions.length === 0 ? (
              <View className="rounded-2xl border border-border-subtle bg-secondary p-4">
                <AppText className="text-sm text-foreground-muted">
                  <T>No extensions installed in this profile.</T>
                </AppText>
              </View>
            ) : (
              <View className="overflow-hidden rounded-2xl border border-border-subtle bg-secondary">
                {extensions.map((extension, index) => {
                  const iconUri = extension.action?.defaultIconDataUrl ?? extension.iconDataUrl;
                  const canRun = canOperate && !suspended && extension.enabled && busyKey === null;
                  return (
                    <View
                      key={extension.extensionId}
                      className={index > 0 ? "border-t border-border-subtle" : undefined}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={extension.name}
                        disabled={!canRun}
                        onPress={() => void handleTrigger(extension)}
                        className="flex-row items-center gap-3 px-4 pt-3.5 pb-2 active:opacity-70"
                      >
                        {iconUri ? (
                          <Image
                            source={{ uri: iconUri }}
                            className="size-6 rounded-md"
                            accessibilityIgnoresInvertColors
                          />
                        ) : (
                          <View className="size-6 items-center justify-center rounded-md bg-subtle">
                            <SymbolView
                              name={{ ios: "puzzlepiece.extension", android: "build" }}
                              size={16}
                              tintColorClassName="accent-icon"
                            />
                          </View>
                        )}
                        <View className="min-w-0 flex-1">
                          <AppText
                            className={
                              canRun
                                ? "text-base font-cocode-medium text-foreground"
                                : "text-base font-cocode-medium text-foreground-muted"
                            }
                          >
                            {extension.name}
                          </AppText>
                          {extension.loadError ? (
                            <AppText className="text-xs text-danger">{extension.loadError}</AppText>
                          ) : (
                            <AppText className="text-xs text-foreground-muted">
                              {suspended
                                ? gt`Hard Stopped`
                                : extension.enabled
                                  ? gt`Tap to open`
                                  : gt`Disabled`}
                            </AppText>
                          )}
                        </View>
                      </Pressable>
                      <ListToggleRow
                        label={gt`Enabled`}
                        value={extension.enabled}
                        disabled={!canWrite || busyKey !== null}
                        onValueChange={(enabled) => void handleToggleEnabled(extension, enabled)}
                      />
                      <ListToggleRow
                        label={gt`Pin to toolbar`}
                        value={pinnedIds.includes(extension.extensionId)}
                        disabled={busyKey !== null}
                        onValueChange={() => togglePinned(extension.extensionId)}
                      />
                      {extension.optionsPagePath !== undefined ? (
                        <View className="px-4 pb-3">
                          <Button
                            label={gt`Options`}
                            tone="secondary"
                            disabled={!canOperate || suspended || busyKey !== null}
                            onPress={() => void handleOpenOptions(extension)}
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
          </>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

function MobileExtensionPopupStreamView(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly tabId: string;
  readonly popup: ActiveMobilePopup;
  readonly background: string;
  readonly onGone: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const webViewRef = useRef<WebView<object>>(null);
  const { access, error, refresh } = usePreviewStreamAccess(props.environmentId);
  const [hasFrame, setHasFrame] = useState(false);

  const handlePaste = () => {
    void Clipboard.getStringAsync().then(
      (text) => {
        if (text) {
          webViewRef.current?.injectJavaScript(
            `window.__pasteText && window.__pasteText(${JSON.stringify(text)}); true;`,
          );
        }
      },
      () => undefined,
    );
  };

  if (!access) {
    return (
      <View className="flex-1 items-center justify-center gap-3 px-6">
        {error ? (
          <>
            <AppText className="text-center text-sm text-foreground-muted">{error}</AppText>
            <Button label={gt`Retry`} tone="secondary" onPress={refresh} />
          </>
        ) : (
          <AppActivityIndicator colorClassName="accent-icon" />
        )}
      </View>
    );
  }

  const target: ExtensionPopupStreamTarget = {
    access,
    threadId: props.threadId,
    tabId: props.tabId,
    popupId: props.popup.popupId,
    maxWidth: 800,
    maxHeight: 1200,
  };
  const wsUrl = extensionPopupStreamUrl(target);
  const source = {
    html: buildPopupStreamDocument(wsUrl, props.background, {
      popup: props.popup.extensionName,
      popupInput: gt`Extension popup input`,
    }),
    baseUrl: Platform.OS === "android" ? "https://localhost/" : "file:///",
  };

  return (
    <View className="flex-1" style={{ paddingTop: Platform.OS === "ios" ? 76 : 0 }}>
      <View className="relative flex-1">
        <WebView<object>
          ref={webViewRef}
          source={source}
          originWhitelist={["*"]}
          scrollEnabled={false}
          bounces={false}
          mixedContentMode="always"
          allowUniversalAccessFromFileURLs
          keyboardDisplayRequiresUserAction={false}
          style={{ flex: 1, backgroundColor: props.background }}
          onMessage={(event) => {
            try {
              const parsed = JSON.parse(event.nativeEvent.data) as { readonly type?: string };
              if (parsed.type === "frame") setHasFrame(true);
              if (parsed.type === "closed") props.onGone();
            } catch {}
          }}
        />
        {!hasFrame ? (
          <View className="pointer-events-none absolute inset-0 items-center justify-center">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : null}
      </View>
      <View
        className="border-t border-border-subtle bg-sheet px-4 pt-3"
        style={{ paddingBottom: Math.max(16, insets.bottom) }}
      >
        <Button
          label={gt({ context: "verb" })`Paste`}
          tone="secondary"
          fullWidth
          onPress={handlePaste}
        />
      </View>
    </View>
  );
}
