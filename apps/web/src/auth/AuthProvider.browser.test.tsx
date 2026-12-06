import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import {
  AuthRetryableFetchError,
  type AuthChangeEvent,
  type AuthError,
  type Session,
  type SignInWithOAuthCredentials,
} from "@supabase/supabase-js";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../test/render";
import "~/index.css";

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;

interface FakeSupabaseAuth {
  storedSession: Session | null;
  sessionError: AuthError | null;
  getSessionOverride:
    | (() => Promise<{
        readonly data: { readonly session: Session | null };
        readonly error: AuthError | null;
      }>)
    | null;
  listener: AuthListener | null;
  oauthRequests: Array<SignInWithOAuthCredentials>;
  relayEnvironmentRemovals: number;
  removalRegistries: Array<unknown>;
}

const fakeAuth = vi.hoisted((): FakeSupabaseAuth => ({
  storedSession: null,
  sessionError: null,
  getSessionOverride: null,
  listener: null,
  oauthRequests: [],
  relayEnvironmentRemovals: 0,
  removalRegistries: [],
}));

vi.mock("@supabase/supabase-js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@supabase/supabase-js")>()),
  createClient: () => ({
    auth: {
      getSession: () =>
        fakeAuth.getSessionOverride
          ? fakeAuth.getSessionOverride()
          : Promise.resolve({
              data: { session: fakeAuth.storedSession },
              error: fakeAuth.sessionError,
            }),
      signInWithOAuth: async (credentials: SignInWithOAuthCredentials) => {
        fakeAuth.oauthRequests.push(credentials);
        return {
          data: { provider: credentials.provider, url: "https://supabase.test/authorize" },
          error: null,
        };
      },
      onAuthStateChange: (listener: AuthListener) => {
        fakeAuth.listener = listener;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  }),
}));
vi.mock(import("../cloud/publicConfig"), () => ({
  resolveCloudPublicConfig: () => ({
    supabaseUrl: "https://supabase.test",
    supabasePublishableKey: "publishable-key",
    relayUrl: null,
  }),
}));
vi.mock("../connection/catalog", async () => {
  const Effect = await import("effect/Effect");
  return {
    environmentCatalog: {
      removeRelayEnvironments: {
        label: "remove relay environments",
        run: (registry: unknown) =>
          Effect.sync(() => {
            fakeAuth.relayEnvironmentRemovals += 1;
            fakeAuth.removalRegistries.push(registry);
          }),
      },
    },
  };
});
vi.mock("../lib/runtime", async () => {
  const Exit = await import("effect/Exit");
  return { runtime: { runPromiseExit: async () => Exit.void } };
});

import { ManagedRelayAuthProvider } from "../cloud/managedAuth";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { AuthProvider, requestSignInDialog, useAuth } from "./AuthProvider";

function setup(storedSession: Session | null, sessionError: AuthError | null = null) {
  fakeAuth.storedSession = storedSession;
  fakeAuth.sessionError = sessionError;
  fakeAuth.getSessionOverride = null;
  fakeAuth.listener = null;
  fakeAuth.oauthRequests = [];
  fakeAuth.relayEnvironmentRemovals = 0;
  fakeAuth.removalRegistries = [];
}

function sessionFor(email: string): Session {
  return {
    access_token: `access-${email}`,
    refresh_token: `refresh-${email}`,
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id: email,
      email,
      aud: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-11-01T00:00:00Z",
    },
  };
}

async function emitAuthChange(event: AuthChangeEvent, session: Session | null) {
  const { listener } = fakeAuth;
  if (listener === null) throw new Error("AuthProvider did not subscribe to auth changes");
  await act(() => listener(event, session));
}

function SignedInEmail() {
  const { email } = useAuth();
  return <p>{email ?? "Signed out"}</p>;
}

const signInDialog = () => page.getByRole("dialog");

const NOT_LINKED =
  "This Google account is not linked to a CoCode account. Choose another account and try again.";

function stubDesktopAuthBridge() {
  const listeners: Array<(url: string) => void> = [];
  const bridge = stubGlobal("desktopBridge", {
    openExternal: async () => true,
    onAuthCallback: (listener: (url: string) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  });
  return {
    deliver: (url: string) => {
      for (const listener of listeners) listener(url);
    },
    [Symbol.dispose]: () => bridge[Symbol.dispose](),
  };
}

function sessionStorageScope(): Disposable {
  const before = new Set(Object.keys(window.sessionStorage));
  return {
    [Symbol.dispose]: () => {
      for (const key of Object.keys(window.sessionStorage)) {
        if (!before.has(key)) window.sessionStorage.removeItem(key);
      }
    },
  };
}

describe("AuthProvider sign-in dialog", () => {
  it("closes when a session arrives from another tab and stays closed after a later sign-out", async () => {
    setup(null);
    await using screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    await act(() => requestSignInDialog());
    await expect.element(signInDialog()).toBeVisible();

    await emitAuthChange("SIGNED_IN", sessionFor("other-tab@example.com"));
    await expect.element(screen.getByText("other-tab@example.com")).toBeVisible();
    await expect.element(signInDialog()).not.toBeInTheDocument();

    await emitAuthChange("SIGNED_OUT", null);
    await expect.element(screen.getByText("Signed out")).toBeVisible();
    await expect.element(signInDialog()).not.toBeInTheDocument();
  });

  it("stays open over an existing session until a new session arrives", async () => {
    setup(sessionFor("current@example.com"));
    await using screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    await expect.element(screen.getByText("current@example.com")).toBeVisible();

    await act(() => requestSignInDialog());
    await expect.element(signInDialog()).toBeVisible();

    await emitAuthChange("SIGNED_IN", sessionFor("fresh@example.com"));
    await expect.element(signInDialog()).not.toBeInTheDocument();
  });

  it("starts Google sign-in with the account chooser and holds the button until Back restores the page", async () => {
    setup(null);
    await using _screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    using _storage = sessionStorageScope();
    await act(() => requestSignInDialog());
    await userEvent.click(signInDialog().getByRole("button", { name: "Continue with Google" }));

    await expect
      .element(signInDialog().getByRole("button", { name: "Opening Google…" }))
      .toBeDisabled();
    expect(fakeAuth.oauthRequests).toEqual([
      {
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: { prompt: "select_account" },
        },
      },
    ]);

    await act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeEnabled();
  });

  it("shows a refused Google account with an enabled retry, and clears it after a close", async () => {
    setup(null);
    await using _screen = await render(
      <AuthProvider authReturn={{ kind: "error", message: NOT_LINKED }}>
        <SignedInEmail />
      </AuthProvider>,
    );

    await expect.element(signInDialog().getByText(NOT_LINKED)).toBeVisible();
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeEnabled();

    await userEvent.keyboard("{Escape}");
    await expect.element(signInDialog()).not.toBeInTheDocument();
    await act(() => requestSignInDialog());
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeEnabled();
    await expect.element(signInDialog().getByText(NOT_LINKED)).not.toBeInTheDocument();
  });

  it("ignores a desktop auth callback until this app opens Google, even after a close", async () => {
    setup(null);
    using desktop = stubDesktopAuthBridge();
    await using _screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    const refused = `${window.location.protocol}//auth/callback?error=access_denied&error_code=signup_disabled&error_description=Verify+at+evil.example`;

    await act(() => desktop.deliver(refused));
    await act(() => requestSignInDialog());
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeEnabled();
    await expect.element(signInDialog().getByRole("alert")).not.toBeInTheDocument();

    await userEvent.click(signInDialog().getByRole("button", { name: "Continue with Google" }));
    await expect
      .element(signInDialog().getByText(/Finish signing in in your browser/))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(signInDialog()).not.toBeInTheDocument();

    await act(() => desktop.deliver(refused));
    await expect.element(signInDialog().getByText(NOT_LINKED)).toBeVisible();
  });
});

describe("AuthProvider Connect environment cleanup", () => {
  function renderWithManagedRelay() {
    return render(
      <AuthProvider>
        <ManagedRelayAuthProvider>
          <SignedInEmail />
        </ManagedRelayAuthProvider>
      </AuthProvider>,
    );
  }

  it("keeps Connect environments when the auth service is unreachable at launch", async () => {
    setup(null, new AuthRetryableFetchError("Failed to fetch", 0));
    await using _screen = await renderWithManagedRelay();
    await emitAuthChange("INITIAL_SESSION", null);

    await emitAuthChange("TOKEN_REFRESHED", sessionFor("offline@example.com"));
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("offline@example.com"),
    );
    expect(fakeAuth.relayEnvironmentRemovals).toBe(0);
  });

  it("removes Connect environments on the app registry at a launch confirmed as signed out", async () => {
    setup(null);
    await using _screen = await renderWithManagedRelay();
    await emitAuthChange("INITIAL_SESSION", null);

    await vi.waitFor(() => expect(fakeAuth.relayEnvironmentRemovals).toBe(1));
    expect(fakeAuth.removalRegistries).toEqual([appAtomRegistry]);
  });

  it("keeps a session that arrives before an earlier getSession read settles", async () => {
    setup(null);
    let resolveInitialRead:
      | ((value: {
          readonly data: { readonly session: Session | null };
          readonly error: AuthError | null;
        }) => void)
      | null = null;
    fakeAuth.getSessionOverride = () =>
      new Promise((resolve) => {
        resolveInitialRead = resolve;
      });
    await using _screen = await renderWithManagedRelay();

    await emitAuthChange("SIGNED_IN", sessionFor("arrived@example.com"));
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("arrived@example.com"),
    );

    await act(async () => {
      resolveInitialRead?.({
        data: { session: null },
        error: new AuthRetryableFetchError("Failed to fetch", 0),
      });
      await Promise.resolve();
    });

    expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("arrived@example.com");
  });

  it("retries an unconfirmed session read when the browser returns online", async () => {
    setup(null, new AuthRetryableFetchError("Failed to fetch", 0));
    await using _screen = await renderWithManagedRelay();
    await emitAuthChange("INITIAL_SESSION", null);
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    fakeAuth.storedSession = sessionFor("recovered@example.com");
    fakeAuth.sessionError = null;
    await act(() => {
      window.dispatchEvent(new Event("online"));
    });

    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("recovered@example.com"),
    );
    expect(fakeAuth.relayEnvironmentRemovals).toBe(0);
  });
});
