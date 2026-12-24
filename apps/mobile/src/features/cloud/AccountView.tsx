import { signOutFailedText } from "@cocode/client-runtime/relay";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { CoCodeConnectProfilePage } from "./CoCodeConnectProfilePage";
import { signInWithGoogle, signOut, useAuth, useSupabaseAuthClient, useUser } from "./supabaseAuth";

type AuthAction = "google" | "sign-out";

/** Sign-in or the profile. Signing in or out finishes its job, so it closes. */
export function AccountView(props: { readonly onClose: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const client = useSupabaseAuthClient();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<AuthAction | null>(null);
  const pendingRef = useRef<AuthAction | null>(null);
  // Fixed once auth loads, so signing out closes the profile instead of flashing the
  // sign-in form, and signing in closes before onboarding presents its own sheet.
  const [shownSignedIn, setShownSignedIn] = useState<boolean | null>(null);
  if (isLoaded && shownSignedIn === null) setShownSignedIn(isSignedIn === true);
  const { onClose } = props;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- closes the sheet when Supabase auth reports a sign-in or sign-out
  useEffect(() => {
    if (shownSignedIn !== null && isLoaded && (isSignedIn === true) !== shownSignedIn) onClose();
  }, [isLoaded, isSignedIn, onClose, shownSignedIn]);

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
      setError(
        caught instanceof Error && caught.message ? caught.message : gt`Something went wrong.`,
      );
    }
    pendingRef.current = null;
    setPending(null);
  };

  const emailAddress = user?.primaryEmailAddress?.emailAddress ?? gt`Signed in`;
  const busy = pending !== null;
  const title = shownSignedIn ? gt`Account` : gt`Sign in`;
  const closeLabel = shownSignedIn ? gt`Close account` : gt`Close sign in`;

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      {Platform.select({
        ios: (
          <SheetHeader
            presentation="inline"
            title={title}
            onClose={onClose}
            accessibilityLabel={closeLabel}
          />
        ),
        default: <AppBar title={title} onClose={onClose} closeAccessibilityLabel={closeLabel} />,
      })}
      {shownSignedIn === null ? null : shownSignedIn ? (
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
                  const result = await signOut(client);
                  if (result.kind === "failed") {
                    setError(signOutFailedText("this-device", result, m));
                  }
                })
              }
              tone="secondary"
            />
            {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
          </View>
          <CoCodeConnectProfilePage />
        </View>
      ) : (
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-4 pb-8"
          keyboardShouldPersistTaps="handled"
        >
          <Text className="text-base text-foreground-muted">
            {gt`Sign in with the Google account that uses your CoCode email.`}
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
      )}
    </View>
  );
}
