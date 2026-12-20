import { useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages, type M } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { CoCodeConnectProfilePage } from "../cloud/CoCodeConnectProfilePage";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  signInWithGoogle,
  signOut,
  useAuth,
  useSupabaseAuthClient,
  useUser,
} from "../cloud/supabaseAuth";
import { SettingsScreen } from "./components/SettingsScreen";

type AuthAction = "google" | "sign-out";

function errorMessage(error: unknown, resolve: M): string {
  return error instanceof Error && error.message
    ? error.message
    : resolve(msg("Something went wrong."));
}

// Without cloud config the app has no entry point here and appLinking drops the deep link.
export function SettingsAuthRouteScreen() {
  return hasCloudPublicConfig() ? <ConfiguredSettingsAuthRouteScreen /> : null;
}

function ConfiguredSettingsAuthRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const client = useSupabaseAuthClient();
  const navigation = useNavigation();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<AuthAction | null>(null);
  const pendingRef = useRef<AuthAction | null>(null);
  const [hasBeenSignedIn, setHasBeenSignedIn] = useState(isSignedIn === true);
  if (isSignedIn && !hasBeenSignedIn) setHasBeenSignedIn(true);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- pops the navigator when Supabase auth reports a sign-out from this screen or an ended session
  useEffect(() => {
    if (hasBeenSignedIn && isLoaded && isSignedIn === false) {
      navigation.goBack();
    }
  }, [hasBeenSignedIn, isLoaded, isSignedIn, navigation]);

  const run = async (action: AuthAction, task: () => Promise<void>) => {
    if (!client) {
      setError(gt`Sign-in is unavailable.`);
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = action;
    setError(null);
    setPending(action);
    try {
      await task();
    } catch (caught) {
      setError(errorMessage(caught, m));
    }
    pendingRef.current = null;
    setPending(null);
  };

  const emailAddress = user?.primaryEmailAddress?.emailAddress ?? gt`Signed in`;
  const busy = pending !== null;

  return (
    <SettingsScreen title={isSignedIn ? gt`Account` : gt`Sign in`}>
      {isLoaded && hasBeenSignedIn ? (
        <View className="flex-1">
          <View className="gap-3 px-5 pt-4 pb-2">
            <Text className="text-base text-foreground">{emailAddress}</Text>
            <Button
              fullWidth
              label={gt`Sign out`}
              loading={pending === "sign-out"}
              disabled={busy}
              onPress={() =>
                void run("sign-out", async () => {
                  if (!client) return;
                  await signOut(client);
                })
              }
              tone="secondary"
            />
            {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
          </View>
          <CoCodeConnectProfilePage />
        </View>
      ) : isLoaded ? (
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-4 pb-8"
          keyboardShouldPersistTaps="handled"
        >
          <Text className="text-base text-foreground-muted">
            <T>Sign in with the Google account that uses your CoCode email.</T>
          </Text>
          <Button
            disabled={busy}
            fullWidth
            label={gt`Continue with Google`}
            loading={pending === "google"}
            onPress={() =>
              void run("google", async () => {
                if (!client) return;
                await signInWithGoogle(client);
              })
            }
            tone="primary"
          />
          {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
        </ScrollView>
      ) : null}
    </SettingsScreen>
  );
}
