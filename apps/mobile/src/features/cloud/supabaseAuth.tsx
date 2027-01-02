import { type SupabaseClient } from "@supabase/supabase-js";
import * as ExpoCrypto from "expo-crypto";
import * as Linking from "expo-linking";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";

import {
  createSessionReader,
  createSupabaseAuthClient,
  runGoogleSignIn,
  type AuthSessionState,
  type GoogleSignInClient,
} from "./supabaseAuth.logic";

const secureStoreAuthStorage = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

interface AuthSnapshot extends AuthSessionState {
  readonly supabase: SupabaseClient | null;
  readonly getToken: () => Promise<string | null>;
  readonly refreshToken: () => Promise<string | null>;
  readonly recheck: () => Promise<void>;
  readonly isLoaded: boolean;
}

const SIGNED_OUT_AUTH: AuthSnapshot = {
  supabase: null,
  getToken: async () => null,
  refreshToken: async () => null,
  recheck: async () => undefined,
  isLoaded: true,
  session: null,
  authConfirmed: true,
};

const AuthContext = createContext<AuthSnapshot>(SIGNED_OUT_AUTH);

export async function signInWithGoogle(client: GoogleSignInClient): Promise<void> {
  return runGoogleSignIn(client, {
    createRedirectUrl: (path) => Linking.createURL(path),
    openAuthSession: (url, redirectUri) => WebBrowser.openAuthSessionAsync(url, redirectUri),
  });
}

export function SupabaseAuthProvider(props: {
  readonly url: string;
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  const supabase = useMemo(
    () =>
      createSupabaseAuthClient(props.url, props.publishableKey, {
        storage: secureStoreAuthStorage,
        crypto: ExpoCrypto,
      }),
    [props.publishableKey, props.url],
  );
  const reader = useMemo(() => createSessionReader(supabase.auth), [supabase]);
  const [state, setState] = useState<AuthSessionState>();

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- AppState listener that runs Supabase token auto-refresh only while the app is active
  useEffect(() => {
    void supabase.auth.startAutoRefresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void supabase.auth.startAutoRefresh();
        return;
      }
      void supabase.auth.stopAutoRefresh();
    });
    return () => {
      subscription.remove();
      void supabase.auth.stopAutoRefresh();
    };
  }, [supabase]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- subscribes to Supabase auth state changes for the session this provider exposes
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, next) =>
      reader.receive(event, next, setState),
    );
    void reader.restore(setState);
    return () => {
      reader.reset();
      data.subscription.unsubscribe();
    };
  }, [supabase, reader]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- retries an unconfirmed launch session read when connectivity or app foreground returns
  useEffect(() => {
    if (state?.authConfirmed !== false) return;
    const networkSubscription = Network.addNetworkStateListener((state) => {
      if (state.isConnected === true) void reader.restore(setState);
    });
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void reader.restore(setState);
    });
    return () => {
      networkSubscription.remove();
      appStateSubscription.remove();
    };
  }, [state?.authConfirmed, reader]);

  const value = useMemo(
    () => ({
      supabase,
      getToken: reader.getToken,
      refreshToken: reader.refreshToken,
      recheck: () => reader.restore(setState),
      isLoaded: state !== undefined,
      session: state?.session ?? null,
      authConfirmed: state?.authConfirmed ?? false,
    }),
    [reader, state, supabase],
  );
  return <AuthContext.Provider value={value}>{props.children}</AuthContext.Provider>;
}

export function useAuth(options?: { readonly treatPendingAsSignedOut?: boolean }) {
  const auth = useContext(AuthContext);
  const treatPendingAsSignedOut = options?.treatPendingAsSignedOut ?? false;
  const userId = auth.session?.user.id ?? null;
  return {
    getToken: auth.getToken,
    refreshToken: auth.refreshToken,
    recheck: auth.recheck,
    session: auth.session,
    isLoaded: treatPendingAsSignedOut || auth.isLoaded,
    isSignedIn: auth.isLoaded ? userId !== null : treatPendingAsSignedOut ? false : undefined,
    userId: auth.isLoaded ? userId : null,
    authConfirmed: auth.authConfirmed,
  };
}

export function useSupabaseAuthClient(): SupabaseClient | null {
  return useContext(AuthContext).supabase;
}
