// oxlint-disable effecttsgo/global-timers -- Sandboxed Electron extension preload has no Effect runtime.
import { contextBridge, ipcRenderer } from "electron";

import {
  EXTENSION_CALL_CHANNEL,
  EXTENSION_EVENT_CHANNEL,
  EXTENSION_NATIVE_CONNECT_CHANNEL,
  EXTENSION_NATIVE_DISCONNECT_CHANNEL,
  EXTENSION_NATIVE_EVENT_CHANNEL,
  EXTENSION_NATIVE_POST_CHANNEL,
  EXTENSION_POPUP_RESIZE_CHANNEL,
  type ExtensionCallResponse,
  type ExtensionEventMessage,
  type ExtensionNativeEventMessage,
  type ExtensionWorldBridge,
} from "./preview/ExtensionPreloadProtocol.ts";
import { installExtensionWorld } from "./preview/ExtensionWorld.ts";

// Frame preloads verify the URL directly; service-worker preloads have no window/location and rely on `matches`.
const isFrameContext = typeof window !== "undefined";
const shouldInstall = !isFrameContext || window.location.href.startsWith("chrome-extension://");

if (shouldInstall) {
  const eventListeners = new Set<(message: ExtensionEventMessage) => void>();
  const nativeEventListeners = new Set<(message: ExtensionNativeEventMessage) => void>();

  ipcRenderer.on(EXTENSION_EVENT_CHANNEL, (_event, message: ExtensionEventMessage) => {
    for (const listener of Array.from(eventListeners)) {
      try {
        listener(message);
      } catch {
        // Ignore isolated listener failure.
      }
    }
  });

  ipcRenderer.on(EXTENSION_NATIVE_EVENT_CHANNEL, (_event, message: ExtensionNativeEventMessage) => {
    for (const listener of Array.from(nativeEventListeners)) {
      try {
        listener(message);
      } catch {
        // Ignore isolated listener failure.
      }
    }
  });

  const bridge: ExtensionWorldBridge = {
    call: (api, method, args) =>
      ipcRenderer.invoke(EXTENSION_CALL_CHANNEL, {
        api,
        method,
        args,
      }) as Promise<ExtensionCallResponse>,
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    connectNative: (hostName) =>
      ipcRenderer.invoke(EXTENSION_NATIVE_CONNECT_CHANNEL, hostName) as Promise<
        | { readonly ok: true; readonly portId: string }
        | { readonly ok: false; readonly error: string }
      >,
    postNativeMessage: (portId, message) =>
      ipcRenderer.invoke(EXTENSION_NATIVE_POST_CHANNEL, {
        portId,
        message,
      }) as Promise<ExtensionCallResponse>,
    disconnectNative: (portId) => {
      ipcRenderer.send(EXTENSION_NATIVE_DISCONNECT_CHANNEL, portId);
    },
    onNativeEvent: (listener) => {
      nativeEventListeners.add(listener);
      return () => {
        nativeEventListeners.delete(listener);
      };
    },
  };

  contextBridge.executeInMainWorld({
    func: installExtensionWorld,
    args: [bridge],
  });

  if (isFrameContext && typeof document !== "undefined") {
    let lastWidth = 0;
    let lastHeight = 0;
    let scheduled = false;

    const reportSize = () => {
      scheduled = false;
      const body = document.body;
      const root = document.documentElement;
      if (!body && !root) return;
      const width = Math.ceil(
        Math.max(body?.scrollWidth ?? 0, body?.offsetWidth ?? 0, root?.scrollWidth ?? 0),
      );
      const height = Math.ceil(
        Math.max(body?.scrollHeight ?? 0, body?.offsetHeight ?? 0, root?.scrollHeight ?? 0),
      );
      if (width > 0 && height > 0 && (width !== lastWidth || height !== lastHeight)) {
        lastWidth = width;
        lastHeight = height;
        ipcRenderer.send(EXTENSION_POPUP_RESIZE_CHANNEL, { width, height });
      }
    };

    const scheduleReport = () => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(reportSize, 16);
    };

    window.addEventListener("DOMContentLoaded", () => {
      scheduleReport();
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(scheduleReport);
        if (document.documentElement) observer.observe(document.documentElement);
        if (document.body) observer.observe(document.body);
      }
      if (typeof MutationObserver !== "undefined" && document.documentElement) {
        const mutationObserver = new MutationObserver(scheduleReport);
        mutationObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      }
    });
    window.addEventListener("load", scheduleReport);
  }
}
