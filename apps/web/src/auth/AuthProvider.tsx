import {
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { desktopAuthRedirect } from "@cocode/shared/auth";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { SignInScreen, type SignInScreenProps } from "./SignInScreen";
import { requiresSignInGate } from "./signInGate";
import { normalizeSignInCode, signInResendRemainingMs } from "./signInForm";
import { Dialog, DialogPopup } from "../components/ui/dialog";

export interface AuthSessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

export interface AuthState {
  readonly getToken: (options?: unknown) => Promise<string | null>;
  readonly getSession: () => Promise<AuthSessionTokens | null>;
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly authConfirmed: boolean;
  readonly userId: string | null;
  readonly email: string | null;
  readonly signOut: (options?: Parameters<SupabaseClient["auth"]["signOut"]>[0]) => Promise<void>;
}

const signedOut: AuthState = {
  getToken: async () => null,
  getSession: async () => null,
  isLoaded: true,
  isSignedIn: false,
  authConfirmed: true,
  userId: null,
  email: null,
  signOut: async () => {},
};

const AuthContext = createContext<AuthState>(signedOut);
const GateClientContext = createContext<SupabaseClient | null>(null);
const supabaseClients = new Map<string, SupabaseClient>();

function supabaseClient(url: string, publishableKey: string): SupabaseClient {
  const id = `${url}\0${publishableKey}`;
  const existing = supabaseClients.get(id);
  if (existing) return existing;
  // createClient starts a refresh timer, and the React Compiler forbids useMemo.
  const client = createClient(url, publishableKey, {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: !isDesktopShell(),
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

function authRedirectTo(): string {
  if (typeof window === "undefined") return "";
  if (window.location.protocol.startsWith("cocode")) {
    return desktopAuthRedirect(window.location.protocol);
  }
  return window.location.origin;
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

function useSignInForm(client: SupabaseClient) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- A timer ticks the resend countdown while the code is pending.
  useEffect(() => {
    if (sentAt === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [sentAt]);

  const sendEmail = async () => {
    setPending(true);
    setError(null);
    const result = await client.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: authRedirectTo(), shouldCreateUser: false },
    });
    setPending(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    const sentNow = Date.now();
    setSent(true);
    setSentAt(sentNow);
    setNow(sentNow);
  };

  const verify = async () => {
    setPending(true);
    setError(null);
    const result = await client.auth.verifyOtp({
      email: email.trim(),
      token: code,
      type: "email",
    });
    setPending(false);
    if (result.error) setError(result.error.message);
  };

  const resendSeconds =
    sentAt === null ? 0 : Math.ceil(signInResendRemainingMs(sentAt, now) / 1000);

  return {
    email,
    code,
    sent,
    error,
    pending,
    resendSeconds,
    onEmailChange: setEmail,
    onCodeChange: (value: string) => setCode(normalizeSignInCode(value)),
    onSubmit: () => void (sent ? verify() : sendEmail()),
    onResend: () => {
      if (resendSeconds > 0) return;
      void sendEmail();
    },
  };
}

function SignInDialog({
  client,
  open,
  onOpenChange,
}: {
  readonly client: SupabaseClient;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <SignInForm client={client} variant="card" />
      </DialogPopup>
    </Dialog>
  );
}

function SignInForm({
  client,
  variant,
}: {
  readonly client: SupabaseClient;
  readonly variant: NonNullable<SignInScreenProps["variant"]>;
}) {
  const form = useSignInForm(client);
  return <SignInScreen variant={variant} {...form} />;
}

/**
 * Wraps the app on hosted origins: renders nothing until the session is known,
 * then only the sign-in form until signed in. Fails closed without sign-in config.
 * Mount it inside the account-lifecycle providers so they see sign-out.
 */
export function HostedSignInGate({ children }: { readonly children: ReactNode }) {
  const auth = useContext(AuthContext);
  const client = useContext(GateClientContext);
  if (
    typeof window === "undefined" ||
    !requiresSignInGate(window.location.hostname, isDesktopShell())
  ) {
    return children;
  }
  if (!client || !auth.isLoaded) return null;
  if (!auth.isSignedIn) return <SignInForm client={client} variant="page" />;
  return children;
}

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const config = resolveCloudPublicConfig();
  const client =
    config.supabaseUrl && config.supabasePublishableKey
      ? supabaseClient(config.supabaseUrl, config.supabasePublishableKey)
      : null;
  const [session, setSession] = useState<Session | null>(null);
  const [loaded, setLoaded] = useState(client === null);
  const [authConfirmed, setAuthConfirmed] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Registers the module-level sign-in opener while the provider is mounted.
  useEffect(() => {
    openSignInDialog = () => setSignInOpen(true);
    return () => {
      openSignInDialog = () => {};
    };
  }, []);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Subscribes to Supabase auth state for the provider's lifetime.
  useEffect(() => {
    if (!client) return;
    let active = true;
    let settledByAuthEvent = false;
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (next !== null || event !== "INITIAL_SESSION") {
        settledByAuthEvent = true;
        setAuthConfirmed(true);
      }
      setSession(next);
      setLoaded(true);
    });
    void client.auth.getSession().then(
      ({ data: result, error }) => {
        if (!active || settledByAuthEvent) return;
        setSession(result.session);
        setAuthConfirmed(!isAuthRetryableFetchError(error));
        setLoaded(true);
      },
      () => {
        if (!active || settledByAuthEvent) return;
        setAuthConfirmed(false);
        setLoaded(true);
      },
    );
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Retries an unconfirmed launch session read when connectivity or window focus returns.
  useEffect(() => {
    if (!client || !loaded || session !== null || authConfirmed) return;
    let active = true;
    const retry = () => {
      void client.auth.getSession().then(
        ({ data: result, error }) => {
          if (!active) return;
          setSession(result.session);
          if (result.session !== null || !isAuthRetryableFetchError(error)) {
            setAuthConfirmed(true);
          }
        },
        () => undefined,
      );
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") retry();
    };
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [authConfirmed, client, loaded, session]);

  const accessToken = session?.access_token ?? null;
  const [seenAccessToken, setSeenAccessToken] = useState(accessToken);
  if (accessToken !== seenAccessToken) {
    setSeenAccessToken(accessToken);
    if (accessToken !== null) setSignInOpen(false);
  }

  // Desktop update checks download from the signed-in-only release feed.
  // Supabase refreshes the session before expiry, which re-runs this.
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Pushes the access token to the desktop update feed in the main process.
  useEffect(() => {
    if (!loaded) return;
    void window.desktopBridge?.setUpdateFeedToken?.(accessToken).catch(() => {});
  }, [accessToken, loaded]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Listens for desktop auth callbacks from the main process while mounted.
  useEffect(() => {
    const subscribe = (
      window.desktopBridge as
        | { onAuthCallback?: (listener: (url: string) => void) => () => void }
        | undefined
    )?.onAuthCallback;
    if (!client || !subscribe) return;
    return subscribe((url) => {
      const code = new URL(url).searchParams.get("code");
      if (code) void client.auth.exchangeCodeForSession(code);
    });
  }, [client]);

  const value: AuthState = client
    ? {
        getToken: async () => (await client.auth.getSession()).data.session?.access_token ?? null,
        getSession: async () => tokensFromSession((await client.auth.getSession()).data.session),
        isLoaded: loaded,
        isSignedIn: session !== null,
        authConfirmed,
        userId: session?.user.id ?? null,
        email: session?.user.email ?? null,
        signOut: async (options) => {
          await client.auth.signOut(options);
        },
      }
    : signedOut;

  return (
    <AuthContext value={value}>
      <GateClientContext value={client}>{children}</GateClientContext>
      {client ? (
        <SignInDialog client={client} open={signInOpen} onOpenChange={setSignInOpen} />
      ) : null}
    </AuthContext>
  );
}
