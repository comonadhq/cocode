import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { desktopAuthRedirect } from "@t3tools/shared/auth";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { resolveCloudPublicConfig } from "../cloud/publicConfig";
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
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresIn: session.expires_in ?? 3600,
  };
}

export function useAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }): AuthState {
  return useContext(AuthContext);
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
    onOpenChange(false);
  };

  const signInWithGitHub = async () => {
    setPending(true);
    setError(null);
    const redirectTo = authRedirectTo();
    const desktop = isDesktopShell();
    const result = await client.auth.signInWithOAuth({
      provider: "github",
      options: { redirectTo, skipBrowserRedirect: desktop },
    });
    setPending(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    if (desktop && result.data.url) {
      await window.desktopBridge?.openExternal(result.data.url);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Sign in</DialogTitle>
          <DialogDescription>Use the email on this CoCode account, or GitHub.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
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
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => void signInWithGitHub()}
          >
            GitHub
          </Button>
          <Button
            type="button"
            disabled={pending || email.length === 0}
            onClick={() => void (sent ? verify() : sendEmail())}
          >
            {sent ? "Verify" : "Email me a code"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const config = resolveCloudPublicConfig();
  const client =
    config.supabaseUrl && config.supabasePublishableKey
      ? createClient(config.supabaseUrl, config.supabasePublishableKey, {
          auth: {
            flowType: "pkce",
            detectSessionInUrl: !isDesktopShell(),
            persistSession: true,
            autoRefreshToken: true,
          },
        })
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
      {children}
      {client ? (
        <SignInDialog client={client} open={signInOpen} onOpenChange={setSignInOpen} />
      ) : null}
    </AuthContext>
  );
}
