import { useAtomValue } from "@effect/atom-react";
import {
  cloudAccountStateAtom,
  type Discovery,
  keepLastChecks,
  type ProfileSources,
  type SharedContextAccount,
  type SharedContextHint,
} from "@cocode/client-runtime/relay";
import { useState } from "react";

import { useAuth } from "../../../auth/AuthProvider";
import { useManagedRelayAccountLists } from "../../../cloud/managedRelayState";
import { cloudAvailability } from "../../../cloud/publicConfig";
import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { environmentCatalog } from "../../../connection/catalog";
import {
  useConnectedEnvironmentIds,
  useRelayEnvironmentDiscovery,
} from "../../../state/environments";

function sharedContextHint(
  account: SharedContextAccount.SharedContextAccountOverview,
): SharedContextHint {
  switch (account.kind) {
    case "ready":
      return "on";
    case "disabled":
      return "off";
    case "signed-out":
    case "loading":
    case "failed":
      return "quiet";
  }
}

function useDiscoveryWithLastChecks(
  accountId: string | null,
): Discovery.RelayEnvironmentDiscoveryState {
  const current = useRelayEnvironmentDiscovery();
  const [seen, setSeen] = useState({ accountId, current, shown: current });
  if (seen.accountId === accountId && seen.current === current) return seen.shown;
  const shown = seen.accountId === accountId ? keepLastChecks(seen.shown, current) : current;
  setSeen({ accountId, current, shown });
  return shown;
}

export function useProfileSources(): ProfileSources {
  const { isLoaded, authConfirmed, session } = useAuth();
  const { accountId, ...lists } = useManagedRelayAccountLists();
  return {
    ...lists,
    availability: cloudAvailability(),
    auth: { isLoaded, authConfirmed, user: session?.user },
    account: useAtomValue(cloudAccountStateAtom),
    relayAccountId: accountId,
    discovery: useDiscoveryWithLastChecks(accountId),
    connectedHere: new Set(useConnectedEnvironmentIds()),
    deviceOffline: useAtomValue(environmentCatalog.networkStatusValueAtom) === "offline",
    sharedContext: useAtomValue(sharedContextAccount.accountAtom, sharedContextHint),
    thisPhone: null,
  };
}
