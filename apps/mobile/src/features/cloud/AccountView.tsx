import { pageText } from "@cocode/client-runtime/relay";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { signInWithGoogle, useAuth, useSupabaseAuthClient } from "./supabaseAuth";

/** Sign-in. Signing in finishes its job, so it closes before onboarding presents its own sheet. */
export function AccountView({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const client = useSupabaseAuthClient();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- closes the sheet when Supabase auth reports a sign-in
  useEffect(() => {
    if (isSignedIn) onClose();
  }, [isSignedIn, onClose]);

  const signIn = async () => {
    if (!client) {
      setError(gt`Sign-in is unavailable.`);
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = true;
    setError(null);
    setPending(true);
    try {
      await signInWithGoogle(client);
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message ? caught.message : gt`Something went wrong.`,
      );
    }
    pendingRef.current = false;
    setPending(false);
  };

  const title = gt`Sign in`;
  const closeLabel = gt`Close sign in`;
  const checking = pageText({ kind: "checking" }, m);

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
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4 pb-8"
        keyboardShouldPersistTaps="handled"
      >
        {isLoaded ? (
          <>
            <Text className="text-base text-foreground-muted">
              {gt`Sign in with the Google account that uses your CoCode email.`}
            </Text>
            <Button
              disabled={pending}
              fullWidth
              label={gt`Continue with Google`}
              loading={pending}
              onPress={() => void signIn()}
              tone="primary"
            />
            {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
          </>
        ) : (
          <>
            <Text className="text-base text-foreground">{checking.title}</Text>
            <Text className="text-base text-foreground-muted">{checking.detail}</Text>
          </>
        )}
      </ScrollView>
    </View>
  );
}
