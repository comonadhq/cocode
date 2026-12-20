import type { SharedContextFlow } from "@cocode/client-runtime/relay";
import type { AccountId, DeletionScope } from "@cocode/contracts/sharedContext";
import { mSource, msg, type M } from "gt-react-native";

export type GlobalSharedContextRequest =
  | {
      readonly id: number;
      readonly kind: "intent";
      readonly rowKey: string;
      readonly intent: SharedContextFlow.Intent;
      readonly accountId: AccountId;
    }
  | {
      readonly id: number;
      readonly kind: "delete-history";
      readonly accountId: AccountId;
      readonly scopes: ReadonlyArray<DeletionScope>;
    };

let currentRequest: GlobalSharedContextRequest | null = null;
let nextRequestId = 0;
const listeners = new Set<() => void>();

function setRequest(next: GlobalSharedContextRequest | null) {
  currentRequest = next;
  for (const listener of listeners) listener();
}

export function deleteScopeActionLabel(scope: DeletionScope, resolve: M = mSource): string {
  switch (scope._tag) {
    case "thread-history":
      return resolve(msg("Delete thread history"));
    case "shared-project":
      return resolve(msg("Delete project history"));
    case "account-archive":
      return resolve(msg("Delete account archive"));
    case "record":
      return resolve(msg("Delete memory"));
    case "source-units":
      return resolve(msg("Delete captured history"));
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

export function deleteScopeIntent(
  scope: DeletionScope,
  resolve: M = mSource,
): SharedContextFlow.Intent {
  return {
    kind: "delete",
    label: deleteScopeActionLabel(scope, resolve),
    scope,
  };
}

export function openSharedContextFlowIntent(input: {
  readonly rowKey: string;
  readonly intent: SharedContextFlow.Intent;
  readonly accountId: AccountId;
}): number {
  const id = ++nextRequestId;
  setRequest({
    id,
    kind: "intent",
    rowKey: input.rowKey,
    intent: input.intent,
    accountId: input.accountId,
  });
  return id;
}

export function openSharedContextDeleteHistoryFollowUp(input: {
  readonly accountId: AccountId;
  readonly scopes: ReadonlyArray<DeletionScope>;
}): number | null {
  if (input.scopes.length === 0) return null;
  const id = ++nextRequestId;
  setRequest({
    id,
    kind: "delete-history",
    accountId: input.accountId,
    scopes: input.scopes,
  });
  return id;
}

export function clearGlobalSharedContextRequest(id?: number): void {
  if (id !== undefined && currentRequest?.id !== id) return;
  setRequest(null);
}

export function readGlobalSharedContextRequest(): GlobalSharedContextRequest | null {
  return currentRequest;
}

export function subscribeGlobalSharedContextRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
