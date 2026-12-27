import type {
  ExtensionEventMessage,
  ExtensionImageBitmapPayload,
  ExtensionNativeEventMessage,
  ExtensionWorldBridge,
} from "./ExtensionPreloadProtocol.ts";

/**
 * Runs inside the extension's main world via `contextBridge.executeInMainWorld`.
 * Must stay completely self-contained (zero runtime imports or outer-scope bindings).
 */
export function installExtensionWorld(
  bridge: ExtensionWorldBridge,
  targetGlobal: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): void {
  if (targetGlobal["__cocodeExtensionWorldInstalled"] === true) return;
  targetGlobal["__cocodeExtensionWorldInstalled"] = true;

  type GenericRecord = Record<string, unknown>;
  type EventListenerFn = (...args: ReadonlyArray<unknown>) => void;

  const isRecord = (value: unknown): value is GenericRecord =>
    typeof value === "object" && value !== null;

  const chromeObj: GenericRecord = isRecord(targetGlobal["chrome"])
    ? (targetGlobal["chrome"] as GenericRecord)
    : {};
  targetGlobal["chrome"] = chromeObj;

  const nativeRuntime: GenericRecord = isRecord(chromeObj["runtime"])
    ? (chromeObj["runtime"] as GenericRecord)
    : {};

  let syntheticLastError: { readonly message: string } | undefined;

  const runtimeProxy: GenericRecord = Object.create(nativeRuntime) as GenericRecord;
  Object.defineProperty(runtimeProxy, "lastError", {
    configurable: true,
    enumerable: true,
    get() {
      if (syntheticLastError !== undefined) return syntheticLastError;
      return nativeRuntime["lastError"];
    },
  });

  const withLastError = (errorMessage: string | undefined, fn: () => void): void => {
    const previous = syntheticLastError;
    syntheticLastError = errorMessage === undefined ? undefined : { message: errorMessage };
    try {
      fn();
    } finally {
      syntheticLastError = previous;
    }
  };

  interface ChromeEvent {
    addListener: (listener: EventListenerFn) => void;
    removeListener: (listener: EventListenerFn) => void;
    hasListener: (listener: EventListenerFn) => boolean;
    hasListeners: () => boolean;
    dispatch: (...args: ReadonlyArray<unknown>) => void;
  }

  const eventRegistry = new Map<string, ChromeEvent>();

  const makeEvent = (key?: string): ChromeEvent => {
    const listeners = new Set<EventListenerFn>();
    const event: ChromeEvent = {
      addListener(listener: EventListenerFn) {
        if (typeof listener === "function") listeners.add(listener);
      },
      removeListener(listener: EventListenerFn) {
        listeners.delete(listener);
      },
      hasListener(listener: EventListenerFn) {
        return listeners.has(listener);
      },
      hasListeners() {
        return listeners.size > 0;
      },
      dispatch(...args: ReadonlyArray<unknown>) {
        for (const listener of Array.from(listeners)) {
          try {
            listener(...args);
          } catch {
            // Isolate individual extension listeners.
          }
        }
      },
    };
    if (key !== undefined) {
      eventRegistry.set(key, event);
    }
    return event;
  };

  bridge.onEvent((message: ExtensionEventMessage) => {
    const target = eventRegistry.get(`${message.api}.${message.event}`);
    if (target !== undefined) {
      target.dispatch(...message.args);
    }
  });

  const invokeApi = (
    api: string,
    method: string,
    rawArgs: ReadonlyArray<unknown>,
  ): Promise<unknown> | undefined => {
    const args = [...rawArgs];
    let callback: ((result?: unknown) => void) | undefined;
    if (args.length > 0 && typeof args[args.length - 1] === "function") {
      callback = args.pop() as (result?: unknown) => void;
    }
    const promise = bridge.call(api, method, args).then((response) => {
      if (response.ok) return response.value;
      throw new Error(response.error);
    });
    if (callback !== undefined) {
      promise.then(
        (value) => {
          withLastError(undefined, () => {
            callback(value);
          });
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          withLastError(message, () => {
            callback(undefined);
          });
        },
      );
      return undefined;
    }
    return promise;
  };

  const isImageDataLike = (
    value: unknown,
  ): value is {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
  } =>
    isRecord(value) &&
    typeof value["width"] === "number" &&
    typeof value["height"] === "number" &&
    value["data"] instanceof Uint8ClampedArray;

  const extractImageDataPayload = (
    rawImageData: unknown,
  ): ExtensionImageBitmapPayload | undefined => {
    if (isImageDataLike(rawImageData)) {
      return {
        width: rawImageData.width,
        height: rawImageData.height,
        rgba: new Uint8Array(
          rawImageData.data.buffer,
          rawImageData.data.byteOffset,
          rawImageData.data.byteLength,
        ),
      };
    }
    if (isRecord(rawImageData)) {
      let best: ExtensionImageBitmapPayload | undefined;
      for (const value of Object.values(rawImageData)) {
        if (!isImageDataLike(value)) continue;
        if (best === undefined || value.width > best.width) {
          best = {
            width: value.width,
            height: value.height,
            rgba: new Uint8Array(value.data.buffer, value.data.byteOffset, value.data.byteLength),
          };
        }
      }
      return best;
    }
    return undefined;
  };

  // chrome.action (and legacy browserAction alias)
  const actionApi: GenericRecord = {
    setBadgeText: (...args: ReadonlyArray<unknown>) => invokeApi("action", "setBadgeText", args),
    getBadgeText: (...args: ReadonlyArray<unknown>) => invokeApi("action", "getBadgeText", args),
    setBadgeBackgroundColor: (...args: ReadonlyArray<unknown>) =>
      invokeApi("action", "setBadgeBackgroundColor", args),
    getBadgeBackgroundColor: (...args: ReadonlyArray<unknown>) =>
      invokeApi("action", "getBadgeBackgroundColor", args),
    setBadgeTextColor: (...args: ReadonlyArray<unknown>) =>
      invokeApi("action", "setBadgeTextColor", args),
    getBadgeTextColor: (...args: ReadonlyArray<unknown>) =>
      invokeApi("action", "getBadgeTextColor", args),
    setTitle: (...args: ReadonlyArray<unknown>) => invokeApi("action", "setTitle", args),
    getTitle: (...args: ReadonlyArray<unknown>) => invokeApi("action", "getTitle", args),
    setPopup: (...args: ReadonlyArray<unknown>) => invokeApi("action", "setPopup", args),
    getPopup: (...args: ReadonlyArray<unknown>) => invokeApi("action", "getPopup", args),
    enable: (...args: ReadonlyArray<unknown>) => invokeApi("action", "enable", args),
    disable: (...args: ReadonlyArray<unknown>) => invokeApi("action", "disable", args),
    isEnabled: (...args: ReadonlyArray<unknown>) => invokeApi("action", "isEnabled", args),
    openPopup: (...args: ReadonlyArray<unknown>) => invokeApi("action", "openPopup", args),
    setIcon: (...rawArgs: ReadonlyArray<unknown>) => {
      const args = [...rawArgs];
      const details = args[0];
      if (isRecord(details)) {
        const sanitized: GenericRecord = {};
        if (typeof details["tabId"] === "number") sanitized["tabId"] = details["tabId"];
        if (typeof details["path"] === "string" || isRecord(details["path"])) {
          sanitized["path"] = details["path"];
        }
        const bitmap = extractImageDataPayload(details["imageData"]);
        if (bitmap !== undefined) {
          sanitized["bitmap"] = bitmap;
        }
        args[0] = sanitized;
      }
      return invokeApi("action", "setIcon", args);
    },
    onClicked: makeEvent("action.onClicked"),
  };
  chromeObj["action"] = actionApi;
  if (!isRecord(chromeObj["browserAction"])) {
    chromeObj["browserAction"] = actionApi;
  }

  // chrome.tabs overlay (preserves Electron native sendMessage/connect)
  const nativeTabs: GenericRecord = isRecord(chromeObj["tabs"])
    ? (chromeObj["tabs"] as GenericRecord)
    : {};
  const tabsApi: GenericRecord = Object.create(nativeTabs) as GenericRecord;
  Object.assign(tabsApi, {
    TAB_ID_NONE: -1,
    query: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "query", args),
    get: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "get", args),
    getCurrent: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "getCurrent", args),
    create: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "create", args),
    update: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "update", args),
    remove: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "remove", args),
    reload: (...args: ReadonlyArray<unknown>) => invokeApi("tabs", "reload", args),
    captureVisibleTab: (...args: ReadonlyArray<unknown>) =>
      invokeApi("tabs", "captureVisibleTab", args),
    onActivated: makeEvent("tabs.onActivated"),
    onUpdated: makeEvent("tabs.onUpdated"),
    onCreated: makeEvent("tabs.onCreated"),
    onRemoved: makeEvent("tabs.onRemoved"),
    onReplaced: makeEvent("tabs.onReplaced"),
  });
  chromeObj["tabs"] = tabsApi;

  // chrome.windows
  chromeObj["windows"] = {
    WINDOW_ID_NONE: -1,
    WINDOW_ID_CURRENT: -2,
    get: (...args: ReadonlyArray<unknown>) => invokeApi("windows", "get", args),
    getCurrent: (...args: ReadonlyArray<unknown>) => invokeApi("windows", "getCurrent", args),
    getLastFocused: (...args: ReadonlyArray<unknown>) =>
      invokeApi("windows", "getLastFocused", args),
    getAll: (...args: ReadonlyArray<unknown>) => invokeApi("windows", "getAll", args),
    create: (...args: ReadonlyArray<unknown>) => invokeApi("windows", "create", args),
    update: (...args: ReadonlyArray<unknown>) => invokeApi("windows", "update", args),
    remove: (...args: ReadonlyArray<unknown>) => invokeApi("windows", "remove", args),
    onCreated: makeEvent("windows.onCreated"),
    onRemoved: makeEvent("windows.onRemoved"),
    onFocusChanged: makeEvent("windows.onFocusChanged"),
    onBoundsChanged: makeEvent("windows.onBoundsChanged"),
  };

  // chrome.contextMenus
  const contextMenuCallbacks = new Map<string, EventListenerFn>();
  const contextMenusOnClicked = makeEvent("contextMenus.onClicked");
  contextMenusOnClicked.addListener((info: unknown, tab: unknown) => {
    if (!isRecord(info)) return;
    const itemId = info["menuItemId"];
    if (typeof itemId === "string" || typeof itemId === "number") {
      const handler = contextMenuCallbacks.get(String(itemId));
      if (handler !== undefined) {
        try {
          handler(info, tab);
        } catch {
          // Isolate extension menu click callback.
        }
      }
    }
  });
  let contextMenuSeq = 0;
  chromeObj["contextMenus"] = {
    create: (createProperties: unknown, callback?: () => void) => {
      const props = isRecord(createProperties) ? { ...createProperties } : {};
      const id =
        typeof props["id"] === "string" && props["id"].length > 0
          ? props["id"]
          : `cocode-menu-${++contextMenuSeq}`;
      props["id"] = id;
      if (typeof props["onclick"] === "function") {
        contextMenuCallbacks.set(id, props["onclick"] as EventListenerFn);
        delete props["onclick"];
      }
      const invokeArgs: Array<unknown> = [props];
      if (typeof callback === "function") invokeArgs.push(callback);
      void invokeApi("contextMenus", "create", invokeArgs);
      return id;
    },
    update: (id: string | number, updateProperties: unknown, callback?: () => void) => {
      const props = isRecord(updateProperties) ? { ...updateProperties } : {};
      if (typeof props["onclick"] === "function") {
        contextMenuCallbacks.set(String(id), props["onclick"] as EventListenerFn);
        delete props["onclick"];
      }
      const invokeArgs: Array<unknown> = [String(id), props];
      if (typeof callback === "function") invokeArgs.push(callback);
      return invokeApi("contextMenus", "update", invokeArgs);
    },
    remove: (menuItemId: string | number, callback?: () => void) => {
      contextMenuCallbacks.delete(String(menuItemId));
      const invokeArgs: Array<unknown> = [String(menuItemId)];
      if (typeof callback === "function") invokeArgs.push(callback);
      return invokeApi("contextMenus", "remove", invokeArgs);
    },
    removeAll: (callback?: () => void) => {
      contextMenuCallbacks.clear();
      const invokeArgs: Array<unknown> = [];
      if (typeof callback === "function") invokeArgs.push(callback);
      return invokeApi("contextMenus", "removeAll", invokeArgs);
    },
    onClicked: contextMenusOnClicked,
  };

  // chrome.webNavigation
  chromeObj["webNavigation"] = {
    getFrame: (...args: ReadonlyArray<unknown>) => invokeApi("webNavigation", "getFrame", args),
    getAllFrames: (...args: ReadonlyArray<unknown>) =>
      invokeApi("webNavigation", "getAllFrames", args),
    onBeforeNavigate: makeEvent("webNavigation.onBeforeNavigate"),
    onCommitted: makeEvent("webNavigation.onCommitted"),
    onDOMContentLoaded: makeEvent("webNavigation.onDOMContentLoaded"),
    onCompleted: makeEvent("webNavigation.onCompleted"),
    onErrorOccurred: makeEvent("webNavigation.onErrorOccurred"),
    onHistoryStateUpdated: makeEvent("webNavigation.onHistoryStateUpdated"),
    onReferenceFragmentUpdated: makeEvent("webNavigation.onReferenceFragmentUpdated"),
  };

  // chrome.commands
  chromeObj["commands"] = {
    getAll: (...args: ReadonlyArray<unknown>) => invokeApi("commands", "getAll", args),
    onCommand: makeEvent("commands.onCommand"),
  };

  // chrome.privacy (ChromeSetting shims so password managers can read/toggle browser autofill settings cleanly)
  const makeChromeSetting = (defaultValue: unknown) => {
    let currentValue = defaultValue;
    const onChange = makeEvent();
    return {
      get: (_details?: unknown, cb?: (result: unknown) => void) => {
        const result = { value: currentValue, levelOfControl: "controllable_by_this_extension" };
        if (typeof cb === "function") {
          cb(result);
          return undefined;
        }
        return Promise.resolve(result);
      },
      set: (details: unknown, cb?: () => void) => {
        if (isRecord(details) && "value" in details) {
          currentValue = details["value"];
          onChange.dispatch({
            value: currentValue,
            levelOfControl: "controlled_by_this_extension",
          });
        }
        if (typeof cb === "function") {
          cb();
          return undefined;
        }
        return Promise.resolve();
      },
      clear: (_details?: unknown, cb?: () => void) => {
        currentValue = defaultValue;
        onChange.dispatch({
          value: currentValue,
          levelOfControl: "controllable_by_this_extension",
        });
        if (typeof cb === "function") {
          cb();
          return undefined;
        }
        return Promise.resolve();
      },
      onChange,
    };
  };
  chromeObj["privacy"] = {
    services: {
      autofillEnabled: makeChromeSetting(false),
      autofillAddressEnabled: makeChromeSetting(false),
      autofillCreditCardEnabled: makeChromeSetting(false),
      passwordSavingEnabled: makeChromeSetting(false),
      safeBrowsingEnabled: makeChromeSetting(true),
      searchSuggestEnabled: makeChromeSetting(false),
      spellingServiceEnabled: makeChromeSetting(false),
      translationServiceEnabled: makeChromeSetting(false),
    },
    network: {
      networkPredictionEnabled: makeChromeSetting(false),
      webRTCIPHandlingPolicy: makeChromeSetting("default"),
    },
    websites: {
      thirdPartyCookiesAllowed: makeChromeSetting(true),
      hyperlinkAuditingEnabled: makeChromeSetting(false),
      referrersEnabled: makeChromeSetting(true),
      doNotTrackEnabled: makeChromeSetting(false),
    },
  };

  // chrome.notifications
  chromeObj["notifications"] = {
    create: (...args: ReadonlyArray<unknown>) => invokeApi("notifications", "create", args),
    update: (...args: ReadonlyArray<unknown>) => invokeApi("notifications", "update", args),
    clear: (...args: ReadonlyArray<unknown>) => invokeApi("notifications", "clear", args),
    getAll: (...args: ReadonlyArray<unknown>) => invokeApi("notifications", "getAll", args),
    onClicked: makeEvent("notifications.onClicked"),
    onClosed: makeEvent("notifications.onClosed"),
    onButtonClicked: makeEvent("notifications.onButtonClicked"),
  };

  // chrome.runtime Native Messaging & options page overlay
  interface ActiveNativePort {
    readonly onMessage: ChromeEvent;
    readonly onDisconnect: ChromeEvent;
    disconnected: boolean;
    error?: string;
    portId?: string;
    readonly pendingMessages: Array<unknown>;
  }

  const nativePortsById = new Map<string, ActiveNativePort>();
  const fireNativeDisconnect = (port: ActiveNativePort, portObj: GenericRecord, error?: string) => {
    if (port.disconnected) return;
    port.disconnected = true;
    if (error !== undefined) {
      port.error = error;
      portObj["error"] = { message: error };
    }
    if (port.portId !== undefined) {
      nativePortsById.delete(port.portId);
    }
    withLastError(error, () => {
      port.onDisconnect.dispatch(portObj);
    });
  };

  const nativePortObjects = new Map<string, GenericRecord>();
  bridge.onNativeEvent((message: ExtensionNativeEventMessage) => {
    const port = nativePortsById.get(message.portId);
    const portObj = nativePortObjects.get(message.portId);
    if (port === undefined || portObj === undefined) return;
    if (message.kind === "message") {
      port.onMessage.dispatch(message.payload, portObj);
      return;
    }
    nativePortObjects.delete(message.portId);
    fireNativeDisconnect(port, portObj, message.error);
  });

  runtimeProxy["connectNative"] = (application: string) => {
    const onMessage = makeEvent();
    const onDisconnect = makeEvent();
    const state: ActiveNativePort = {
      onMessage,
      onDisconnect,
      disconnected: false,
      pendingMessages: [],
    };
    const portObj: GenericRecord = {
      name: application,
      onMessage,
      onDisconnect,
      postMessage(message: unknown) {
        if (state.disconnected) {
          throw new Error("Attempting to use a disconnected port object.");
        }
        if (state.portId === undefined) {
          state.pendingMessages.push(message);
          return;
        }
        void bridge.postNativeMessage(state.portId, message).then((res) => {
          if (!res.ok) {
            nativePortObjects.delete(state.portId!);
            fireNativeDisconnect(state, portObj, res.error);
          }
        });
      },
      disconnect() {
        if (state.disconnected) return;
        const activeId = state.portId;
        state.disconnected = true;
        if (activeId !== undefined) {
          nativePortsById.delete(activeId);
          nativePortObjects.delete(activeId);
          bridge.disconnectNative(activeId);
        }
      },
    };

    void bridge.connectNative(application).then(
      (result) => {
        if (!result.ok) {
          fireNativeDisconnect(state, portObj, result.error);
          return;
        }
        if (state.disconnected) {
          bridge.disconnectNative(result.portId);
          return;
        }
        state.portId = result.portId;
        nativePortsById.set(result.portId, state);
        nativePortObjects.set(result.portId, portObj);
        for (const queued of state.pendingMessages.splice(0)) {
          void bridge.postNativeMessage(result.portId, queued).then((res) => {
            if (!res.ok) {
              nativePortObjects.delete(result.portId);
              fireNativeDisconnect(state, portObj, res.error);
            }
          });
        }
      },
      (error: unknown) => {
        fireNativeDisconnect(
          state,
          portObj,
          error instanceof Error ? error.message : String(error),
        );
      },
    );

    return portObj;
  };

  runtimeProxy["sendNativeMessage"] = (
    application: string,
    message: unknown,
    callback?: (response?: unknown) => void,
  ) => {
    const args: Array<unknown> = [application, message];
    if (typeof callback === "function") args.push(callback);
    return invokeApi("runtime", "sendNativeMessage", args);
  };

  runtimeProxy["openOptionsPage"] = (...args: ReadonlyArray<unknown>) =>
    invokeApi("runtime", "openOptionsPage", args);

  if (typeof nativeRuntime["getPlatformInfo"] !== "function") {
    runtimeProxy["getPlatformInfo"] = (...args: ReadonlyArray<unknown>) =>
      invokeApi("runtime", "getPlatformInfo", args);
  }

  chromeObj["runtime"] = runtimeProxy;

  // Patch existing Chromium/Electron `globalThis.browser` (or create it) so WebExtension callers like 1Password hit our overlays.
  if (isRecord(targetGlobal["browser"])) {
    const browserObj = targetGlobal["browser"] as GenericRecord;
    browserObj["action"] = chromeObj["action"];
    browserObj["browserAction"] = chromeObj["browserAction"];
    browserObj["tabs"] = chromeObj["tabs"];
    browserObj["windows"] = chromeObj["windows"];
    browserObj["contextMenus"] = chromeObj["contextMenus"];
    browserObj["webNavigation"] = chromeObj["webNavigation"];
    browserObj["commands"] = chromeObj["commands"];
    browserObj["privacy"] = chromeObj["privacy"];
    browserObj["notifications"] = chromeObj["notifications"];
    browserObj["runtime"] = chromeObj["runtime"];
  } else {
    targetGlobal["browser"] = chromeObj;
  }
}
