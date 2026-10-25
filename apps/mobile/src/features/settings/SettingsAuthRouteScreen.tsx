import { useNavigation } from "@react-navigation/native";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { T3ConnectProfilePage } from "../cloud/T3ConnectProfilePage";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  sendEmailSignInCode,
  signInWithGitHub,
  signOut,
  useAuth,
  useSupabaseAuthClient,
  useUser,
  verifyEmailSignInCode,
} from "../cloud/supabaseAuth";
import { SettingsScreen } from "./components/SettingsScreen";

type AuthAction = "email" | "verify" | "github" | "sign-out";

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}

export function SettingsAuthRouteScreen() {
  const navigation = useNavigation();

  useLayoutEffect(() => {
    if (!hasCloudPublicConfig()) {
      navigation.goBack();
    }
  }, [navigation]);

  return hasCloudPublicConfig() ? <ConfiguredSettingsAuthRouteScreen /> : null;
}

function ConfiguredSettingsAuthRouteScreen() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const client = useSupabaseAuthClient();
  const navigation = useNavigation();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<AuthAction | null>(null);
  const pendingRef = useRef<AuthAction | null>(null);
  const [hasBeenSignedIn, setHasBeenSignedIn] = useState(isSignedIn === true);
  if (isSignedIn && !hasBeenSignedIn) setHasBeenSignedIn(true);

  useEffect(() => {
    if (hasBeenSignedIn && isLoaded && isSignedIn === false) {
      navigation.goBack();
    }
  }, [hasBeenSignedIn, isLoaded, isSignedIn, navigation]);

  const run = async (action: AuthAction, task: () => Promise<void>) => {
    if (!client) {
      setError("Sign-in is unavailable.");
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = action;
    setError(null);
    setPending(action);
    try {
      await task();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      pendingRef.current = null;
      setPending(null);
    }
  };

  const handleSendCode = () => {
    const trimmed = email.trim();
    if (!trimmed.includes("@")) {
      setError("Enter an email address.");
      return;
    }
    void run("email", async () => {
      if (!client) return;
      await sendEmailSignInCode(client, trimmed);
      setCodeSent(true);
    });
  };

  const handleVerify = () => {
    const trimmedEmail = email.trim();
    const token = code.trim();
    if (token.length < 6) {
      setError("Enter the 6-digit code.");
      return;
    }
    void run("verify", async () => {
      if (!client) return;
      await verifyEmailSignInCode(client, trimmedEmail, token);
    });
  };

  const emailAddress = user?.primaryEmailAddress?.emailAddress ?? "Signed in";
  const busy = pending !== null;

  return (
    <SettingsScreen title={isSignedIn ? "Account" : "Sign in"}>
      {isLoaded && hasBeenSignedIn ? (
        <View className="flex-1">
          <View className="gap-3 px-5 pt-4 pb-2">
            <Text className="text-base text-foreground">{emailAddress}</Text>
            <Button
              fullWidth
              label="Sign out"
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
          <T3ConnectProfilePage />
        </View>
      ) : isLoaded ? (
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-4 pb-8"
          keyboardShouldPersistTaps="handled"
        >
          <Text className="text-base text-foreground-muted">
            Sign in with your email or GitHub account.
          </Text>
          <TextInput
            accessibilityLabel="Email"
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect={false}
            keyboardType="email-address"
            onChangeText={setEmail}
            onSubmitEditing={handleSendCode}
            placeholder="Email"
            returnKeyType="send"
            textContentType="emailAddress"
            value={email}
          />
          <Button
            disabled={busy || !email.trim().includes("@")}
            fullWidth
            label="Send code"
            loading={pending === "email"}
            onPress={handleSendCode}
            tone="primary"
          />
          {codeSent ? (
            <>
              <TextInput
                accessibilityLabel="Sign-in code"
                autoComplete="one-time-code"
                keyboardType="number-pad"
                maxLength={6}
                onChangeText={setCode}
                onSubmitEditing={handleVerify}
                placeholder="6-digit code"
                textContentType="oneTimeCode"
                value={code}
              />
              <Button
                disabled={busy || code.trim().length < 6}
                fullWidth
                label="Verify"
                loading={pending === "verify"}
                onPress={handleVerify}
                tone="primary"
              />
            </>
          ) : null}
          <Button
            disabled={busy}
            fullWidth
            label="Continue with GitHub"
            loading={pending === "github"}
            onPress={() =>
              void run("github", async () => {
                if (!client) return;
                await signInWithGitHub(client);
              })
            }
            tone="secondary"
          />
          {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
        </ScrollView>
      ) : null}
    </SettingsScreen>
  );
}
