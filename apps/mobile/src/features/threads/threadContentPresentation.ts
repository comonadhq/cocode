import type { EnvironmentConnectionPhase } from "@cocode/client-runtime/connection";
import type { EnvironmentThreadStatus } from "@cocode/client-runtime/state/threads";

export type ThreadContentPresentation =
  | { readonly kind: "ready" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "unavailable";
      readonly title: string;
      readonly detail: string;
    };

function connectionCanLoadThreadDetail(state: EnvironmentConnectionPhase): boolean {
  return state === "connected" || state === "connecting" || state === "reconnecting";
}

// Shared so the thread screen's props keep their identity across renders.
export const THREAD_CONTENT_READY: ThreadContentPresentation = { kind: "ready" };
const THREAD_CONTENT_LOADING: ThreadContentPresentation = { kind: "loading" };

export function projectThreadContentPresentation(input: {
  readonly hasDetail: boolean;
  readonly detailError: string | null;
  readonly detailDeleted: boolean;
  readonly connectionState: EnvironmentConnectionPhase;
}): ThreadContentPresentation {
  if (input.hasDetail) {
    return THREAD_CONTENT_READY;
  }
  if (input.detailDeleted) {
    return {
      kind: "unavailable",
      title: "Thread unavailable",
      detail: "This thread was deleted or is no longer available.",
    };
  }
  if (input.detailError !== null) {
    return {
      kind: "unavailable",
      title: "Could not load conversation",
      detail: input.detailError,
    };
  }
  if (connectionCanLoadThreadDetail(input.connectionState)) {
    return THREAD_CONTENT_LOADING;
  }
  return {
    kind: "unavailable",
    title: "Messages not cached",
    detail: "Reconnect this environment to load the conversation.",
  };
}

export function threadSyncStatusLabel(input: {
  readonly status: EnvironmentThreadStatus;
  readonly presentation: ThreadContentPresentation["kind"];
  readonly connectionState: EnvironmentConnectionPhase;
  readonly detailError: string | null;
}): string | null {
  const pending =
    input.status === "empty" || input.status === "cached" || input.status === "synchronizing";
  if (
    !pending ||
    !connectionCanLoadThreadDetail(input.connectionState) ||
    input.detailError !== null
  ) {
    return null;
  }
  if (input.presentation === "ready") return "Syncing messages…";
  return input.presentation === "loading" ? "Loading messages…" : null;
}

export function threadConnectionStatusLabel(input: {
  readonly connectionState: EnvironmentConnectionPhase;
  readonly environmentLabel: string | null;
  readonly retryError: string | null;
}): string | null {
  if (input.connectionState !== "connecting" && input.connectionState !== "reconnecting") {
    return null;
  }
  const label = input.environmentLabel ?? "environment";
  return input.retryError === null
    ? `Reconnecting to ${label}…`
    : `Failed to connect. Retrying ${label}…`;
}
