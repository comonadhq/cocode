import { installPasskeyBridge } from "./PasskeyBridge.ts";

export interface PasskeyWorldHost {
  readonly invokePasskey: Parameters<typeof installPasskeyBridge>[0];
}

export function installPasskeyWorld(host: PasskeyWorldHost): void {
  installPasskeyBridge(host.invokePasskey);
}
