import { useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import {
  createGuestShareExpirySubscription as createSubscription,
  guestShareEvaluationNow,
  parseGuestShareDeadlineMs,
  type AppStateListenerSource,
  type GuestShareExpirySubscription,
} from "./guestShareExpiry.logic";

export {
  guestShareEvaluationNow,
  parseGuestShareDeadlineMs,
  type AppStateListenerSource,
  type GuestShareExpirySubscription,
};

export function createGuestShareExpirySubscription(
  guestShareExpiresAt: string | null | undefined,
  appState: AppStateListenerSource = AppState,
): GuestShareExpirySubscription {
  return createSubscription(guestShareExpiresAt, appState);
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
