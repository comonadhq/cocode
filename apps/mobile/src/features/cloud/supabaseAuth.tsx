import {
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import * as Linking from "expo-linking";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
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

const codeExchanges = new Map<string, Promise<void>>();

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

function authRedirectUri(): string {
  return Linking.createURL("auth/callback");
}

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

async function exchangeCode(client: SupabaseClient, code: string): Promise<void> {
  const existing = codeExchanges.get(code);
  if (existing) return existing;
  const exchange = client.auth.exchangeCodeForSession(code).then(({ error }) => {
    if (error) throw error;
  });
  codeExchanges.set(code, exchange);
  try {
    await exchange;
  } catch (error) {
    codeExchanges.delete(code);
    throw error;
  }
}

async function completeAuthRedirect(client: SupabaseClient, url: string): Promise<void> {
  const parsed = new URL(url);
  const authError =
    parsed.searchParams.get("error_description") ?? parsed.searchParams.get("error");
  if (authError) throw new Error(authError);
  const code = parsed.searchParams.get("code");
  if (code) {
    await exchangeCode(client, code);
    return;
  }
  const hash = new URLSearchParams(
    parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash,
  );
  const accessToken = hash.get("access_token");
  const refreshToken = hash.get("refresh_token");
  if (!accessToken || !refreshToken) return;
  const { error } = await client.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken,
  });
  if (error) throw error;
}

export async function sendEmailSignInCode(client: SupabaseClient, email: string): Promise<void> {
  const { error } = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false, emailRedirectTo: authRedirectUri() },
  });
  if (error) throw error;
}

export async function verifyEmailSignInCode(
  client: SupabaseClient,
  email: string,
  token: string,
): Promise<void> {
  const { error } = await client.auth.verifyOtp({ email, token, type: "email" });
  if (error) throw error;
}

export async function signOut(client: SupabaseClient): Promise<void> {
  const { error } = await client.auth.signOut();
  if (error) throw error;
}

function isAuthCallbackUrl(url: string): boolean {
  return url.includes("auth/callback");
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

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Linking URL listener that finishes Supabase auth redirects
  useEffect(() => {
    const handleUrl = (url: string) => {
      if (!isAuthCallbackUrl(url)) return;
      void completeAuthRedirect(supabase, url).catch(() => undefined);
    };
    const subscription = Linking.addEventListener("url", (event) => {
      handleUrl(event.url);
    });
    void Linking.getInitialURL().then((url) => {
      if (url) handleUrl(url);
    });
    return () => {
      subscription.remove();
    };
  }, [supabase]);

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
