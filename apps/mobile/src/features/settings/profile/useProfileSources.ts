import { useAtomValue } from "@effect/atom-react";
import {
  cloudAccountStateAtom,
  type Discovery,
  keepLastChecks,
  managedRelaySessionAtom,
  type ProfileSources,
  type SharedContextAccount,
  type SharedContextHint,
} from "@cocode/client-runtime/relay";
import { reportAtomCommandResult, settleAsyncResult } from "@cocode/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "react-native";

import { environmentCatalog } from "../../../connection/catalog";
import { runtime } from "../../../lib/runtime";
import { loadOrCreateAgentAwarenessDeviceId } from "../../../persistence/imperative";
import { connectedEnvironmentIdsAtom } from "../../../state/presentation";
import { relayEnvironmentDiscovery } from "../../../state/relay";
import {
  getAgentAwarenessRegistrationStatus,
  reregisterAgentAwarenessDevice,
  subscribeAgentAwarenessRegistrationStatus,
} from "../../agent-awareness/remoteRegistration";
import { refreshManagedRelayPhones, useManagedRelayLists } from "../../cloud/managedRelayState";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { sharedContextAccount } from "../../cloud/sharedContextState";
import { useAuth } from "../../cloud/supabaseAuth";
import { type PhoneRegistration, useRegistrationStatus } from "./profilePageState";

export const PHONE_REGISTRATION: PhoneRegistration = {
  getStatus: getAgentAwarenessRegistrationStatus,
  subscribe: subscribeAgentAwarenessRegistrationStatus,
  send: async () => {
    const result = await settleAsyncResult(() =>
      runtime.runPromiseExit(reregisterAgentAwarenessDevice()),
    );
    reportAtomCommandResult(result, { label: "register this phone again" });
    return result._tag === "Success" ? "accepted" : "refused";
  },
  readPhones: refreshManagedRelayPhones,
};

const thisPhoneIdAtom = Atom.make(Effect.promise(loadOrCreateAgentAwarenessDeviceId)).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:profile:this-phone-id"),
);

interface AccountChecks {
  readonly accountId: string | null;
  readonly discovery: Discovery.RelayEnvironmentDiscoveryState;
}

const lastChecksAtom = Atom.make((get): AccountChecks => {
  const accountId = get(managedRelaySessionAtom)?.accountId ?? null;
  const current = get(relayEnvironmentDiscovery.stateValueAtom);
  const last = Option.getOrNull(get.self<AccountChecks>());
  return {
    accountId,
    discovery: last?.accountId === accountId ? keepLastChecks(last.discovery, current) : current,
  };
}).pipe(Atom.withLabel("mobile:profile:last-checks"));

const SHARED_CONTEXT_NOT_READ_ATOM = Atom.make<SharedContextAccount.SharedContextAccountOverview>({
  kind: "signed-out",
}).pipe(Atom.withLabel("mobile:profile:shared-context-not-read"));

const SHARED_CONTEXT_HINTS = {
  "signed-out": "quiet",
  loading: "quiet",
  failed: "quiet",
  disabled: "off",
  ready: "on",
} as const satisfies Record<
  SharedContextAccount.SharedContextAccountOverview["kind"],
  SharedContextHint
>;

export function useProfileSources({ read }: { readonly read: boolean }): ProfileSources {
  const { isLoaded, authConfirmed, session } = useAuth({ treatPendingAsSignedOut: false });
  const account = useAtomValue(cloudAccountStateAtom);
  const lists = useManagedRelayLists({ read });
  const { discovery } = useAtomValue(lastChecksAtom);
  const connectedIds = useAtomValue(connectedEnvironmentIdsAtom);
  const network = useAtomValue(environmentCatalog.networkStatusValueAtom);
  const sharedContext = useAtomValue(
    read ? sharedContextAccount.accountAtom : SHARED_CONTEXT_NOT_READ_ATOM,
  );
  const deviceId = AsyncResult.getOrElse(useAtomValue(thisPhoneIdAtom), () => null);
  const status = useRegistrationStatus(PHONE_REGISTRATION);
  return {
    availability: hasCloudPublicConfig() ? "available" : "not-configured",
    auth: { isLoaded, authConfirmed, user: session?.user },
    account,
    ...lists,
    discovery,
    connectedHere: new Set(connectedIds),
    deviceOffline: network === "offline",
    sharedContext: SHARED_CONTEXT_HINTS[sharedContext.kind],
    thisPhone: Platform.OS === "ios" ? { deviceId, status } : null,
  };
}
