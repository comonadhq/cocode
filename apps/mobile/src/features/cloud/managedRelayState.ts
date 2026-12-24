import { useAtomValue } from "@effect/atom-react";
import {
  createManagedRelayQueryManager,
  managedRelaySessionAtom,
  readManagedRelaySnapshotState,
} from "@cocode/client-runtime/relay";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
  runAtomCommand,
} from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
  RelayHostRequest,
} from "@cocode/contracts/relay";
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

export const decideManagedRelayHostRequestCommand = createRuntimeCommand(managedRelayAtomRuntime, {
  label: "mobile:managed-relay:decide-host-request",
  scheduler: managedRelayMutationScheduler,
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueryManager.decideHostRequest>[1], registry) =>
    managedRelayQueryManager.decideHostRequest(registry, input),
});

const EMPTY_HOST_REQUESTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayHostRequest>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("managed-relay:mobile:host-requests:null"));

export function useManagedRelayHostRequests({ poll = true }: { readonly poll?: boolean } = {}) {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const { hostRequestsAtom, hostRequestListAtom } = managedRelayQueryManager;
  const atom = accountId
    ? (poll ? hostRequestsAtom : hostRequestListAtom)(accountId)
    : EMPTY_HOST_REQUESTS_ATOM;
  const snapshot = readManagedRelaySnapshotState(useAtomValue(atom));
  const refresh = () => {
    if (accountId) managedRelayQueryManager.refreshHostRequests(appAtomRegistry, accountId);
  };
  return { ...snapshot, accountId, refresh };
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
  const result = useAtomValue(atom);
  const snapshot = readManagedRelaySnapshotState(result);
  const refresh = () => {
    if (accountId) {
      managedRelayQueryManager.refreshEnvironments(appAtomRegistry, accountId);
    }
  };

  return {
    ...snapshot,
    accountId,
    refresh,
  };
}

const EMPTY_DEVICES_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayClientDeviceRecord>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("managed-relay:mobile:devices:null"));

export function useManagedRelayDevices() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const atom = accountId ? managedRelayQueryManager.devicesAtom(accountId) : EMPTY_DEVICES_ATOM;
  const snapshot = readManagedRelaySnapshotState(useAtomValue(atom));
  const refresh = () => {
    if (accountId) managedRelayQueryManager.refreshDevices(appAtomRegistry, accountId);
  };
  return { ...snapshot, accountId, refresh };
}

export function refreshManagedRelayEnvironments(): void {
  const session = appAtomRegistry.get(managedRelaySessionAtom);
  if (session) {
    managedRelayQueryManager.refreshEnvironments(appAtomRegistry, session.accountId);
  }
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
