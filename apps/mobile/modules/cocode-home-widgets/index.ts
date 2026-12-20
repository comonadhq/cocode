import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

interface IntentRequestEvent {
  readonly envelope: string;
}

interface CoCodeHomeWidgetsNativeModule {
  setHomeWidgetSnapshot(snapshotJson: string): void;
  readHomeWidgetEdits(): string;
  removeHomeWidgetEdits(keys: ReadonlyArray<string>, revs: ReadonlyArray<number>): void;
  clearHomeWidgetEdits(throughRevision?: number): void;
  setIntentCatalog(catalogJson: string): void;
  respondToIntent(requestId: string, responseJson: string): void;
  setIntentListenerReady(ready: boolean): void;
  addListener(
    eventName: "onIntentRequest",
    listener: (event: IntentRequestEvent) => void,
  ): { remove(): void };
}

function getNativeModule(): CoCodeHomeWidgetsNativeModule | null {
  if (Platform.OS !== "ios") return null;
  if (typeof requireOptionalNativeModule !== "function") return null;
  try {
    return requireOptionalNativeModule<CoCodeHomeWidgetsNativeModule>("CoCodeHomeWidgets");
  } catch {
    return null;
  }
}

let activeIntentListeners = 0;

export function isHomeWidgetsNativeAvailable(): boolean {
  return getNativeModule() !== null;
}

export function setHomeWidgetSnapshot(snapshotJson: string): void {
  getNativeModule()?.setHomeWidgetSnapshot(snapshotJson);
}

export function readHomeWidgetEdits(): string {
  return getNativeModule()?.readHomeWidgetEdits() ?? "{}";
}

export function removeHomeWidgetEdits(
  keys: ReadonlyArray<string>,
  revs: ReadonlyArray<number>,
): void {
  if (keys.length === 0) return;
  getNativeModule()?.removeHomeWidgetEdits(keys, revs);
}

export function clearHomeWidgetEdits(throughRevision?: number): void {
  getNativeModule()?.clearHomeWidgetEdits(throughRevision);
}

export function setIntentCatalog(catalogJson: string): void {
  getNativeModule()?.setIntentCatalog(catalogJson);
}

export function respondToIntent(requestId: string, responseJson: string): void {
  getNativeModule()?.respondToIntent(requestId, responseJson);
}

export function addIntentRequestListener(listener: (envelopeJson: string) => void): {
  remove(): void;
} {
  const native = getNativeModule();
  if (native === null) {
    return { remove: () => {} };
  }
  const subscription = native.addListener("onIntentRequest", (event) => {
    if (typeof event.envelope === "string") {
      listener(event.envelope);
    }
  });
  activeIntentListeners += 1;
  if (activeIntentListeners === 1) {
    native.setIntentListenerReady(true);
  }
  let removed = false;
  return {
    remove() {
      if (removed) return;
      removed = true;
      subscription.remove();
      activeIntentListeners = Math.max(0, activeIntentListeners - 1);
      if (activeIntentListeners === 0) {
        native.setIntentListenerReady(false);
      }
    },
  };
}
