import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";
import { FormSheet } from "react-native-screens";
import { useResolveClassNames } from "uniwind";
import * as Atom from "effect/reactivity/Atom";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { AccountView } from "../cloud/AccountView";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { useProfileEntry } from "../settings/profile/useProfileEntry";
import { openSettings } from "../settings/settings-navigation";

// iOS shows the account in a sheet of its own: the iPhone Duo's side rail never takes the bars
// of Clerk's navigation stack inside a native-stack screen.
const accountSheetAtom = Atom.make<"closed" | "open" | "closing">("closed").pipe(Atom.keepAlive);

export const accountSheetPresentedAtom = Atom.make((get) => get(accountSheetAtom) !== "closed");

export function openSignIn() {
  appAtomRegistry.set(accountSheetAtom, "open");
}

function closeSignIn() {
  appAtomRegistry.set(accountSheetAtom, "closing");
}

const hostLayersAtom = Atom.make<readonly object[]>([]).pipe(Atom.keepAlive);

/**
 * Mounted at the app root and in each full-screen modal screen. The sheet presents from the
 * topmost controller in its host's window, and a full-screen modal takes the screens under it
 * out of the window, so the most recently mounted host presents it.
 */
export function AccountSheetHost() {
  const [layer] = useState(() => ({}));
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- registers this host as a presentation layer while it is mounted
  useEffect(() => {
    appAtomRegistry.update(hostLayersAtom, (layers) => [...layers, layer]);
    return () =>
      appAtomRegistry.update(hostLayersAtom, (layers) => layers.filter((l) => l !== layer));
  }, [layer]);
  const ownsSheet = useAtomValue(hostLayersAtom).at(-1) === layer;
  const presentation = useAtomValue(accountSheetAtom);
  function onDismiss() {
    appAtomRegistry.set(accountSheetAtom, "closed");
  }
  const containerStyle = useResolveClassNames("bg-sheet");
  if (!ownsSheet || presentation === "closed" || !hasCloudPublicConfig()) return null;
  return (
    <FormSheet
      isOpen={presentation === "open"}
      nativeContainerStyle={containerStyle}
      onDismiss={onDismiss}
      onNativeDismiss={onDismiss}
    >
      <View collapsable={false} className="absolute inset-0">
        <AccountView onClose={closeSignIn} />
      </View>
    </FormSheet>
  );
}

// native-stack unmounts this route only after its dismissal has finished, so the sheet never
// presents over the closing route.
export function AccountRouteScreen() {
  const navigation = useNavigation();
  const { opensSignIn } = useProfileEntry();
  const openEntry = useEffectEvent(() =>
    opensSignIn ? openSignIn() : openSettings(rootNavigationRef, "SettingsProfile"),
  );
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- a deep link landed on this route; leave it and open sign-in or the Profile page once it is gone
  useEffect(() => {
    navigation.goBack();
    return () => openEntry();
  }, [navigation]);
  return null;
}
