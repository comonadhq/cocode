import { contextBridge, ipcRenderer } from "electron";

import { PASSKEY_CREATE_CHANNEL, PASSKEY_GET_CHANNEL } from "./preview/GuestProtocol.ts";
import { installPasskeyWorld, type PasskeyWorldHost } from "./preview/PasskeyWorld.ts";

// Attached only to scripted popups when PreviewPasskeys.bridgeEnabled is true.
const host: PasskeyWorldHost = {
  invokePasskey: (channel, publicKey) =>
    channel === PASSKEY_CREATE_CHANNEL || channel === PASSKEY_GET_CHANNEL
      ? ipcRenderer.invoke(channel, publicKey)
      : Promise.reject(new Error("Unsupported passkey channel.")),
};

contextBridge.executeInMainWorld({
  func: installPasskeyWorld,
  args: [host],
});
