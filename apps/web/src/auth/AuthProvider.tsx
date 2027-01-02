import {
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import {
  completeAuthCallback,
  endSession,
  type SignOutReach,
  type SignOutResult,
} from "@cocode/client-runtime/google-sign-in";
import { desktopAuthRedirect, readAuthCallback, type AuthCallback } from "@cocode/shared/auth";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { startGoogleSignIn, type GoogleSignInStatus } from "./googleSignIn";
import {
  SignInCheckingPage,
  SignInScreen,
  SignInUnconfirmedPage,
  type SignInMethod,
} from "./SignInScreen";
import { canStartGoogleSignIn, requiresSignInGate } from "./signInGate";
import { Dialog, DialogPopup } from "../components/ui/dialog";

export interface AuthSessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

export interface AuthState {
  readonly getToken: (options?: unknown) => Promise<string | null>;
  /** Refreshes the Supabase session against the auth server so a sign-out elsewhere shows. */
  readonly refreshToken: () => Promise<string | null>;
  readonly getSession: () => Promise<AuthSessionTokens | null>;
  readonly session: Session | null;
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly authConfirmed: boolean;
  readonly userId: string | null;
  readonly signOut: (reach: SignOutReach) => Promise<SignOutResult>;
  readonly recheck: () => Promise<void>;
}

const signedOut: AuthState = {
  getToken: async () => null,
  refreshToken: async () => null,
  getSession: async () => null,
  session: null,
  isLoaded: true,
  isSignedIn: false,
  authConfirmed: true,
  userId: null,
  signOut: async () => ({ kind: "done" }),
  recheck: async () => {},
};

const AuthContext = createContext<AuthState>(signedOut);
const SignInContext = createContext<SignInMethod | null>(null);
const supabaseClients = new Map<string, SupabaseClient>();

function supabaseClient(url: string, publishableKey: string): SupabaseClient {
  const id = `${url}\0${publishableKey}`;
  const existing = supabaseClients.get(id);
  if (existing) return existing;
  // createClient starts a refresh timer, and the React Compiler forbids useMemo.
  const client = createClient(url, publishableKey, {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
    },
  });
  supabaseClients.set(id, client);
  return client;
}

let openSignInDialog = () => {};

export function requestSignInDialog(): void {
  openSignInDialog();
}

function isDesktopShell(): boolean {
  return typeof window !== "undefined" && window.desktopBridge !== undefined;
}

function tokensFromSession(session: Session | null): AuthSessionTokens | null {
  if (!session) return null;
  const expiresIn =
    typeof session.expires_at === "number"
      ? Math.max(0, session.expires_at - Math.floor(Date.now() / 1000))
      : (session.expires_in ?? 3600);
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresIn,
  };
}

export function useAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }): AuthState {
  return useContext(AuthContext);
}

function SignInDialog({
  method,
  open,
  onOpenChange,
}: {
  readonly method: SignInMethod;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <SignInScreen method={method} variant="card" />
      </DialogPopup>
    </Dialog>
  );
}

function isGatedOrigin(): boolean {
  return requiresSignInGate(window.location.hostname, isDesktopShell());
}

/**
 * Fails closed without sign-in config.
 * Mount it inside the account-lifecycle providers so they see sign-out.
 */
export function HostedSignInGate({ children }: { readonly children: ReactNode }) {
  const auth = useContext(AuthContext);
  const method = useContext(SignInContext);
  if (!method) return null;
  if (!auth.isLoaded) return <SignInCheckingPage />;
  if (auth.isSignedIn) return children;
  if (!auth.authConfirmed) return <SignInUnconfirmedPage recheck={auth.recheck} />;
  return <SignInScreen method={method} variant="page" />;
}

export function AuthProvider({
  children,
  authReturn = null,
}: {
  readonly children: ReactNode;
  readonly authReturn?: AuthCallback | null;
}) {
  const config = resolveCloudPublicConfig();
  const client =
    config.supabaseUrl && config.supabasePublishableKey
      ? supabaseClient(config.supabaseUrl, config.supabasePublishableKey)
      : null;
  const [session, setSession] = useState<Session | null>(null);
  const [loaded, setLoaded] = useState(client === null);
  const [authConfirmed, setAuthConfirmed] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [signInStatus, setSignInStatus] = useState<GoogleSignInStatus>(
    authReturn !== null && client !== null ? { kind: "completing" } : { kind: "idle" },
  );

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Registers the module-level sign-in opener while the provider is mounted.
  useEffect(() => {
    openSignInDialog = () => setSignInOpen(true);
    return () => {
      openSignInDialog = () => {};
    };
  }, []);

  const authEventCount = useRef(0);

  const readSession = (from: SupabaseClient): Promise<void> => {
    const countBefore = authEventCount.current;
    return from.auth
      .getSession()
      .then(
        ({ data, error }) => ({
          stored: data.session,
          confirmed: !isAuthRetryableFetchError(error),
        }),
        () => ({ stored: null, confirmed: false }),
      )
      .then(({ stored, confirmed }) => {
        if (authEventCount.current !== countBefore) return;
        if (confirmed) {
          setSession(stored);
          setAuthConfirmed(true);
        }
        setLoaded(true);
      });
  };
  const onSessionRead = useEffectEvent(readSession);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Subscribes to Supabase auth state for the provider's lifetime.
  useEffect(() => {
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (event === "INITIAL_SESSION" && next === null) return;
      authEventCount.current += 1;
      setSession(next);
      setAuthConfirmed(true);
      setLoaded(true);
    });
    void onSessionRead(client);
    return () => {
      authEventCount.current += 1;
      data.subscription.unsubscribe();
    };
  }, [client]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Retries an unconfirmed launch session read when connectivity or window focus returns.
  useEffect(() => {
    if (!client || !loaded || session !== null || authConfirmed) return;
    const retry = () => void onSessionRead(client);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") retry();
    };
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [authConfirmed, client, loaded, session]);

  const accessToken = session?.access_token ?? null;
  const [seenAccessToken, setSeenAccessToken] = useState(accessToken);
  if (accessToken !== seenAccessToken) {
    setSeenAccessToken(accessToken);
    if (accessToken !== null) {
      setSignInOpen(false);
      setSignInStatus({ kind: "idle" });
    }
  }

  // Desktop update checks download from the signed-in-only release feed.
  // Supabase refreshes the session before expiry, which re-runs this.
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Pushes the access token to the desktop update feed in the main process.
  useEffect(() => {
    if (!loaded) return;
    void window.desktopBridge?.setUpdateFeedToken?.(accessToken).catch(() => {});
  }, [accessToken, loaded]);

  const isWaitingForBrowser = useEffectEvent(() => signInStatus.kind === "waiting-for-browser");

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Settles each return from Google while mounted: the web auth return, desktop auth callbacks, and a Back that restores this page from the back/forward cache.
  useEffect(() => {
    if (!client) return;
    let active = true;
    const complete = (callback: AuthCallback) =>
      void completeAuthCallback(client, callback).then((next) => {
        if (active) setSignInStatus(next);
      });
    if (authReturn !== null) complete(authReturn);
    const unsubscribe = window.desktopBridge?.onAuthCallback?.((url) => {
      if (!isWaitingForBrowser()) return;
      const callback = readAuthCallback(url, desktopAuthRedirect(window.location.protocol));
      if (callback === null) return;
      setSignInStatus({ kind: "completing" });
      complete(callback);
    });
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setSignInStatus((status) => (status.kind === "redirecting" ? { kind: "idle" } : status));
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [authReturn, client]);

  const value: AuthState = client
    ? {
        getToken: async () => (await client.auth.getSession()).data.session?.access_token ?? null,
        refreshToken: async () => {
          try {
            const { data, error } = await client.auth.refreshSession();
            if (error) return null;
            return data.session?.access_token ?? null;
          } catch {
            return null;
          }
        },
        getSession: async () => tokensFromSession((await client.auth.getSession()).data.session),
        session,
        isLoaded: loaded,
        isSignedIn: session !== null,
        authConfirmed,
        userId: session?.user.id ?? null,
        signOut: (reach) => endSession(client, reach),
        recheck: () => readSession(client),
      }
    : signedOut;

  const signInMethod: SignInMethod | null =
    client === null
      ? null
      : canStartGoogleSignIn(window.location.hostname, isDesktopShell())
        ? {
            kind: "google",
            status: signInStatus,
            onContinue: () => {
              setSignInStatus({ kind: "redirecting" });
              void startGoogleSignIn(client).then(setSignInStatus);
            },
          }
        : { kind: "elsewhere" };

  const onSignInOpenChange = (open: boolean) => {
    setSignInOpen(open);
    if (open || signInStatus.kind === "completing" || signInStatus.kind === "waiting-for-browser") {
      return;
    }
    setSignInStatus({ kind: "idle" });
  };

  return (
    <AuthContext value={value}>
      <SignInContext value={signInMethod}>{children}</SignInContext>
      {signInMethod ? (
        <SignInDialog
          method={signInMethod}
          open={signInOpen || (signInStatus.kind === "failed" && !isGatedOrigin())}
          onOpenChange={onSignInOpenChange}
        />
      ) : null}
    </AuthContext>
  );
}
