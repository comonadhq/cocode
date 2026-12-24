import type { SignOutResult } from "@cocode/client-runtime/google-sign-in";
import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import {
  AuthRetryableFetchError,
  GoTrueAdminApi,
  GoTrueClient,
  type AuthChangeEvent,
  type AuthError,
  type Session,
  type SignInWithOAuthCredentials,
} from "@supabase/supabase-js";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../test/render";
import "~/index.css";
import { MainRoot } from "../AppRoot";
import BrowserManagedAuthShell from "../components/clerk/BrowserManagedAuthShell";
import { CoCodeConnectSidebarSignIn } from "../components/clerk/CoCodeConnectSidebarSignIn";
import ElectronManagedAuthShell from "../components/clerk/ElectronManagedAuthShell";
import { LabsSettingsPanel } from "../components/settings/LabsSettingsPanel";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { SidebarProvider } from "../components/ui/sidebar";
import { ManagedRelayAuthProvider } from "../cloud/managedAuth";
import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../lib/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { AuthProvider, HostedSignInGate, requestSignInDialog, useAuth } from "./AuthProvider";

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;
type SessionResult = {
  readonly data: { readonly session: Session | null };
  readonly error: AuthError | null;
};

let clientSeq = 0;

function setup(storedSession: Session | null, sessionError: AuthError | null = null) {
  let currentSession = storedSession;
  let currentError = sessionError;
  let getSessionOverride: (() => Promise<SessionResult>) | null = null;
  let listener: AuthListener | null = null;
  let relayEnvironmentRemovals = 0;
  let relayEnvironmentsRemovable = true;
  const removalRegistries: Array<unknown> = [];

  const stack = new DisposableStack();
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", `https://supabase-auth-${++clientSeq}.test`);
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", "");
  stack.defer(() => void vi.unstubAllEnvs());

  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "getSession").mockImplementation(
      () =>
        (getSessionOverride
          ? getSessionOverride()
          : Promise.resolve({
              data: { session: currentSession },
              error: currentError,
            })) as ReturnType<GoTrueClient["getSession"]>,
    ),
  );
  stack.use(
    vi
      .spyOn(GoTrueClient.prototype, "signInWithOAuth")
      .mockImplementation(async (credentials: SignInWithOAuthCredentials) => ({
        data: { provider: credentials.provider, url: "https://supabase.test/authorize" },
        error: null,
      })),
  );
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((cb) => {
      listener = cb;
      return {
        data: {
          subscription: {
            id: "test-sub",
            callback: cb,
            unsubscribe: () => {},
          },
        },
      };
    }),
  );
  stack.use(
    vi.spyOn(environmentCatalog.removeRelayEnvironments, "run").mockImplementation((registry) =>
      Effect.sync(() => {
        if (!relayEnvironmentsRemovable) throw new Error("Persistence removal failed.");
        relayEnvironmentRemovals += 1;
        removalRegistries.push(registry);
      }),
    ),
  );
  stack.use(vi.spyOn(runtime, "runPromiseExit").mockResolvedValue(Exit.void as never));

  return {
    set storedSession(value: Session | null) {
      currentSession = value;
    },
    set sessionError(value: AuthError | null) {
      currentError = value;
    },
    set getSessionOverride(value: (() => Promise<SessionResult>) | null) {
      getSessionOverride = value;
    },
    set relayEnvironmentsRemovable(value: boolean) {
      relayEnvironmentsRemovable = value;
    },
    get relayEnvironmentRemovals() {
      return relayEnvironmentRemovals;
    },
    get removalRegistries() {
      return removalRegistries;
    },
    async emitAuthChange(event: AuthChangeEvent, session: Session | null) {
      if (listener === null) throw new Error("AuthProvider did not subscribe to auth changes");
      const active = listener;
      await act(() => active(event, session));
    },
    [Symbol.dispose]: () => stack.dispose(),
  };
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

function SignedInEmail() {
  const { session } = useAuth();
  return <p>{session?.user.email ?? "Signed out"}</p>;
}

function LoadedEmail() {
  return useAuth().isLoaded ? <SignedInEmail /> : <p>Reading the session</p>;
}

function AccountControls() {
  const { recheck, signOut } = useAuth();
  const [outcome, setOutcome] = useState("");
  const show = (result: SignOutResult) => setOutcome(JSON.stringify(result));
  return (
    <>
      <SignedInEmail />
      <button type="button" onClick={() => void signOut("this-device").then(show)}>
        Sign out
      </button>
      <button type="button" onClick={() => void signOut("other-devices").then(show)}>
        Sign out other devices
      </button>
      <button type="button" onClick={() => void recheck().then(() => setOutcome("rechecked"))}>
        Try again
      </button>
      <p role="status">{outcome}</p>
    </>
  );
}

const unreachable = () => new AuthRetryableFetchError("Failed to fetch", 0);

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
    using auth = setup(null);
    await using screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    await act(() => requestSignInDialog());
    await expect.element(signInDialog()).toBeVisible();

    await auth.emitAuthChange("SIGNED_IN", sessionFor("other-tab@example.com"));
    await expect.element(screen.getByText("other-tab@example.com")).toBeVisible();
    await expect.element(signInDialog()).not.toBeInTheDocument();

    await auth.emitAuthChange("SIGNED_OUT", null);
    await expect.element(screen.getByText("Signed out")).toBeVisible();
    await expect.element(signInDialog()).not.toBeInTheDocument();
  });

  it("stays open over an existing session until a new session arrives", async () => {
    using auth = setup(sessionFor("current@example.com"));
    await using screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    await expect.element(screen.getByText("current@example.com")).toBeVisible();

    await act(() => requestSignInDialog());
    await expect.element(signInDialog()).toBeVisible();

    await auth.emitAuthChange("SIGNED_IN", sessionFor("fresh@example.com"));
    await expect.element(signInDialog()).not.toBeInTheDocument();
  });

  it("holds the Google button while it opens Google and re-enables it when Back restores the page", async () => {
    using _auth = setup(null);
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

    await act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeEnabled();
  });

  it("shows a refused Google account with an enabled retry, and clears it after a close", async () => {
    using _auth = setup(null);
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
    using _auth = setup(null);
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

describe("AuthProvider session", () => {
  it.each([
    { stored: null, shown: "Signed out" },
    { stored: sessionFor("stored@example.com"), shown: "stored@example.com" },
  ])("loads only when the stored session is read, then shows $shown", async ({ stored, shown }) => {
    using auth = setup(null);
    const read = Promise.withResolvers<SessionResult>();
    auth.getSessionOverride = () => read.promise;
    await using screen = await render(
      <AuthProvider>
        <LoadedEmail />
      </AuthProvider>,
    );

    await auth.emitAuthChange("INITIAL_SESSION", null);
    await expect.element(screen.getByText("Reading the session")).toBeVisible();

    await act(() => read.resolve({ data: { session: stored }, error: null }));
    await expect.element(screen.getByText(shown)).toBeVisible();
  });

  it("gives the desktop update feed only a known token, and clears it on sign-out", async () => {
    using auth = setup(null);
    const setUpdateFeedToken = vi.fn(async (_token: string | null) => {});
    using _desktop = stubGlobal("desktopBridge", { setUpdateFeedToken });
    const read = Promise.withResolvers<SessionResult>();
    auth.getSessionOverride = () => read.promise;
    await using _screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );

    await auth.emitAuthChange("INITIAL_SESSION", null);
    await act(() =>
      read.resolve({ data: { session: sessionFor("desk@example.com") }, error: null }),
    );
    await auth.emitAuthChange("SIGNED_OUT", null);

    expect(setUpdateFeedToken.mock.calls).toEqual([["access-desk@example.com"], [null]]);
  });

  it("ends only the asked reach and returns why a sign-out failed", async () => {
    using _auth = setup(sessionFor("kept@example.com"));
    using thisDevice = vi
      .spyOn(GoTrueClient.prototype, "signOut")
      .mockResolvedValue({ error: unreachable() });
    using otherDevices = vi
      .spyOn(GoTrueAdminApi.prototype, "signOut")
      .mockResolvedValue({ data: null, error: null });
    await using screen = await render(
      <AuthProvider>
        <AccountControls />
      </AuthProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Sign out", exact: true }));
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent('{"kind":"failed","reason":"unreachable"}');
    await expect.element(screen.getByText("kept@example.com")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Sign out other devices" }));
    await expect.element(screen.getByRole("status")).toHaveTextContent('{"kind":"done"}');
    expect(thisDevice.mock.calls).toEqual([[{ scope: "local" }]]);
    expect(otherDevices.mock.calls).toEqual([["access-kept@example.com", "others"]]);
  });

  it.each([
    { place: "the settings sidebar", surface: <CoCodeConnectSidebarSignIn /> },
    {
      place: "the guest links row",
      surface: (
        <SettingsScopeProvider search={{}} onChange={() => {}}>
          <LabsSettingsPanel />
        </SettingsScopeProvider>
      ),
    },
  ])("offers sign-in in $place only after a confirmed sign-out", async ({ surface }) => {
    using auth = setup(null, unreachable());
    vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-sidebar.test");
    const read = Promise.withResolvers<SessionResult>();
    auth.getSessionOverride = () => read.promise;
    await using screen = await render(
      <AuthProvider>
        <SidebarProvider>
          <LoadedEmail />
          {surface}
        </SidebarProvider>
      </AuthProvider>,
    );
    const signIn = screen.getByRole("button", { name: /^Sign in/ });
    await expect.element(screen.getByText("Reading the session")).toBeVisible();
    await expect.element(signIn).not.toBeInTheDocument();

    await act(() => read.resolve({ data: { session: null }, error: unreachable() }));
    await expect.element(screen.getByText("Signed out")).toBeVisible();
    await expect.element(signIn).not.toBeInTheDocument();

    await auth.emitAuthChange("SIGNED_OUT", null);
    await expect.element(signIn).toBeVisible();
    await auth.emitAuthChange("SIGNED_IN", sessionFor("back@example.com"));
    await expect.element(screen.getByText("back@example.com")).toBeVisible();
    await expect.element(signIn).not.toBeInTheDocument();
  });

  it("keeps the session when a recheck cannot reach the service", async () => {
    using auth = setup(sessionFor("kept@example.com"));
    await using screen = await render(
      <AuthProvider>
        <AccountControls />
      </AuthProvider>,
    );
    const read = Promise.withResolvers<SessionResult>();
    auth.getSessionOverride = () => read.promise;

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect.element(screen.getByRole("status")).toBeEmptyDOMElement();

    await act(() => read.resolve({ data: { session: null }, error: unreachable() }));
    await expect.element(screen.getByRole("status")).toHaveTextContent("rechecked");
    await expect.element(screen.getByText("kept@example.com")).toBeVisible();
  });
});

describe("HostedSignInGate", () => {
  const unanswered = () =>
    page.getByRole("heading", { name: "CoCode cannot confirm your sign-in" });
  const signInForm = () => page.getByRole("heading", { name: "Sign in to CoCode" });
  const tryAgain = () => page.getByRole("button", { name: "Try again" });

  function renderHostedApp() {
    return render(
      <AuthProvider>
        <HostedSignInGate>
          <SignedInEmail />
        </HostedSignInGate>
      </AuthProvider>,
    );
  }

  async function clickTryAgain(auth: ReturnType<typeof setup>) {
    const read = Promise.withResolvers<SessionResult>();
    auth.getSessionOverride = () => read.promise;
    await userEvent.click(tryAgain());
    await expect.element(tryAgain()).toHaveAttribute("aria-busy", "true");
    return { answer: (result: SessionResult) => act(() => read.resolve(result)) };
  }

  it.each([
    {
      outcome: "opens the app when Try again finds the session",
      recover: async (auth: ReturnType<typeof setup>) => {
        const read = await clickTryAgain(auth);
        await read.answer({ data: { session: sessionFor("back@example.com") }, error: null });
      },
      shown: () => page.getByText("back@example.com"),
    },
    {
      outcome: "opens the app when the service answers without a click",
      recover: (auth: ReturnType<typeof setup>) =>
        auth.emitAuthChange("TOKEN_REFRESHED", sessionFor("back@example.com")),
      shown: () => page.getByText("back@example.com"),
    },
    {
      outcome: "asks for a sign-in when Try again finds no session",
      recover: async (auth: ReturnType<typeof setup>) => {
        const read = await clickTryAgain(auth);
        await read.answer({ data: { session: null }, error: null });
      },
      shown: signInForm,
    },
  ])("says that the sign-in service did not answer, then $outcome", async ({ recover, shown }) => {
    using auth = setup(null, unreachable());
    await using _screen = await renderHostedApp();
    await expect.element(unanswered()).toBeVisible();
    await expect.element(signInForm()).not.toBeInTheDocument();

    await recover(auth);

    await expect.element(shown()).toBeVisible();
    await expect.element(unanswered()).not.toBeInTheDocument();
  });

  it("says that it checks the sign-in, and offers Try again after each check that fails", async () => {
    using auth = setup(null);
    const launch = Promise.withResolvers<SessionResult>();
    auth.getSessionOverride = () => launch.promise;
    await using _screen = await renderHostedApp();
    await expect
      .element(page.getByRole("heading", { name: "Checking your sign-in" }))
      .toBeInTheDocument();
    await expect.element(signInForm()).not.toBeInTheDocument();
    await act(() => launch.resolve({ data: { session: null }, error: unreachable() }));

    const read = await clickTryAgain(auth);
    await read.answer({ data: { session: null }, error: unreachable() });
    await expect.element(tryAgain()).toHaveAttribute("aria-busy", "false");
    await expect.element(unanswered()).toBeVisible();
  });
});

describe("AuthProvider Connect environment cleanup", () => {
  function renderWithManagedRelay() {
    return render(
      <AuthProvider>
        <ManagedRelayAuthProvider>
          <AccountControls />
        </ManagedRelayAuthProvider>
      </AuthProvider>,
    );
  }

  it("keeps Connect environments when the auth service is unreachable at launch", async () => {
    using auth = setup(null, unreachable());
    await using _screen = await renderWithManagedRelay();
    await auth.emitAuthChange("INITIAL_SESSION", null);

    await auth.emitAuthChange("TOKEN_REFRESHED", sessionFor("offline@example.com"));
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("offline@example.com"),
    );
    expect(auth.relayEnvironmentRemovals).toBe(0);
  });

  it("removes Connect environments on the app registry at a launch confirmed as signed out", async () => {
    using auth = setup(null);
    await using _screen = await renderWithManagedRelay();
    await auth.emitAuthChange("INITIAL_SESSION", null);

    await vi.waitFor(() => expect(auth.relayEnvironmentRemovals).toBe(1));
    expect(auth.removalRegistries).toEqual([appAtomRegistry]);
  });

  it("keeps a session that arrives before an earlier getSession read settles", async () => {
    using auth = setup(null);
    let resolveInitialRead: ((value: SessionResult) => void) | null = null;
    auth.getSessionOverride = () =>
      new Promise((resolve) => {
        resolveInitialRead = resolve;
      });
    await using _screen = await renderWithManagedRelay();

    await auth.emitAuthChange("SIGNED_IN", sessionFor("arrived@example.com"));
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("arrived@example.com"),
    );

    await act(async () => {
      resolveInitialRead?.({ data: { session: null }, error: null });
      await Promise.resolve();
    });

    expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("arrived@example.com");
  });

  it.each([
    {
      cause: "the browser returns online",
      retry: () => act(() => void window.dispatchEvent(new Event("online"))),
    },
    {
      cause: "the person asks for it",
      retry: () => userEvent.click(page.getByRole("button", { name: "Try again" })),
    },
  ])("retries an unconfirmed session read when $cause", async ({ retry }) => {
    using auth = setup(null, unreachable());
    await using _screen = await renderWithManagedRelay();
    await auth.emitAuthChange("INITIAL_SESSION", null);
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    auth.storedSession = sessionFor("recovered@example.com");
    auth.sessionError = null;
    await retry();

    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("recovered@example.com"),
    );
    expect(auth.relayEnvironmentRemovals).toBe(0);
  });

  it("never activates the next account while the last account's Connect environments remain", async () => {
    using auth = setup(sessionFor("first@example.com"));
    using reported = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _screen = await renderWithManagedRelay();
    const activeAccount = () => appAtomRegistry.get(managedRelaySessionAtom)?.accountId ?? null;
    await vi.waitFor(() => expect(activeAccount()).toBe("first@example.com"));

    auth.relayEnvironmentsRemovable = false;
    await auth.emitAuthChange("SIGNED_IN", sessionFor("second@example.com"));
    await vi.waitFor(() =>
      expect(reported).toHaveBeenCalledWith(
        expect.stringContaining("cloud account"),
        expect.anything(),
      ),
    );
    expect(activeAccount()).toBeNull();

    auth.relayEnvironmentsRemovable = true;
    await auth.emitAuthChange("TOKEN_REFRESHED", sessionFor("second@example.com"));
    await vi.waitFor(() => expect(activeAccount()).toBe("second@example.com"));
  });
});

describe("MainRoot with cloud auth shells", () => {
  it("[control:hotfix-v0130-web-electron-root] mounts ElectronManagedAuthShell inside its own I18nProvider without throwing on GTContext", async () => {
    using _auth = setup(null);
    using _desktop = stubDesktopAuthBridge();
    await using screen = await render(
      <MainRoot ManagedAuthShell={ElectronManagedAuthShell} authReturn={null} failClosed={false}>
        <SignedInEmail />
      </MainRoot>,
      {
        // MainRoot mounts the app's own I18nProvider and renders without a test router.
        router: false,
        locale: false,
      },
    );

    await expect.element(screen.getByText("Signed out")).toBeVisible();
    await act(() => requestSignInDialog());
    await expect
      .element(signInDialog().getByRole("heading", { name: "Sign in to CoCode" }))
      .toBeVisible();
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeVisible();
  });

  it("[control:hotfix-v0130-web-browser-root] mounts BrowserManagedAuthShell inside its own I18nProvider without throwing on GTContext", async () => {
    using _auth = setup(null);
    await using screen = await render(
      <MainRoot ManagedAuthShell={BrowserManagedAuthShell} authReturn={null} failClosed={false}>
        <SignedInEmail />
      </MainRoot>,
      {
        // MainRoot mounts the app's own I18nProvider and renders without a test router.
        router: false,
        locale: false,
      },
    );

    await expect.element(screen.getByText("Signed out")).toBeVisible();
    await act(() => requestSignInDialog());
    await expect
      .element(signInDialog().getByRole("heading", { name: "Sign in to CoCode" }))
      .toBeVisible();
    await expect
      .element(signInDialog().getByRole("button", { name: "Continue with Google" }))
      .toBeVisible();
  });

  it("[control:hotfix-v0130-web-fail-closed] fails closed when ManagedAuthShell is absent on a gated origin", async () => {
    await using screen = await render(
      <MainRoot ManagedAuthShell={null} authReturn={null} failClosed={true}>
        <SignedInEmail />
      </MainRoot>,
      {
        // MainRoot mounts the app's own I18nProvider and renders without a test router.
        router: false,
        locale: false,
      },
    );

    expect(screen.container.innerHTML).toBe("");
  });
});
