import * as Atom from "effect/reactivity/Atom";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { AccountView } from "../cloud/AccountView";
import { useProfileEntry } from "../settings/profile/useProfileEntry";
import { openSettings } from "../settings/settings-navigation";

export function openSignIn() {
  rootNavigationRef.navigate("SettingsAuth");
}

export const accountSheetPresentedAtom = Atom.make(false);

export function AccountSheetHost() {
  return null;
}

export function AccountRouteScreen() {
  const navigation = useNavigation();
  const { opensSignIn } = useProfileEntry();
  const [showsSignIn] = useState(opensSignIn);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- a deep link landed on this route with no sign-in to show; leave it and open the Profile page once it is gone
  useEffect(() => {
    if (showsSignIn) return;
    navigation.goBack();
    return () => openSettings(rootNavigationRef, "SettingsProfile");
  }, [navigation, showsSignIn]);
  return showsSignIn ? <AccountView onClose={() => navigation.goBack()} /> : null;
}
