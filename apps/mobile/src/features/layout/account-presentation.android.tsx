import { cloudAccountStateAtom } from "@cocode/client-runtime/relay";
import * as Atom from "effect/reactivity/Atom";
import { useNavigation } from "@react-navigation/native";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { AccountView } from "../cloud/AccountView";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { openSettings } from "../settings/settings-navigation";

/** Opens sign-in, or the Profile page when signed in. Android shows sign-in as a route. */
export function openAccount() {
  const isSignedIn = "accountId" in appAtomRegistry.get(cloudAccountStateAtom);
  if (isSignedIn) {
    openSettings(rootNavigationRef, "SettingsProfile");
  } else {
    rootNavigationRef.navigate("SettingsAuth");
  }
}

export const accountSheetPresentedAtom = Atom.make(false);

export function AccountSheetHost() {
  return null;
}

export function AccountRouteScreen() {
  const navigation = useNavigation();
  return hasCloudPublicConfig() ? <AccountView onClose={() => navigation.goBack()} /> : null;
}
