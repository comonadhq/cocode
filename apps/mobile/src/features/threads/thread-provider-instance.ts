import { useMemo } from "react";

import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import {
  createThreadRowProviderInstanceResolver,
  type ThreadRowProviderInstance,
} from "@cocode/client-runtime/state/thread-provider-instance";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";

import type { ThreadListProvider } from "../../state/thread-list-environments";

export {
  createThreadRowProviderInstanceResolver,
  resolveThreadProviderInstance,
  type ThreadRowProviderInstance,
} from "@cocode/client-runtime/state/thread-provider-instance";

export function useThreadRowProviderInstanceResolver(
  providersByEnvironmentId: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadListProvider>>,
): (thread: EnvironmentThreadShell) => ThreadRowProviderInstance | null {
  return useMemo(
    () => createThreadRowProviderInstanceResolver(providersByEnvironmentId),
    [providersByEnvironmentId],
  );
}
