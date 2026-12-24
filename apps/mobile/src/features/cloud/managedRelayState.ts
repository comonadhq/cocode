import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  createManagedRelayQueryManager,
  managedRelaySessionAtom,
  type ProfileSources,
  readManagedRelaySnapshotState,
} from "@cocode/client-runtime/relay";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
  runAtomCommand,
} from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@cocode/contracts/relay";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import * as Runtime from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";

const managedRelayAtomRuntime = Atom.runtime(Runtime.layer);

const managedRelayQueryManager = createManagedRelayQueryManager(managedRelayAtomRuntime, {
  refreshDiscovery: (registry) =>
    void runAtomCommand(registry, relayEnvironmentDiscovery.refreshAfterMutation, undefined),
});

const managedRelayMutationScheduler = createAtomCommandScheduler();

export const deregisterManagedRelayEnvironmentCommand = createRuntimeCommand(
  managedRelayAtomRuntime,
  {
    label: "mobile:managed-relay:deregister-environment",
    scheduler: managedRelayMutationScheduler,
    concurrency: {
      mode: "serial",
      key: (input: { readonly accountId: string; readonly environmentId: EnvironmentId }) =>
        input.accountId,
    },
    execute: (input, registry) => managedRelayQueryManager.deregisterEnvironment(registry, input),
  },
);

export const removeManagedRelayPhoneCommand = createRuntimeCommand(managedRelayAtomRuntime, {
  label: "mobile:managed-relay:remove-phone",
  scheduler: managedRelayMutationScheduler,
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueryManager.removeDevice>[1], registry) =>
    managedRelayQueryManager.removeDevice(registry, input),
});

export const decideManagedRelayHostRequestCommand = createRuntimeCommand(managedRelayAtomRuntime, {
  label: "mobile:managed-relay:decide-host-request",
  scheduler: managedRelayMutationScheduler,
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueryManager.decideHostRequest>[1], registry) =>
    managedRelayQueryManager.decideHostRequest(registry, input),
});

const NOT_READ_ATOM = Atom.make(AsyncResult.initial<never>()).pipe(
  Atom.withLabel("managed-relay:mobile:not-read"),
);

export function useManagedRelayHostRequests({ poll }: { readonly poll: boolean }) {
  const { hostRequestListAtom, hostRequestsAtom } = managedRelayQueryManager;
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const atom =
    accountId === null ? NOT_READ_ATOM : (poll ? hostRequestsAtom : hostRequestListAtom)(accountId);
  return { accountId, refresh: useAtomRefresh(atom) };
}

export function useManagedRelayLists({
  read,
}: {
  readonly read: boolean;
}): Pick<ProfileSources, "relayAccountId" | "requests" | "environments" | "phones"> {
  const { devicesAtom, environmentsAtom, hostRequestListAtom } = managedRelayQueryManager;
  const relayAccountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const accountId = read ? relayAccountId : null;
  return {
    relayAccountId,
    requests: useAtomValue(accountId === null ? NOT_READ_ATOM : hostRequestListAtom(accountId)),
    environments: useAtomValue(accountId === null ? NOT_READ_ATOM : environmentsAtom(accountId)),
    phones: useAtomValue(accountId === null ? NOT_READ_ATOM : devicesAtom(accountId)),
  };
}

const EMPTY_ENVIRONMENTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayClientEnvironmentRecord>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("managed-relay:mobile:environments:null"));

export function useManagedRelayEnvironments() {
  const session = useAtomValue(managedRelaySessionAtom);
  const accountId = session?.accountId ?? null;
  const atom = accountId
    ? managedRelayQueryManager.environmentsAtom(accountId)
    : EMPTY_ENVIRONMENTS_ATOM;
  return readManagedRelaySnapshotState(useAtomValue(atom));
}

export function refreshManagedRelayEnvironments(): void {
  const session = appAtomRegistry.get(managedRelaySessionAtom);
  if (session) {
    managedRelayQueryManager.refreshEnvironments(appAtomRegistry, session.accountId);
  }
}

export function refreshManagedRelayPhones(): void {
  const session = appAtomRegistry.get(managedRelaySessionAtom);
  if (session) managedRelayQueryManager.refreshDevices(appAtomRegistry, session.accountId);
}

export function refreshManagedRelayLists(): void {
  const session = appAtomRegistry.get(managedRelaySessionAtom);
  if (!session) return;
  managedRelayQueryManager.refreshHostRequests(appAtomRegistry, session.accountId);
  managedRelayQueryManager.refreshEnvironments(appAtomRegistry, session.accountId);
  managedRelayQueryManager.refreshDevices(appAtomRegistry, session.accountId);
}

export function readManagedRelayLinkedAtByEnvironment(): ReadonlyMap<EnvironmentId, string> {
  const session = appAtomRegistry.get(managedRelaySessionAtom);
  if (!session) return new Map();
  const snapshot = readManagedRelaySnapshotState(
    appAtomRegistry.get(managedRelayQueryManager.environmentsAtom(session.accountId)),
  );
  const map = new Map<EnvironmentId, string>();
  for (const record of snapshot.data ?? []) {
    map.set(record.environmentId, record.linkedAt);
  }
  return map;
}
