import { useAtomValue } from "@effect/atom-react";
import {
  cloudAccountStateAtom,
  createLastChecksAtom,
  type ProfileSources,
} from "@cocode/client-runtime/relay";

import { useAuth } from "../../../auth/AuthProvider";
import { useManagedRelayAccountLists } from "../../../cloud/managedRelayState";
import { cloudAvailability } from "../../../cloud/publicConfig";
import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { environmentCatalog } from "../../../connection/catalog";
import { useConnectedEnvironmentIds } from "../../../state/environments";
import { relayEnvironmentDiscovery } from "../../../state/relay";

const lastChecksAtom = createLastChecksAtom(relayEnvironmentDiscovery.stateValueAtom);

export function useProfileSources(): ProfileSources {
  const { isLoaded, authConfirmed, session } = useAuth();
  const { accountId, ...lists } = useManagedRelayAccountLists();
  return {
    ...lists,
    availability: cloudAvailability(),
    auth: { isLoaded, authConfirmed, user: session?.user },
    account: useAtomValue(cloudAccountStateAtom),
    relayAccountId: accountId,
    discovery: useAtomValue(lastChecksAtom),
    connectedHere: new Set(useConnectedEnvironmentIds()),
    deviceOffline: useAtomValue(environmentCatalog.networkStatusValueAtom) === "offline",
    sharedContext: useAtomValue(sharedContextAccount.accountAtom, ({ kind }) => kind),
    thisPhone: null,
  };
}
