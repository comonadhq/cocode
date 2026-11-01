import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;

interface FakeSupabaseAuth {
  storedSession: Session | null;
  listener: AuthListener | null;
}

const fakeAuth = vi.hoisted((): FakeSupabaseAuth => ({
  storedSession: null,
  listener: null,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: fakeAuth.storedSession }, error: null }),
      signInWithOtp: async () => ({ data: { user: null, session: null }, error: null }),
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

import { AuthProvider, requestSignInDialog, useAuth } from "./AuthProvider";

function setup(storedSession: Session | null) {
  fakeAuth.storedSession = storedSession;
  fakeAuth.listener = null;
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

  it("reopens on an empty email step after a close on the code step", async () => {
    setup(null);
    await using _screen = await render(
      <AuthProvider>
        <SignedInEmail />
      </AuthProvider>,
    );
    await act(() => requestSignInDialog());
    await userEvent.type(
      signInDialog().getByRole("textbox", { name: "Email" }),
      "reopen@example.com{Enter}",
    );
    await expect.element(signInDialog().getByRole("textbox", { name: "Code" })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(signInDialog()).not.toBeInTheDocument();

    await act(() => requestSignInDialog());
    await expect.element(signInDialog().getByRole("textbox", { name: "Email" })).toHaveValue("");
  });
});
