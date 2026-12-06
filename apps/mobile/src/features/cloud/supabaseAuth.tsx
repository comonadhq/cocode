import {
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { GOOGLE_SIGN_IN_DID_NOT_FINISH, readAuthCallback } from "@cocode/shared/auth";
import * as Linking from "expo-linking";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AppState } from "react-native";

const secureStoreAuthStorage = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

interface AuthSnapshot {
  readonly supabase: SupabaseClient | null;
  readonly isLoaded: boolean;
  readonly session: Session | null;
  readonly authConfirmed: boolean;
}

const SIGNED_OUT_AUTH: AuthSnapshot = {
  supabase: null,
  isLoaded: true,
  session: null,
  authConfirmed: true,
};

const AuthContext = createContext<AuthSnapshot>(SIGNED_OUT_AUTH);

function createSupabaseAuthClient(url: string, publishableKey: string) {
  return createClient(url, publishableKey, {
    auth: {
      flowType: "pkce",
      storage: secureStoreAuthStorage,
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
    },
  });
}

interface GoogleSignInClient {
  readonly auth: Pick<SupabaseClient["auth"], "signInWithOAuth" | "exchangeCodeForSession">;
}

export async function signInWithGoogle(client: GoogleSignInClient): Promise<void> {
  const failure = await googleSignInFailure(client).catch(() => GOOGLE_SIGN_IN_DID_NOT_FINISH);
  if (failure !== undefined) throw new Error(failure);
}

async function googleSignInFailure(client: GoogleSignInClient): Promise<string | undefined> {
  const redirectUri = Linking.createURL("auth/callback");
  const authorize = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: redirectUri,
      skipBrowserRedirect: true,
      queryParams: { prompt: "select_account" },
    },
  });
  if (authorize.error) return GOOGLE_SIGN_IN_DID_NOT_FINISH;
  const result = await WebBrowser.openAuthSessionAsync(authorize.data.url, redirectUri);
  if (result.type !== "success") return undefined;
  const callback = readAuthCallback(result.url, redirectUri);
  if (callback === null) return GOOGLE_SIGN_IN_DID_NOT_FINISH;
  if (callback.kind === "error") return callback.message;
  const exchange = await client.auth.exchangeCodeForSession(callback.code);
  return exchange.error ? GOOGLE_SIGN_IN_DID_NOT_FINISH : undefined;
}

export async function signOut(client: SupabaseClient): Promise<void> {
  const { error } = await client.auth.signOut();
  if (error) throw error;
}

export function SupabaseAuthProvider(props: {
  readonly url: string;
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  const supabase = useMemo(
    () => createSupabaseAuthClient(props.url, props.publishableKey),
    [props.publishableKey, props.url],
  );
  const [session, setSession] = useState<Session | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const [authConfirmed, setAuthConfirmed] = useState(false);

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
    let cancelled = false;
    let settledByAuthEvent = false;
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      if (next !== null || event !== "INITIAL_SESSION") {
        settledByAuthEvent = true;
        setAuthConfirmed(true);
      }
      setSession(next);
      setIsLoaded(true);
    });
    void supabase.auth.getSession().then(
      ({ data: result, error }) => {
        if (cancelled || settledByAuthEvent) return;
        setSession(result.session);
        setAuthConfirmed(!isAuthRetryableFetchError(error));
        setIsLoaded(true);
      },
      () => {
        if (cancelled || settledByAuthEvent) return;
        setAuthConfirmed(false);
        setIsLoaded(true);
      },
    );
    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, [supabase]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- retries an unconfirmed launch session read when connectivity or app foreground returns
  useEffect(() => {
    if (!isLoaded || session !== null || authConfirmed) return;
    let cancelled = false;
    const retry = () => {
      void supabase.auth.getSession().then(
        ({ data: result, error }) => {
          if (cancelled) return;
          setSession(result.session);
          if (result.session !== null || !isAuthRetryableFetchError(error)) {
            setAuthConfirmed(true);
          }
        },
        () => undefined,
      );
    };
    const networkSubscription = Network.addNetworkStateListener((state) => {
      if (state.isConnected === true) retry();
    });
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") retry();
    });
    return () => {
      cancelled = true;
      networkSubscription.remove();
      appStateSubscription.remove();
    };
  }, [authConfirmed, isLoaded, session, supabase]);

  const value = useMemo(
    () => ({ supabase, isLoaded, session, authConfirmed }),
    [authConfirmed, isLoaded, session, supabase],
  );
  return <AuthContext.Provider value={value}>{props.children}</AuthContext.Provider>;
}

export function useAuth(options?: { readonly treatPendingAsSignedOut?: boolean }) {
  const auth = useContext(AuthContext);
  const treatPendingAsSignedOut = options?.treatPendingAsSignedOut ?? false;
  const userId = auth.session?.user.id ?? null;
  const getToken = useCallback(
    async (_options?: { readonly template?: string }) => {
      if (!auth.supabase) return null;
      const { data } = await auth.supabase.auth.getSession();
      return data.session?.access_token ?? null;
    },
    [auth.supabase],
  );

  return {
    getToken,
    isLoaded: treatPendingAsSignedOut || auth.isLoaded,
    isSignedIn: auth.isLoaded ? userId !== null : treatPendingAsSignedOut ? false : undefined,
    userId: auth.isLoaded ? userId : null,
    authConfirmed: auth.authConfirmed,
  };
}

export function useUser() {
  const auth = useContext(AuthContext);
  const user = auth.session?.user;
  if (!user) return { user: null };
  const emailAddress = user.email ?? null;
  return {
    user: {
      id: user.id,
      primaryEmailAddress: emailAddress ? { emailAddress } : null,
    },
  };
}

export function useSupabaseAuthClient(): SupabaseClient | null {
  return useContext(AuthContext).supabase;
}
