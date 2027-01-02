import {
  BrowserExtensionListResult,
  BrowserExtensionProfileState,
  BrowserExtensionTriggerActionResult,
  BrowserExtensionUpdateResult,
  InstalledBrowserExtension,
  StagedBrowserExtension,
} from "@cocode/contracts/browserExtension";
import {
  BrowserImportResult,
  BrowserImportSource,
  DesktopPreviewImportCookiesInputSchema,
} from "@cocode/contracts/browserImport";
import {
  DesktopPreviewAnnotationSendEnabledInputSchema,
  DesktopPreviewAnnotationThemeInputSchema,
  DesktopPreviewAnnotationVoiceStateSchema,
  DesktopPreviewPickElementInputSchema,
  DesktopPreviewArtifactInputSchema,
  DesktopPreviewConfigInputSchema,
  DesktopPreviewFindInPageInputSchema,
  DesktopPreviewNavigateInputSchema,
  DesktopPreviewRecordingArtifactSchema,
  DesktopPreviewRecordingSaveInputSchema,
  DesktopPreviewRegisterWebviewInputSchema,
  DesktopPreviewScreenshotArtifactSchema,
  DesktopPreviewSetAudioMutedInputSchema,
  DesktopPreviewSetShownInputSchema,
  DesktopPreviewSetCaptureDrawnInputSchema,
  DesktopPreviewSetColorSchemeInputSchema,
  DesktopPreviewSetZoomFactorInputSchema,
  DesktopPreviewClearDataInputSchema,
  DesktopPreviewListExtensionsInputSchema,
  DesktopPreviewStageExtensionInputSchema,
  DesktopPreviewInstallExtensionInputSchema,
  DesktopPreviewSetExtensionEnabledInputSchema,
  DesktopPreviewSetExtensionsSuspendedInputSchema,
  DesktopPreviewSetExtensionsNativeMessagingInputSchema,
  DesktopPreviewListExtensionActionsInputSchema,
  DesktopPreviewListExtensionActionsResultSchema,
  DesktopPreviewTriggerExtensionActionInputSchema,
  DesktopPreviewCloseExtensionPopupInputSchema,
  DesktopPreviewOpenExtensionOptionsInputSchema,
  DesktopPreviewUninstallExtensionInputSchema,
  DesktopPreviewUpdateExtensionInputSchema,
  DesktopPreviewClearProfileExtensionsInputSchema,
  DesktopPreviewPickExtensionSourceInputSchema,
  DesktopPreviewPickedExtensionSourceSchema,
  DesktopPreviewCreateTabInputSchema,
  DesktopPreviewTabInputSchema,
  DesktopPreviewOpenLinkResolutionInputSchema,
  DesktopPreviewCloseTabResolutionInputSchema,
  DesktopPreviewTunnelAccessResolutionInputSchema,
  DesktopPortForwardInputSchema,
  DesktopPortForwardSchema,
  DesktopSharesLoopbackInputSchema,
  DesktopPreviewWebviewConfigSchema,
  PreviewAnnotationSubmissionResultSchema,
} from "@cocode/contracts/ipc";
import { PreviewForwardedShortcut, MAX_KEYBINDINGS_COUNT } from "@cocode/contracts/keybindings";
import { PreviewCaptureFailure } from "@cocode/contracts/previewCapture";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as NodeURL from "node:url";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as BrowserImport from "../../preview/BrowserImport/BrowserImport.ts";
import * as BrowserSession from "../../preview/BrowserSession.ts";
import * as DesktopBrowserExtensions from "../../preview/DesktopBrowserExtensions.ts";
import * as DesktopExtensionHost from "../../preview/DesktopExtensionHost.ts";
import * as LoopbackTunnel from "../../preview/LoopbackTunnel.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import { normalizeCaptureFailure } from "../../preview/captureErrors.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import { PREVIEW_WEBVIEW_PREFERENCES } from "../../preview/WebviewPreferences.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const installPreviewEventForwarding = Effect.fn(
  "desktop.ipc.preview.installEventForwarding",
)(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const manager = yield* PreviewManager.PreviewManager;
  yield* manager.subscribeStateChanges((tabId, state) =>
    electronWindow.sendAll(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, tabId, state),
  );
  yield* manager.subscribeRecordingInputs((event) =>
    electronWindow.sendAll(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, event),
  );
  yield* manager.subscribePointerEvents((event) =>
    electronWindow.sendAll(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, event),
  );
  yield* manager.subscribeOpenLinks((event) =>
    electronWindow.sendAll(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, event),
  );
  yield* manager.subscribeCloseTabs((request) =>
    electronWindow.sendAll(IpcChannels.PREVIEW_CLOSE_TAB_EVENT_CHANNEL, request),
  );
  yield* manager.subscribeFindResults((event) =>
    electronWindow.sendAll(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, event),
  );
  const extensionHost = yield* Effect.serviceOption(DesktopExtensionHost.DesktopExtensionHost);
  if (Option.isSome(extensionHost)) {
    yield* extensionHost.value.subscribeStateChanges((event) =>
      electronWindow.sendAll(IpcChannels.PREVIEW_EXTENSION_STATE_CHANGE_CHANNEL, event),
    );
  }
  const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
  yield* tunnel.subscribeForwards((forwards) =>
    electronWindow.sendAll(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, forwards),
  );
});

const setForwardedShortcuts = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL,
  payload: Schema.Array(PreviewForwardedShortcut).check(Schema.isMaxLength(MAX_KEYBINDINGS_COUNT)),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setForwardedShortcuts")(function* (shortcuts) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setForwardedShortcuts(shortcuts);
  }),
});

const createTab = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CREATE_TAB_CHANNEL,
  payload: DesktopPreviewCreateTabInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.createTab")(function* ({
    tabId,
    zoomFactor,
    colorScheme,
    serverTab,
  }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.createTab(tabId, { zoomFactor, colorScheme, serverTab });
  }),
});

const closeTab = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CLOSE_TAB_CHANNEL,
  payload: DesktopPreviewTabInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.closeTab")(function* ({ tabId }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.closeTab(tabId);
  }),
});

const registerWebview = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_REGISTER_WEBVIEW_CHANNEL,
  payload: DesktopPreviewRegisterWebviewInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.registerWebview")(function* ({ tabId, webContentsId }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.registerWebview(tabId, webContentsId);
  }),
});

const navigate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_NAVIGATE_CHANNEL,
  payload: DesktopPreviewNavigateInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.navigate")(function* ({ tabId, url }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.navigate(tabId, url);
  }),
});

const findInPage = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_FIND_IN_PAGE_CHANNEL,
  payload: DesktopPreviewFindInPageInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.findInPage")(function* ({
    tabId,
    text,
    forward,
    newSession,
  }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.findInPage(tabId, text, { forward, newSession });
  }),
});

const tabMethod = (
  channel: string,
  name: string,
  invoke: (
    manager: PreviewManager.PreviewManager["Service"],
    tabId: string,
  ) => Effect.Effect<void, PreviewManager.PreviewManagerError>,
) =>
  DesktopIpc.makeIpcMethod({
    channel,
    payload: DesktopPreviewTabInputSchema,
    result: Schema.Void,
    handler: Effect.fn(name)(function* ({ tabId }) {
      const manager = yield* PreviewManager.PreviewManager;
      yield* invoke(manager, tabId);
    }),
  });

const goBack = tabMethod(
  IpcChannels.PREVIEW_GO_BACK_CHANNEL,
  "desktop.ipc.preview.goBack",
  (manager, tabId) => manager.goBack(tabId),
);
const goForward = tabMethod(
  IpcChannels.PREVIEW_GO_FORWARD_CHANNEL,
  "desktop.ipc.preview.goForward",
  (manager, tabId) => manager.goForward(tabId),
);
const refresh = tabMethod(
  IpcChannels.PREVIEW_REFRESH_CHANNEL,
  "desktop.ipc.preview.refresh",
  (manager, tabId) => manager.refresh(tabId),
);
const stopLoading = tabMethod(
  IpcChannels.PREVIEW_STOP_LOADING_CHANNEL,
  "desktop.ipc.preview.stopLoading",
  (manager, tabId) => manager.stopLoading(tabId),
);
const zoomIn = tabMethod(
  IpcChannels.PREVIEW_ZOOM_IN_CHANNEL,
  "desktop.ipc.preview.zoomIn",
  (manager, tabId) => manager.zoomIn(tabId),
);
const zoomOut = tabMethod(
  IpcChannels.PREVIEW_ZOOM_OUT_CHANNEL,
  "desktop.ipc.preview.zoomOut",
  (manager, tabId) => manager.zoomOut(tabId),
);
const resetZoom = tabMethod(
  IpcChannels.PREVIEW_RESET_ZOOM_CHANNEL,
  "desktop.ipc.preview.resetZoom",
  (manager, tabId) => manager.resetZoom(tabId),
);
const hardReload = tabMethod(
  IpcChannels.PREVIEW_HARD_RELOAD_CHANNEL,
  "desktop.ipc.preview.hardReload",
  (manager, tabId) => manager.hardReload(tabId),
);
const stopFindInPage = tabMethod(
  IpcChannels.PREVIEW_STOP_FIND_IN_PAGE_CHANNEL,
  "desktop.ipc.preview.stopFindInPage",
  (manager, tabId) => manager.stopFindInPage(tabId),
);
const setZoomFactor = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_ZOOM_FACTOR_CHANNEL,
  payload: DesktopPreviewSetZoomFactorInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setZoomFactor")(function* ({ tabId, zoomFactor }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setZoomFactor(tabId, zoomFactor);
  }),
});
const setColorScheme = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_COLOR_SCHEME_CHANNEL,
  payload: DesktopPreviewSetColorSchemeInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setColorScheme")(function* ({ tabId, colorScheme }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setColorScheme(tabId, colorScheme);
  }),
});
const setAudioMuted = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_AUDIO_MUTED_CHANNEL,
  payload: DesktopPreviewSetAudioMutedInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setAudioMuted")(function* ({ tabId, audioMuted }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setAudioMuted(tabId, audioMuted);
  }),
});
const setShown = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_SHOWN_CHANNEL,
  payload: DesktopPreviewSetShownInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setShown")(function* ({ tabId, shown }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setShown(tabId, shown);
  }),
});
const setCaptureDrawn = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_CAPTURE_DRAWN_CHANNEL,
  payload: DesktopPreviewSetCaptureDrawnInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setCaptureDrawn")(function* ({ tabId, drawn }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setCaptureDrawn(tabId, drawn);
  }),
});
const openDevTools = tabMethod(
  IpcChannels.PREVIEW_OPEN_DEVTOOLS_CHANNEL,
  "desktop.ipc.preview.openDevTools",
  (manager, tabId) => manager.openDevTools(tabId),
);
const closeDevTools = tabMethod(
  IpcChannels.PREVIEW_CLOSE_DEVTOOLS_CHANNEL,
  "desktop.ipc.preview.closeDevTools",
  (manager, tabId) => manager.closeDevTools(tabId),
);
const cancelPickElement = tabMethod(
  IpcChannels.PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL,
  "desktop.ipc.preview.cancelPickElement",
  (manager, tabId) => manager.cancelPickElement(tabId),
);
export const startRecording = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_RECORDING_START_CHANNEL,
  payload: DesktopPreviewTabInputSchema,
  // Void encodes any value as undefined, so the tagged failure must be tried first.
  result: Schema.Union([PreviewCaptureFailure, Schema.Void]),
  handler: Effect.fn("desktop.ipc.preview.startRecording")(function* ({ tabId }) {
    const manager = yield* PreviewManager.PreviewManager;
    const store = yield* DesktopClientSettings.DesktopClientSettings;
    const settings = yield* store.get.pipe(Effect.orElseSucceed(() => Option.none()));
    const options = Option.map(settings, (value) => ({
      showKeyPresses: value.browserRecordingShowKeyPresses,
      showMousePresses: value.browserRecordingShowMousePresses,
    }));
    return yield* manager
      .startRecording(tabId, Option.getOrUndefined(options))
      .pipe(
        Effect.catch((error) => Effect.succeed(normalizeCaptureFailure(error, "recording-start"))),
      );
  }),
});
const stopRecording = tabMethod(
  IpcChannels.PREVIEW_RECORDING_STOP_CHANNEL,
  "desktop.ipc.preview.stopRecording",
  (manager, tabId) => manager.stopRecording(tabId),
);
const openPictureInPicture = tabMethod(
  IpcChannels.PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL,
  "desktop.ipc.preview.openPictureInPicture",
  (manager, tabId) => manager.openPictureInPicture(tabId),
);
const closePictureInPicture = tabMethod(
  IpcChannels.PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL,
  "desktop.ipc.preview.closePictureInPicture",
  (manager, tabId) => manager.closePictureInPicture(tabId),
);

const clearCookies = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CLEAR_COOKIES_CHANNEL,
  payload: DesktopPreviewClearDataInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.clearCookies")(function* ({ environmentId, profileId }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.clearCookies(yield* resolveClearPartitions(manager, environmentId, profileId));
  }),
});

const clearCache = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CLEAR_CACHE_CHANNEL,
  payload: DesktopPreviewClearDataInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.clearCache")(function* ({ environmentId, profileId }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.clearCache(yield* resolveClearPartitions(manager, environmentId, profileId));
  }),
});

export const resolvePartitionScope = BrowserSession.resolvePreviewPartitionScope;

/** Omitting a profile clears every partition; a named profile clears only its own partition. */
const resolveClearPartitions = Effect.fn("desktop.ipc.preview.resolveClearPartitions")(function* (
  manager: PreviewManager.PreviewManager["Service"],
  environmentId: string,
  profileId: string | undefined,
) {
  if (profileId === undefined) return undefined;
  const { scope, persistent, namespace } = resolvePartitionScope(environmentId, profileId);
  // getBrowserSession registers the partition; deriving its name alone leaves unopened profiles uncleared.
  yield* manager.getBrowserSession(scope, persistent, namespace);
  return [yield* manager.getBrowserPartition(scope, persistent, namespace)];
});

const getPreviewConfig = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_GET_CONFIG_CHANNEL,
  payload: DesktopPreviewConfigInputSchema,
  result: DesktopPreviewWebviewConfigSchema,
  handler: Effect.fn("desktop.ipc.preview.getConfig")(function* ({
    environmentId,
    profileId,
    tunnelLoopback,
  }) {
    const manager = yield* PreviewManager.PreviewManager;
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const { scope, persistent, namespace } = resolvePartitionScope(environmentId, profileId);
    // Session creation installs UA and permission handlers before a guest can attach.
    const session = yield* manager.getBrowserSession(scope, persistent, namespace);
    if (persistent) {
      yield* extensions.reconcileSession(environmentId, profileId, session);
    }
    // Routed before the renderer learns the partition, so no guest loads loopback directly.
    yield* tunnel.route({ environmentId, session, tunnelled: tunnelLoopback === true });
    return {
      partition: yield* manager.getBrowserPartition(scope, persistent, namespace),
      webPreferences: PREVIEW_WEBVIEW_PREFERENCES,
      preloadUrl: NodeURL.pathToFileURL(environment.previewPickPreloadPath).href,
    };
  }),
});

export const listExtensions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_LIST_EXTENSIONS_CHANNEL,
  payload: DesktopPreviewListExtensionsInputSchema,
  result: BrowserExtensionListResult,
  handler: Effect.fn("desktop.ipc.preview.listExtensions")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.listExtensions(input);
  }),
});

export const stageExtension = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_STAGE_EXTENSION_CHANNEL,
  payload: DesktopPreviewStageExtensionInputSchema,
  result: StagedBrowserExtension,
  handler: Effect.fn("desktop.ipc.preview.stageExtension")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.stageExtension(input);
  }),
});

export const installExtension = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_INSTALL_EXTENSION_CHANNEL,
  payload: DesktopPreviewInstallExtensionInputSchema,
  result: InstalledBrowserExtension,
  handler: Effect.fn("desktop.ipc.preview.installExtension")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.installExtension(input);
  }),
});

export const setExtensionEnabled = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_EXTENSION_ENABLED_CHANNEL,
  payload: DesktopPreviewSetExtensionEnabledInputSchema,
  result: InstalledBrowserExtension,
  handler: Effect.fn("desktop.ipc.preview.setExtensionEnabled")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.setExtensionEnabled(input);
  }),
});

export const setExtensionsSuspended = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_EXTENSIONS_SUSPENDED_CHANNEL,
  payload: DesktopPreviewSetExtensionsSuspendedInputSchema,
  result: BrowserExtensionProfileState,
  handler: Effect.fn("desktop.ipc.preview.setExtensionsSuspended")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.setExtensionsSuspended(input);
  }),
});

export const setExtensionsNativeMessaging = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_EXTENSIONS_NATIVE_MESSAGING_CHANNEL,
  payload: DesktopPreviewSetExtensionsNativeMessagingInputSchema,
  result: BrowserExtensionProfileState,
  handler: Effect.fn("desktop.ipc.preview.setExtensionsNativeMessaging")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.setExtensionsNativeMessaging(input);
  }),
});

export const listExtensionActions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_LIST_EXTENSION_ACTIONS_CHANNEL,
  payload: DesktopPreviewListExtensionActionsInputSchema,
  result: DesktopPreviewListExtensionActionsResultSchema,
  handler: Effect.fn("desktop.ipc.preview.listExtensionActions")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.listExtensionActions(input);
  }),
});

export const triggerExtensionAction = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_TRIGGER_EXTENSION_ACTION_CHANNEL,
  payload: DesktopPreviewTriggerExtensionActionInputSchema,
  result: BrowserExtensionTriggerActionResult,
  handler: Effect.fn("desktop.ipc.preview.triggerExtensionAction")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.triggerExtensionAction(input);
  }),
});

export const closeExtensionPopup = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CLOSE_EXTENSION_POPUP_CHANNEL,
  payload: DesktopPreviewCloseExtensionPopupInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.closeExtensionPopup")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    yield* extensions.closeExtensionPopup(input);
  }),
});

export const openExtensionOptions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_OPEN_EXTENSION_OPTIONS_CHANNEL,
  payload: DesktopPreviewOpenExtensionOptionsInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.openExtensionOptions")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    yield* extensions.openExtensionOptions(input);
  }),
});

export const uninstallExtension = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_UNINSTALL_EXTENSION_CHANNEL,
  payload: DesktopPreviewUninstallExtensionInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.uninstallExtension")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    yield* extensions.uninstallExtension(input);
  }),
});

export const updateExtension = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_UPDATE_EXTENSION_CHANNEL,
  payload: DesktopPreviewUpdateExtensionInputSchema,
  result: BrowserExtensionUpdateResult,
  handler: Effect.fn("desktop.ipc.preview.updateExtension")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.updateExtension(input);
  }),
});

export const clearProfileExtensions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CLEAR_PROFILE_EXTENSIONS_CHANNEL,
  payload: DesktopPreviewClearProfileExtensionsInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.clearProfileExtensions")(function* (input) {
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    yield* extensions.clearProfileExtensions(input);
  }),
});

export const pickExtensionSource = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_PICK_EXTENSION_SOURCE_CHANNEL,
  payload: DesktopPreviewPickExtensionSourceInputSchema,
  result: DesktopPreviewPickedExtensionSourceSchema,
  handler: Effect.fn("desktop.ipc.preview.pickExtensionSource")(function* ({ kind }) {
    const dialog = yield* ElectronDialog.ElectronDialog;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const owner = yield* electronWindow.focusedMainOrFirst;
    if (kind === "unpacked") {
      const folder = yield* dialog.pickFolder({ owner, defaultPath: Option.none() });
      return Option.isSome(folder)
        ? ({ kind: "unpacked", directoryPath: folder.value } as const)
        : null;
    }
    const paths = yield* dialog.pickFiles({
      owner,
      defaultPath: Option.none(),
      filters: [{ name: "Browser extensions", extensions: ["crx", "zip"] }],
      multiple: false,
    });
    const filePath = paths[0];
    if (filePath === undefined) return null;
    const extensions = yield* DesktopBrowserExtensions.DesktopBrowserExtensions;
    return yield* extensions.readPickedArchiveFile(filePath);
  }),
});

const resolveOpenLink = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_OPEN_LINK_RESOLVE_CHANNEL,
  payload: DesktopPreviewOpenLinkResolutionInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.resolveOpenLink")(function* (input) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.resolveOpenLink(input);
  }),
});

const resolveCloseTab = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CLOSE_TAB_RESOLVE_CHANNEL,
  payload: DesktopPreviewCloseTabResolutionInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.resolveCloseTab")(function* (input) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.resolveCloseTab(input);
  }),
});

const resolveTunnelAccess = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_TUNNEL_ACCESS_RESOLVE_CHANNEL,
  payload: DesktopPreviewTunnelAccessResolutionInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.resolveTunnelAccess")(function* (input) {
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    yield* tunnel.resolveAccess(input);
  }),
});

const forwardPort = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PORT_FORWARD_START_CHANNEL,
  payload: DesktopPortForwardInputSchema,
  result: DesktopPortForwardSchema,
  handler: Effect.fn("desktop.ipc.preview.forwardPort")(function* (input) {
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    return yield* tunnel.forward(input);
  }),
});

const stopPortForward = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PORT_FORWARD_STOP_CHANNEL,
  payload: DesktopPortForwardInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.stopPortForward")(function* (input) {
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    yield* tunnel.stopForward(input);
  }),
});

const listPortForwards = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PORT_FORWARD_LIST_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(DesktopPortForwardSchema),
  handler: Effect.fn("desktop.ipc.preview.listPortForwards")(function* () {
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    return yield* tunnel.forwards;
  }),
});

const sharesLoopback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PORT_FORWARD_SHARES_LOOPBACK_CHANNEL,
  payload: DesktopSharesLoopbackInputSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.preview.sharesLoopback")(function* ({ environmentId }) {
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    return yield* tunnel.sharesLoopback(environmentId);
  }),
});

export const listBrowserImportSources = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_IMPORT_SOURCES_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(BrowserImportSource),
  handler: Effect.fn("desktop.ipc.preview.listBrowserImportSources")(function* () {
    const browserImport = yield* BrowserImport.BrowserImport;
    return yield* browserImport.listSources;
  }),
});

export const importBrowserCookies = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_IMPORT_COOKIES_CHANNEL,
  payload: DesktopPreviewImportCookiesInputSchema,
  result: BrowserImportResult,
  handler: Effect.fn("desktop.ipc.preview.importBrowserCookies")(function* ({
    environmentId,
    ...importInput
  }) {
    const browserImport = yield* BrowserImport.BrowserImport;
    const { scope, persistent, namespace } = resolvePartitionScope(
      environmentId,
      importInput.targetProfileId,
    );
    return yield* browserImport.importCookies({
      input: importInput,
      scope,
      persistent,
      ...(namespace === undefined ? {} : { namespace }),
    });
  }),
});

const setAnnotationTheme = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_ANNOTATION_THEME_CHANNEL,
  payload: DesktopPreviewAnnotationThemeInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setAnnotationTheme")(function* ({ theme }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setAnnotationTheme(theme);
  }),
});

const pickElement = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_PICK_ELEMENT_CHANNEL,
  payload: DesktopPreviewPickElementInputSchema,
  result: Schema.NullOr(PreviewAnnotationSubmissionResultSchema),
  handler: Effect.fn("desktop.ipc.preview.pickElement")(function* ({ tabId, voice }) {
    const manager = yield* PreviewManager.PreviewManager;
    return yield* manager.pickElement(tabId, voice);
  }),
});

const updateAnnotationVoice = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_ANNOTATION_VOICE_STATE_CHANNEL,
  payload: DesktopPreviewAnnotationVoiceStateSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.updateAnnotationVoice")(function* (state) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.updateAnnotationVoice(state);
  }),
});

const setAnnotationSendEnabled = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL,
  payload: DesktopPreviewAnnotationSendEnabledInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.setAnnotationSendEnabled")(function* ({
    tabId,
    enabled,
  }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.setAnnotationSendEnabled(tabId, enabled);
  }),
});

export const captureScreenshot = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CAPTURE_SCREENSHOT_CHANNEL,
  payload: DesktopPreviewTabInputSchema,
  result: Schema.Union([DesktopPreviewScreenshotArtifactSchema, PreviewCaptureFailure]),
  handler: Effect.fn("desktop.ipc.preview.captureScreenshot")(function* ({ tabId }) {
    const manager = yield* PreviewManager.PreviewManager;
    return yield* manager
      .captureScreenshot(tabId)
      .pipe(Effect.catch((error) => Effect.succeed(normalizeCaptureFailure(error, "screenshot"))));
  }),
});

const revealArtifact = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_REVEAL_ARTIFACT_CHANNEL,
  payload: DesktopPreviewArtifactInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.revealArtifact")(function* ({ path }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.revealArtifact(path);
  }),
});

const copyArtifactToClipboard = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_COPY_ARTIFACT_CHANNEL,
  payload: DesktopPreviewArtifactInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.preview.copyArtifactToClipboard")(function* ({ path }) {
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.copyArtifactToClipboard(path);
  }),
});

const DesktopPreviewReadArtifactInputSchema = Schema.Struct({
  artifactId: Schema.String.check(Schema.isTrimmed()).check(Schema.isNonEmpty()),
  maxBytes: Schema.Int.check(Schema.isGreaterThan(0)),
});

const readArtifact = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_READ_ARTIFACT_CHANNEL,
  payload: DesktopPreviewReadArtifactInputSchema,
  result: Schema.Uint8Array,
  handler: Effect.fn("desktop.ipc.preview.readArtifact")(function* ({ artifactId, maxBytes }) {
    const manager = yield* PreviewManager.PreviewManager;
    return yield* manager.readArtifact(artifactId, maxBytes);
  }),
});

const saveRecording = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_RECORDING_SAVE_CHANNEL,
  payload: DesktopPreviewRecordingSaveInputSchema,
  result: DesktopPreviewRecordingArtifactSchema,
  handler: Effect.fn("desktop.ipc.preview.saveRecording")(function* ({ tabId, mimeType, data }) {
    const manager = yield* PreviewManager.PreviewManager;
    return yield* manager.saveRecording(tabId, mimeType, data);
  }),
});

export const methods = [
  setForwardedShortcuts,
  updateAnnotationVoice,
  createTab,
  closeTab,
  registerWebview,
  navigate,
  goBack,
  goForward,
  refresh,
  stopLoading,
  zoomIn,
  zoomOut,
  resetZoom,
  hardReload,
  findInPage,
  stopFindInPage,
  setColorScheme,
  setZoomFactor,
  setAudioMuted,
  setShown,
  setCaptureDrawn,
  openDevTools,
  closeDevTools,
  clearCookies,
  clearCache,
  getPreviewConfig,
  resolveOpenLink,
  resolveCloseTab,
  resolveTunnelAccess,
  forwardPort,
  stopPortForward,
  listPortForwards,
  sharesLoopback,
  setAnnotationTheme,
  setAnnotationSendEnabled,
  pickElement,
  cancelPickElement,
  captureScreenshot,
  revealArtifact,
  copyArtifactToClipboard,
  readArtifact,
  openPictureInPicture,
  closePictureInPicture,
  startRecording,
  stopRecording,
  saveRecording,
] as const;
