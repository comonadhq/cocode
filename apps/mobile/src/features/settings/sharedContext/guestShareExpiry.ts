import { deadlineStore, type DeadlineStore } from "@cocode/client-runtime/clock";
import * as DateTime from "effect/DateTime";
import { useMemo, useSyncExternalStore } from "react";
import { AppState, type AppStateStatus } from "react-native";

export interface AppStateListenerSource {
  readonly addEventListener: (
    type: "change",
    listener: (state: AppStateStatus) => void,
  ) => { readonly remove: () => void };
}

export interface GuestShareExpirySubscription {
  readonly deadlineMs: number | null;
  readonly store: DeadlineStore;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => boolean;
}

export function parseGuestShareDeadlineMs(
  guestShareExpiresAt: string | null | undefined,
): number | null {
  if (typeof guestShareExpiresAt !== "string") return null;
  const parsed = Date.parse(guestShareExpiresAt);
  return Number.isFinite(parsed) ? parsed : null;
}

export function createGuestShareExpirySubscription(
  guestShareExpiresAt: string | null | undefined,
  appState: AppStateListenerSource = AppState,
): GuestShareExpirySubscription {
  const deadlineMs = parseGuestShareDeadlineMs(guestShareExpiresAt);
  const store = deadlineStore(deadlineMs);
  return {
    deadlineMs,
    store,
    subscribe: (listener) => {
      const unsubscribeStore = store.subscribe(listener);
      if (deadlineMs === null) return unsubscribeStore;
      const subscription = appState.addEventListener("change", (state) => {
        if (state === "active") store.refresh();
      });
      return () => {
        subscription.remove();
        unsubscribeStore();
      };
    },
    getSnapshot: () => store.getSnapshot(),
  };
}

export function guestShareEvaluationNow(
  deadlineMs: number | null,
  expired: boolean,
  nowMs: number = Date.now(),
): DateTime.Utc {
  if (deadlineMs !== null && expired) {
    return DateTime.makeUnsafe(Math.max(nowMs, deadlineMs));
  }
  return DateTime.makeUnsafe(nowMs);
}

export function useGuestShareExpiry(guestShareExpiresAt: string | null | undefined): {
  readonly deadlineMs: number | null;
  readonly expired: boolean;
} {
  const subscription = useMemo(
    () => createGuestShareExpirySubscription(guestShareExpiresAt),
    [guestShareExpiresAt],
  );
  const expired = useSyncExternalStore(
    subscription.subscribe,
    subscription.getSnapshot,
    subscription.getSnapshot,
  );
  return { deadlineMs: subscription.deadlineMs, expired };
}
