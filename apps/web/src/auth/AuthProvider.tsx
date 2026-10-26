import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { desktopAuthRedirect } from "@cocode/shared/auth";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { requiresSignInGate } from "./signInGate";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";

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
  readonly userId: string | null;
  readonly email: string | null;
  readonly signOut: () => Promise<void>;
}

const signedOut: AuthState = {
  getToken: async () => null,
  getSession: async () => null,
  isLoaded: true,
  isSignedIn: false,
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

function useSignInForm(client: SupabaseClient, onSignedIn: () => void) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const sendEmail = async () => {
    setPending(true);
    setError(null);
    const result = await client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: authRedirectTo(), shouldCreateUser: false },
    });
    setPending(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    setSent(true);
  };

  const verify = async () => {
    setPending(true);
    setError(null);
    const result = await client.auth.verifyOtp({ email, token: code, type: "email" });
    setPending(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    onSignedIn();
  };

  const fields = (
    <>
      <Input
        type="email"
        autoComplete="email"
        placeholder="Email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      {sent ? (
        <Input
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="Code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </>
  );
  const submit = (
    <Button
      type="button"
      disabled={pending || email.length === 0}
      onClick={() => void (sent ? verify() : sendEmail())}
    >
      {sent ? "Verify" : "Email me a code"}
    </Button>
  );
  return { fields, submit };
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
  const { fields, submit } = useSignInForm(client, () => onOpenChange(false));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Sign in</DialogTitle>
          <DialogDescription>Use the email on this CoCode account.</DialogDescription>
        </DialogHeader>
        <DialogPanel>{fields}</DialogPanel>
        <DialogFooter>{submit}</DialogFooter>
      </DialogPopup>
    </Dialog>
  );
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
  if (!auth.isSignedIn) return <SignInGate client={client} />;
  return children;
}

/** The only view the hosted web app renders before sign-in: no app UI, navigation or links. */
export function SignInGate({ client }: { readonly client: SupabaseClient }) {
  const { fields, submit } = useSignInForm(client, () => {});
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <form
        className="flex w-full max-w-xs flex-col gap-3"
        onSubmit={(event) => event.preventDefault()}
        aria-label="Sign in"
      >
        <h1 className="text-base font-medium">Sign in</h1>
        {fields}
        {submit}
      </form>
    </main>
  );
}

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const config = resolveCloudPublicConfig();
  const client =
    config.supabaseUrl && config.supabasePublishableKey
      ? supabaseClient(config.supabaseUrl, config.supabasePublishableKey)
      : null;
  const [session, setSession] = useState<Session | null>(null);
  const [loaded, setLoaded] = useState(client === null);
  const [signInOpen, setSignInOpen] = useState(false);

  useEffect(() => {
    openSignInDialog = () => setSignInOpen(true);
    return () => {
      openSignInDialog = () => {};
    };
  }, []);

  useEffect(() => {
    if (!client) return;
    let active = true;
    void client.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setLoaded(true);
    });
    const { data } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setLoaded(true);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client]);

  // Desktop update checks download from the signed-in-only release feed.
  // Supabase refreshes the session before expiry, which re-runs this.
  const accessToken = session?.access_token ?? null;
  useEffect(() => {
    if (!loaded) return;
    void window.desktopBridge?.setUpdateFeedToken?.(accessToken).catch(() => {});
  }, [accessToken, loaded]);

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
        userId: session?.user.id ?? null,
        email: session?.user.email ?? null,
        signOut: async () => {
          await client.auth.signOut();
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
