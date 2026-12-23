import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthOrchestrationReadScope } from "@cocode/contracts/auth";
import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import { normalizePreviewUrl } from "@cocode/shared/preview";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { BrowserChrome } from "./BrowserBar";
import { localPreviewUrlForDevice } from "./browserTabs";
import {
  TunnelWebView,
  type TunnelNavigation,
  type TunnelWebViewRef,
  type UnroutableLoad,
} from "./TunnelWebView";

type LocalPreviewRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly url: string;
  readonly threadId?: string;
  readonly tabId?: string;
}>;

interface StreamedSource {
  readonly threadId: string;
  readonly tabId?: string | undefined;
}

export function LocalPreviewRouteScreen({ route }: LocalPreviewRouteScreenProps) {
  const navigation = useNavigation();
  const { threadId, tabId } = route.params;
  return (
    <LocalPreviewScreen
      environmentId={EnvironmentId.make(route.params.environmentId)}
      url={route.params.url}
      streamedFrom={threadId === undefined ? undefined : { threadId, tabId }}
      onClose={() => navigation.goBack()}
    />
  );
}

/**
 * Another environment's localhost page rendered by this device's own webview, full screen or, with
 * `onMaximize`, in the inspector pane.
 */
export function LocalPreviewScreen(props: {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly streamedFrom?: StreamedSource | undefined;
  readonly onClose: () => void;
  readonly onMaximize?: (url: string) => void;
}) {
  const { environmentId, onMaximize, streamedFrom } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const openStreamedTab = useAtomCommand(previewEnvironment.open, "streamed browser open");
  const canOpenStreamedTab = useAtomValue(previewEnvironment.open.permissionAtom(environmentId));
  const canReadStreamedTab = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const initialUrl = forDevice(props.url);
  const environmentLabel =
    useEnvironments().presentationById.get(environmentId)?.entry.target.label ??
    gt({ context: "stands in for an environment name in a sentence" })`the environment`;
  const { themeVariables } = useAppearancePreferences();
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const webView = useRef<TunnelWebViewRef>(null);
  const openStreamedControllerRef = useRef<AbortController | null>(null);
  const [openingStreamed, setOpeningStreamed] = useState(false);
  if (!focused && openingStreamed) setOpeningStreamed(false);
  const [requested, setRequested] = useState(initialUrl);
  const [page, setPage] = useState<TunnelNavigation | null>(null);
  const [failed, setFailed] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [debug, setDebug] = useState<string | undefined>(undefined);
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const [unroutable, setUnroutable] = useState<UnroutableLoad | null>(null);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- aborts any in-flight streamed tab open when the screen blurs or unmounts
  useEffect(() => {
    if (!focused) {
      openStreamedControllerRef.current?.abort();
      openStreamedControllerRef.current = null;
    }
    return () => {
      openStreamedControllerRef.current?.abort();
      openStreamedControllerRef.current = null;
    };
  }, [focused]);
  // After a failed load the webview reports no URL, so the address stays on the one asked for.
  const current = (!failed && page?.url) || requested;

  const open = (value: string) => {
    const normalized = normalizedOrNull(value);
    const next = normalized === null ? null : forDevice(normalized);
    if (next === null) {
      Dialog.alert(m(msg("Could not open this address")), m(msg("Enter an http or https URL.")));
      return;
    }
    setFailed(false);
    setUnroutable(null);
    setRequested(next);
    void webView.current?.loadUrl(next);
  };
  const navigateToStreamedTab = (threadId: ThreadId, tabId: string) => {
    navigation.navigate("ThreadBrowserPreview", { environmentId, threadId, tabId });
  };
  const openStreamed = async (source: StreamedSource) => {
    if (openStreamedControllerRef.current !== null) return;
    const threadId = ThreadId.make(source.threadId);
    if (source.tabId !== undefined) {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
      navigateToStreamedTab(threadId, source.tabId);
      return;
    }
    const controller = new AbortController();
    openStreamedControllerRef.current = controller;
    setOpeningStreamed(true);
    const opened = await openStreamedTab(
      { environmentId, input: { threadId, url: current, runtime: "server" } },
      { signal: controller.signal },
    ).finally(() => {
      if (openStreamedControllerRef.current === controller) {
        openStreamedControllerRef.current = null;
        setOpeningStreamed(false);
      }
    });
    if (controller.signal.aborted || opened._tag !== "Success") return;
    navigateToStreamedTab(threadId, opened.value.tabId);
  };
  const canLaunchStreamed =
    streamedFrom !== undefined &&
    (streamedFrom.tabId !== undefined ? canReadStreamedTab : canOpenStreamedTab);
  const retry = () => {
    setFailed(false);
    void webView.current?.reload();
  };
  const back = () => void webView.current?.goBack();
  const canGoBack = page?.canGoBack ?? false;
  const pageColor = failed || tunnelOff || unsupported !== null ? null : page?.pageColor || null;

  return (
    // Full screen spans the Duo's rail, so it insets its own sides; the pane is inset already.
    <SafeAreaView
      edges={onMaximize ? [] : ["left", "right"]}
      style={{ flex: 1, backgroundColor: pageColor ?? themeVariables["--color-sheet-solid"] }}
    >
      <BrowserChrome
        scrollsUnderBar
        inPane={onMaximize !== undefined}
        holdExpanded={failed}
        bar={{
          url: current,
          editable: true,
          canGoBack,
          onClose: props.onClose,
          onBack: back,
          onReload: retry,
          onSubmit: open,
          onMaximize: onMaximize ? () => onMaximize(current) : undefined,
          pageColor,
        }}
      >
        {({ topInset, onScrollDirection }) => (
          <>
            <TunnelWebView
              key={environmentId}
              ref={webView}
              className="flex-1"
              environmentId={environmentId}
              url={initialUrl}
              topInset={topInset}
              onNavigationChange={(next) => {
                if (next.loading) setFailed(false);
                setPage(next);
              }}
              onScrollDirection={onScrollDirection}
              onAccess={(available) => setDisconnected(!available)}
              onUnroutable={(load) => setUnroutable((shown) => shown ?? load)}
              onPageCommit={() => setUnroutable(null)}
              onLoadError={(failure) => {
                if (failure.unsupported) return setUnsupported(failure.description);
                // A link to another port fails with that port's address, not the one typed earlier.
                if (failure.url) setRequested(failure.url);
                setDebug(failure.debug);
                // Without a cause, a refused tunnel request reported through onAccess stands in.
                if (failure.cause) setDisconnected(failure.cause === "environment");
                setOutdated(failure.cause === "outdated");
                setFailed(true);
              }}
            />
            {tunnelOff ? (
              <View
                className="absolute inset-0 items-center justify-center"
                style={{ backgroundColor: themeVariables["--color-sheet-solid"] }}
              >
                <View className="w-full max-w-md">
                  <EmptyState
                    variant="plain"
                    title={gt`${{ environment: environmentLabel }} doesn't share its localhost`}
                    detail={gt`The preview tunnel is off there, so its local servers only open in the streamed browser.`}
                  />
                </View>
              </View>
            ) : unsupported !== null ? (
              <View
                className="absolute inset-0 items-center justify-center"
                style={{ backgroundColor: themeVariables["--color-sheet-solid"] }}
              >
                <View className="w-full max-w-md">
                  <EmptyState
                    variant="plain"
                    title={gt`This device can't open localhost pages`}
                    detail={gt`${{ reason: unsupported }} You can still use the streamed browser for this tab.`}
                  />
                </View>
              </View>
            ) : failed ? (
              // Opaque, so the webview's own error page never shows through the sheet color.
              <View
                className="absolute inset-0 items-center justify-center"
                style={{ backgroundColor: themeVariables["--color-sheet-solid"] }}
              >
                <View className="w-full max-w-md">
                  <EmptyState
                    variant="plain"
                    title={
                      outdated
                        ? gt`Update CoCode on ${{ environment: environmentLabel }}`
                        : disconnected
                          ? gt`Not connected to ${{ environment: environmentLabel }}`
                          : gt`Can't reach ${{ host: hostOf(current) }}`
                    }
                    detail={
                      outdated
                        ? gt`${{ environment: environmentLabel }} runs a version of CoCode that can't open its localhost pages on this device. Update it there, then try again.`
                        : disconnected
                          ? gt`Pages on ${{ environment: environmentLabel }}’s localhost load through its connection. Try again once it reconnects.`
                          : gt`Nothing is listening on port ${{ port: portOf(current) }} on ${{ environment: environmentLabel }}. Start the server there, then try again.`
                    }
                    actionLabel={gt`Try again`}
                    onAction={retry}
                  />
                  {debug ? (
                    <AppText
                      selectable
                      className="px-6 text-center font-mono text-xs text-foreground-muted"
                    >
                      {debug}
                    </AppText>
                  ) : null}
                </View>
              </View>
            ) : unroutable ? (
              <View
                className="absolute inset-x-4 items-start gap-2"
                style={{ bottom: insets.bottom + 12 }}
              >
                <View className="self-stretch">
                  <Notice
                    floating
                    icon="exclamationmark.triangle"
                    message={
                      unroutable.reason === "insecure"
                        ? gt`This page needs a secure connection, which this device can't give it. Open it in the streamed browser.`
                        : gt`This page also loads ${{ host: hostOf(unroutable.url) }}, which this device can't reach. Open it in the streamed browser.`
                    }
                    onDismiss={() => setUnroutable(null)}
                  />
                </View>
                {canLaunchStreamed ? (
                  <Button
                    label={gt`Open in streamed browser`}
                    tone="contrast"
                    size="compact"
                    disabled={openingStreamed}
                    onPress={() => void openStreamed(streamedFrom)}
                  />
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </BrowserChrome>
    </SafeAreaView>
  );
}

function portOf(value: string): string {
  try {
    const url = new URL(value);
    return url.port || (url.protocol === "https:" ? "443" : "80");
  } catch {
    return "?";
  }
}

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

// A route URL that is not a web address opens the preview empty, ready for one to be typed.
function forDevice(url: string): string {
  return localPreviewUrlForDevice(url) ?? "";
}

function normalizedOrNull(value: string): string | null {
  try {
    return normalizePreviewUrl(value);
  } catch {
    return null;
  }
}
