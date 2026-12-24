import type { Session } from "@supabase/supabase-js";
import { createElement, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { AuthProvider, useAuth } from "./AuthProvider";

const SUPABASE_ORIGIN = "https://supabase.test";
const STORAGE_KEY = "sb-supabase-auth-token";

function stubCloudEnv(): Disposable {
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", SUPABASE_ORIGIN);
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", "");
  return { [Symbol.dispose]: () => void vi.unstubAllEnvs() };
}

const storedSession: Session = {
  access_token: "access-owner",
  refresh_token: "refresh-owner",
  expires_in: 3600,
  expires_at: 4_102_444_800,
  token_type: "bearer",
  user: {
    id: "owner",
    email: "owner@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

function visit(path: string): Disposable {
  const previous = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", path);
  return {
    [Symbol.dispose]: () => window.history.replaceState(window.history.state, "", previous),
  };
}

function storeAuth(entries: Readonly<Record<string, unknown>>): Disposable {
  for (const [suffix, value] of Object.entries(entries)) {
    window.localStorage.setItem(`${STORAGE_KEY}${suffix}`, JSON.stringify(value));
  }
  return {
    [Symbol.dispose]: () => {
      for (const suffix of ["", "-code-verifier", "-user"]) {
        window.localStorage.removeItem(`${STORAGE_KEY}${suffix}`);
      }
    },
  };
}

function stubSupabaseFetch() {
  const passthrough = globalThis.fetch;
  const requests: string[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== SUPABASE_ORIGIN) return passthrough(input, init);
    requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    return Response.json(
      {
        code: 400,
        error_code: "flow_state_not_found",
        msg: "invalid flow state, no valid flow state found",
      },
      { status: 400 },
    );
  });
  return { requests, [Symbol.dispose]: () => spy.mockRestore() };
}

function SignedInEmail() {
  const { isLoaded, session } = useAuth();
  return createElement("p", null, isLoaded ? (session?.user.email ?? "Signed out") : null);
}

describe("Google sign-in with the real Supabase client", () => {
  it("keeps the session and sends no token request when /device?code= meets a stale PKCE verifier", async () => {
    using _env = stubCloudEnv();
    using supabase = stubSupabaseFetch();
    using _auth = storeAuth({ "": storedSession, "-code-verifier": "stale-verifier" });
    using _page = visit("/device?code=ABCD-EFGH");
    const props: ComponentProps<typeof AuthProvider> = { children: createElement(SignedInEmail) };
    await using screen = await render(createElement(AuthProvider, props));

    const authLine = screen.getByText(/^(owner@example\.com|Signed out)$/);
    await expect.element(authLine).toBeVisible();
    expect({
      shown: authLine.element().textContent,
      tokenRequests: supabase.requests.filter((request) => request.includes("/auth/v1/token")),
    }).toEqual({ shown: "owner@example.com", tokenRequests: [] });
  });
});
