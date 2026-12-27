import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import * as Dialog from "../../components/ui/Dialog";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthOrchestrationReadScope } from "@cocode/contracts/auth";
import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  type BrowserExtensionListResult,
  type InstalledBrowserExtension,
  isExtensionEligibleProfileId,
} from "@cocode/contracts/browserExtension";
import { DEFAULT_BROWSER_PROFILE_ID } from "@cocode/contracts/browserProfile";
import { managedCapabilityDenial } from "@cocode/contracts/managedPolicy";
import { normalizePreviewUrl, previewPdfAssetUrl } from "@cocode/shared/preview";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Image, Platform, Pressable, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useAppForeground } from "../../lib/appState";

import { useEnvironmentServerConfig } from "../../state/entities";
import {
  previewEnvironment,
  refreshThreadPreviewTabs,
  useThreadPreviewRefreshCount,
  useThreadServerBrowserTabs,
} from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { BrowserChrome } from "./BrowserBar";
import { type ActiveMobilePopup, BrowserExtensionsSheet } from "./BrowserExtensionsSheet";
import { BrowserTabMenu } from "./BrowserTabMenu";
import { browserTabTitle, browserTabUrl } from "./browserTabs";
import { useBrowserPreviewTabReconciliation } from "./useBrowserPreviewTabReconciliation";
import {
  MOBILE_TOOLBAR_MAX_PINNED_ACTIONS,
  MOBILE_TOOLBAR_PINNED_MIN_WIDTH,
  selectPinnedMobileExtensions,
  settleExtensionTriggerForTab,
  useBrowserPinnedExtensionIds,
} from "./useBrowserPinnedExtensionIds";
import {
  PreviewStreamWebView,
  type PreviewPictureInPictureState,
  type PreviewStreamRef,
} from "./PreviewStreamWebView";

const NO_PICTURE_IN_PICTURE: PreviewPictureInPictureState = { supported: false, active: false };
const EMPTY_EXTENSIONS_QUERY_ATOM = Atom.make<
  AsyncResult.AsyncResult<BrowserExtensionListResult, never>
>(AsyncResult.success({ extensions: [] }));

type BrowserPreviewRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  readonly tabId?: string;
}>;

export function BrowserPreviewRouteScreen({ route }: BrowserPreviewRouteScreenProps) {
  const navigation = useNavigation();
  const onClose = () => navigation.goBack();
  const { environmentId, threadId } = route.params;
  if (!environmentId?.trim() || !threadId?.trim()) {
    return <BrowserUnavailableScreen onClose={onClose} />;
  }
  return (
    <BrowserPreviewScreen
      key={`${environmentId}:${threadId}:${route.params.tabId ?? ""}`}
      environmentId={EnvironmentId.make(environmentId)}
      threadId={ThreadId.make(threadId)}
      initialTabId={route.params.tabId ?? null}
      onClose={onClose}
    />
  );
}

function BrowserUnavailableScreen({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  return (
    <View
      className="flex-1 bg-sheet"
      style={{ paddingTop: contentTopInset, paddingBottom: insets.bottom }}
    >
      <SheetHeader
        title={gt({ context: "screen title" })`Browser`}
        onClose={onClose}
        accessibilityLabel={gt`Close browser`}
      />
    </View>
  );
}

function BrowserPreviewScreen({
  environmentId,
  threadId,
  initialTabId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly initialTabId: string | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const { themeVariables } = useAppearancePreferences();
  const prepared = usePreparedConnection(environmentId);
  const httpBaseUrl = Option.isSome(prepared) ? prepared.value.httpBaseUrl : null;
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const [pictureInPicture, setPictureInPicture] = useState(NO_PICTURE_IN_PICTURE);
  const [streaming, setStreaming] = useState(false);
  const [canControl, setCanControl] = useState(false);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [initialExtensionPopup, setInitialExtensionPopup] = useState<ActiveMobilePopup | null>(
    null,
  );
  const { width: windowWidth } = useWindowDimensions();
  const streamRef = useRef<PreviewStreamRef>(null);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const canReadExtensions = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const hasOperateExtensionsPermission = useAtomValue(
    previewEnvironment.setExtensionsSuspended.permissionAtom(environmentId),
  );
  const canOperateExtensions =
    managedCapabilityDenial(serverConfig?.managedPolicy, "browserExtensions") === undefined &&
    hasOperateExtensionsPermission;
  const triggerExtensionAction = useAtomCommand(previewEnvironment.triggerExtensionAction, {
    reportFailure: false,
  });
  const closeExtensionPopup = useAtomCommand(previewEnvironment.closeExtensionPopup, {
    reportFailure: false,
  });
  const mountedRef = useRef(true);
  const tabGenerationRef = useRef(0);
  const activeTabIdRef = useRef<string | null>(null);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- tracks mount state so late pinned triggers close orphaned popups
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      tabGenerationRef.current += 1;
    };
  }, []);
  const { pinnedIds } = useBrowserPinnedExtensionIds();
  const { tabs, loaded } = useThreadServerBrowserTabs({ environmentId, threadId, enabled: true });
  const refreshCount = useThreadPreviewRefreshCount({ environmentId, threadId });
  const { tab, tabId, selectTab } = useBrowserPreviewTabReconciliation({
    initialTabId,
    tabs,
    loaded,
    refreshCount,
    focused,
    onRefresh: () => refreshThreadPreviewTabs(environmentId, threadId),
    onClose,
    onTabChanged: () => {
      tabGenerationRef.current += 1;
      setPictureInPicture(NO_PICTURE_IN_PICTURE);
      setExtensionsOpen(false);
      setInitialExtensionPopup(null);
    },
  });
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- mirrors latest active tab id for async pinned extension trigger staleness checks
  useEffect(() => {
    activeTabIdRef.current = tabId;
  }, [tabId]);
  const pdfUri =
    tab?.navStatus._tag === "Success" ? previewPdfAssetUrl(tab.navStatus.url, httpBaseUrl) : null;
  const onPictureInPicture = (state: PreviewPictureInPictureState, detail?: string) => {
    setPictureInPicture({ supported: state.supported, active: state.active });
    if (detail) Dialog.alert(resolveMessage(msg("Picture in picture is unavailable")), detail);
  };
  const live = (focused && foreground) || pictureInPicture.active;

  const ready = streaming && canControl;
  const command: PreviewStreamRef["command"] = (input) => streamRef.current?.command(input);
  const activeProfileId = tab?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const supportsExtensions =
    serverConfig?.environment.capabilities.serverBrowserExtensions === true &&
    tab != null &&
    isExtensionEligibleProfileId(activeProfileId);
  const showPinnedInToolbar = supportsExtensions && windowWidth >= MOBILE_TOOLBAR_PINNED_MIN_WIDTH;
  const extensionsQuery = useEnvironmentQuery(
    showPinnedInToolbar && canReadExtensions
      ? previewEnvironment.listExtensions({ environmentId, input: { profileId: activeProfileId } })
      : EMPTY_EXTENSIONS_QUERY_ATOM,
  );
  const toolbarPinnedExtensions = showPinnedInToolbar
    ? selectPinnedMobileExtensions({
        extensions: extensionsQuery.data?.extensions ?? [],
        pinnedIds,
        suspended: extensionsQuery.data?.suspended === true,
        maxCount: MOBILE_TOOLBAR_MAX_PINNED_ACTIONS,
      })
    : [];
  const handleTriggerPinnedExtension = async (extension: InstalledBrowserExtension) => {
    if (!tab || !canOperateExtensions) return;
    if (!ready) {
      Dialog.alert(
        gt`Take control first`,
        gt`Take control of the browser tab before running extensions.`,
      );
      return;
    }
    const originTabId = tab.tabId;
    const originGeneration = tabGenerationRef.current;
    const result = await triggerExtensionAction({
      environmentId,
      input: { threadId, tabId: originTabId, extensionId: extension.extensionId },
    });
    const settled = settleExtensionTriggerForTab({
      originTabId,
      currentTabId: activeTabIdRef.current,
      originGeneration,
      currentGeneration: tabGenerationRef.current,
      mounted: mountedRef.current,
      result,
      onCloseStalePopup: (staleTabId, popupId) => {
        void closeExtensionPopup({
          environmentId,
          input: { threadId, tabId: staleTabId, popupId },
        });
      },
    });
    if (settled.kind === "stale" || settled.kind === "clicked") return;
    if (settled.kind === "failed") {
      Dialog.alert(extension.name, resolveMessage(msg("The extension operation failed.")));
      return;
    }
    setInitialExtensionPopup({
      popupId: settled.popup.popupId,
      extensionId: extension.extensionId,
      extensionName: extension.name,
      width: settled.popup.width,
      height: settled.popup.height,
    });
    setExtensionsOpen(true);
  };
  const showPictureInPicture =
    // Android WebView cannot play video in picture in picture.
    Platform.OS === "ios" &&
    pictureInPicture.supported &&
    (pictureInPicture.active || pdfUri === null);

  return (
    // The route spans the Duo's rail, so the screen insets its own sides.
    <SafeAreaView
      edges={["left", "right"]}
      style={{ flex: 1, backgroundColor: themeVariables["--color-sheet-solid"] }}
    >
      <BrowserChrome
        key={tab ? `address:${tab.tabId}` : "address"}
        scrollsUnderBar={false}
        bar={{
          url: tab ? browserTabUrl(tab) : "",
          editable: ready,
          canGoBack: ready && (tab?.canGoBack ?? false),
          onClose,
          onBack: () => command({ type: "history", delta: -1 }),
          onReload: () => command({ type: "reload" }),
          onSubmit: (value) => {
            const url = normalizedOrNull(value);
            if (url === null)
              Dialog.alert(
                resolveMessage(msg("Could not open this address")),
                resolveMessage(msg("Enter an http or https URL.")),
              );
            else command({ type: "navigate", url });
          },
          trailing: (
            <>
              {showPictureInPicture ? (
                <ControlPill
                  icon={{
                    ios: pictureInPicture.active ? "pip.exit" : "pip.enter",
                    android: "visibility",
                  }}
                  accessibilityLabel={
                    pictureInPicture.active ? gt`Exit picture in picture` : gt`Picture in picture`
                  }
                  onPress={() => streamRef.current?.togglePictureInPicture()}
                />
              ) : null}
              {tabs.length > 1 ? (
                <Menu
                  accessible
                  accessibilityLabel={gt({ context: "browser tabs menu" })`Tabs`}
                  accessibilityRole="button"
                  actions={tabs.map((entry) => ({
                    id: entry.tabId,
                    title: browserTabTitle(entry, resolveMessage),
                    subtitle: browserTabUrl(entry),
                    state: entry.tabId === tabId ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => selectTab(nativeEvent.event)}
                >
                  <ControlPill
                    icon="square.on.square"
                    accessibilityLabel={gt({ context: "browser tabs menu" })`Tabs`}
                  />
                </Menu>
              ) : null}
              {toolbarPinnedExtensions.map((extension) => {
                const iconUri = extension.action?.defaultIconDataUrl ?? extension.iconDataUrl;
                return (
                  <Pressable
                    key={`toolbar-ext:${extension.extensionId}`}
                    accessibilityRole="button"
                    accessibilityLabel={extension.name}
                    disabled={!canOperateExtensions}
                    onPress={() => void handleTriggerPinnedExtension(extension)}
                    className="size-11 items-center justify-center rounded-full border border-border-subtle bg-secondary active:opacity-70"
                  >
                    {iconUri ? (
                      <Image
                        source={{ uri: iconUri }}
                        className="size-5 rounded-sm"
                        accessibilityIgnoresInvertColors
                      />
                    ) : (
                      <SymbolView
                        name={{ ios: "puzzlepiece.extension", android: "build" }}
                        size={18}
                        tintColorClassName="accent-icon"
                      />
                    )}
                  </Pressable>
                );
              })}
              {supportsExtensions ? (
                <ControlPill
                  icon={{ ios: "puzzlepiece.extension", android: "build" }}
                  accessibilityLabel={gt`Extensions`}
                  onPress={() => {
                    setInitialExtensionPopup(null);
                    setExtensionsOpen(true);
                  }}
                />
              ) : null}
              {tab ? (
                <BrowserTabMenu
                  environmentId={environmentId}
                  tab={tab}
                  streaming={streaming}
                  onOpenExtensions={
                    supportsExtensions
                      ? () => {
                          setInitialExtensionPopup(null);
                          setExtensionsOpen(true);
                        }
                      : undefined
                  }
                  onPaste={ready ? () => streamRef.current?.paste() : undefined}
                  onReleaseControl={ready ? () => command({ type: "releaseControl" }) : undefined}
                />
              ) : null}
            </>
          ),
        }}
      >
        {({ onScrollDirection }) =>
          tab ? (
            live ? (
              <PreviewStreamWebView
                key={`stream:${tab.tabId}`}
                environmentId={environmentId}
                threadId={threadId}
                tabId={tab.tabId}
                pdfUri={pdfUri}
                ref={streamRef}
                interactive
                background={themeVariables["--color-sheet-solid"]}
                onPictureInPicture={onPictureInPicture}
                onStreamingChange={setStreaming}
                onScrollDirection={onScrollDirection}
                onControl={(control) => setCanControl(control?.controller === "you")}
              />
            ) : (
              <View className="flex-1" />
            )
          ) : (
            <View className="flex-1 items-center justify-center">
              {focused && foreground ? (
                <AppActivityIndicator color={themeVariables["--color-icon"]} />
              ) : null}
            </View>
          )
        }
      </BrowserChrome>
      {extensionsOpen && tab && supportsExtensions ? (
        <BrowserExtensionsSheet
          environmentId={environmentId}
          threadId={threadId}
          tab={tab}
          canControlTab={ready}
          background={themeVariables["--color-sheet-solid"]}
          initialPopup={initialExtensionPopup}
          onClose={() => {
            setExtensionsOpen(false);
            setInitialExtensionPopup(null);
          }}
        />
      ) : null}
    </SafeAreaView>
  );
}

function normalizedOrNull(value: string): string | null {
  try {
    return normalizePreviewUrl(value);
  } catch {
    return null;
  }
}
