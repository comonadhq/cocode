import { GoTrueClient, type Session } from "@supabase/supabase-js";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AuthProvider } from "../../auth/AuthProvider";
import { render, type Screen } from "../../../test/render";
import { DeviceAuthSurface } from "./DeviceAuthSurface";

const RELAY_ORIGIN = "https://relay-device.test";
let clientSeq = 0;

const signedInSession: Session = {
  access_token: "access",
  refresh_token: "refresh",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "user",
    email: "user@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

function setup({
  isSignedIn = true,
  relayResponse = () => Response.json({}, { status: 200 }),
}: {
  readonly isSignedIn?: boolean;
  readonly relayResponse?: () => Response;
} = {}) {
  const stack = new DisposableStack();
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", `https://supabase-device-${++clientSeq}.test`);
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", RELAY_ORIGIN);
  stack.defer(() => void vi.unstubAllEnvs());

  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((cb) => ({
      data: { subscription: { id: "sub", callback: cb, unsubscribe: () => {} } },
    })),
  );
  stack.use(
    vi
      .spyOn(GoTrueClient.prototype, "getSession")
      .mockResolvedValue(
        isSignedIn
          ? { data: { session: signedInSession }, error: null }
          : { data: { session: null }, error: null },
      ),
  );

  const realFetch = globalThis.fetch;
  let decisionCalls = 0;
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.href,
      );
      if (url.origin !== RELAY_ORIGIN) return realFetch(input, init);
      decisionCalls += 1;
      return relayResponse();
    }),
  );

  return {
    get decisionCalls() {
      return decisionCalls;
    },
    ui: (
      <AuthProvider>
        <DeviceAuthSurface />
      </AuthProvider>
    ),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

async function enterCode(screen: Screen) {
  await userEvent.fill(screen.getByRole("textbox"), "ABCD-EFGH");
}

it("replaces the form with the done card after Approve", async () => {
  using fixture = setup();
  await using screen = await render(fixture.ui);
  await enterCode(screen);

  await userEvent.click(screen.getByRole("button", { name: "Approve" }));

  await expect.element(screen.getByRole("heading", { name: "Terminal approved" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Terminal approved" }).all()).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Approve" }).all()).toHaveLength(0);
});

it("shows the denied card after Deny, and Use another code returns to the form", async () => {
  using fixture = setup();
  await using screen = await render(fixture.ui);
  await enterCode(screen);

  await userEvent.click(screen.getByRole("button", { name: "Deny" }));

  await expect.element(screen.getByRole("heading", { name: "Request denied" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Deny" }).all()).toHaveLength(0);

  await userEvent.click(screen.getByRole("button", { name: "Use another code" }));

  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Request denied" }).all()).toHaveLength(0);
});

it("returns to the idle form with no reason when the code is edited after a rejection", async () => {
  using fixture = setup({
    relayResponse: () => Response.json({ error: "invalid_grant" }, { status: 400 }),
  });
  await using screen = await render(fixture.ui);
  await enterCode(screen);
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  await expect.element(screen.getByRole("alert")).toBeVisible();

  await userEvent.fill(screen.getByRole("textbox"), "WXYZ-1234");

  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
});

it("offers Sign in when the relay ends the session", async () => {
  using fixture = setup({
    relayResponse: () => Response.json({}, { status: 401 }),
  });
  await using screen = await render(fixture.ui);
  await enterCode(screen);
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));

  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  await expect.element(page.getByRole("dialog")).toBeVisible();
});

it("asks a signed-out user to sign in, and Approve opens sign-in with no error", async () => {
  using fixture = setup({ isSignedIn: false });
  await using screen = await render(fixture.ui);
  await enterCode(screen);
  await expect.element(screen.getByText("Sign in to approve this terminal.")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Approve" }));

  await expect.element(page.getByRole("dialog")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  expect(screen.getByRole("alert").all()).toHaveLength(0);
  expect(fixture.decisionCalls).toBe(0);
});
