import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../../test/render";

const state = vi.hoisted(() => ({
  submitDeviceDecision: vi.fn(),
  requestSignInDialog: vi.fn(),
  isSignedIn: true,
}));

vi.mock(import("../../auth/AuthProvider"), () => ({
  requestSignInDialog: state.requestSignInDialog,
  useAuth: () => ({
    getToken: async () => "access",
    getSession: async () =>
      state.isSignedIn ? { accessToken: "access", refreshToken: "refresh", expiresIn: 3600 } : null,
    isLoaded: true,
    isSignedIn: state.isSignedIn,
    authConfirmed: true,
    userId: "user",
    email: null,
    signOut: async () => {},
  }),
}));
vi.mock(import("../../cloud/connectCliAuth"), async (original) => ({
  ...(await original()),
  submitDeviceDecision: state.submitDeviceDecision,
}));

import { DeviceAuthSurface } from "./DeviceAuthSurface";

function setup({ isSignedIn = true } = {}) {
  state.submitDeviceDecision.mockReset().mockResolvedValue({ ok: true });
  state.requestSignInDialog.mockReset();
  state.isSignedIn = isSignedIn;
}

async function enterCode(screen: Screen) {
  await userEvent.fill(screen.getByRole("textbox"), "ABCD-EFGH");
}

it("replaces the form with the done card after Approve", async () => {
  setup();
  await using screen = await render(<DeviceAuthSurface />);
  await enterCode(screen);

  await userEvent.click(screen.getByRole("button", { name: "Approve" }));

  await expect.element(screen.getByRole("heading", { name: "Terminal approved" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Terminal approved" }).all()).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Approve" }).all()).toHaveLength(0);
});

it("shows the denied card after Deny, and Use another code returns to the form", async () => {
  setup();
  await using screen = await render(<DeviceAuthSurface />);
  await enterCode(screen);

  await userEvent.click(screen.getByRole("button", { name: "Deny" }));

  await expect.element(screen.getByRole("heading", { name: "Request denied" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Deny" }).all()).toHaveLength(0);

  await userEvent.click(screen.getByRole("button", { name: "Use another code" }));

  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Request denied" }).all()).toHaveLength(0);
});

it("returns to the idle form with no reason when the code is edited after a rejection", async () => {
  setup();
  state.submitDeviceDecision.mockResolvedValue({ ok: false, reason: "not_accepted" });
  await using screen = await render(<DeviceAuthSurface />);
  await enterCode(screen);
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  await expect.element(screen.getByRole("alert")).toBeVisible();

  await userEvent.fill(screen.getByRole("textbox"), "WXYZ-1234");

  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
});

it("offers Sign in when the relay ends the session", async () => {
  setup();
  state.submitDeviceDecision.mockResolvedValue({ ok: false, reason: "sign_in" });
  await using screen = await render(<DeviceAuthSurface />);
  await enterCode(screen);
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));

  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(state.requestSignInDialog).toHaveBeenCalledTimes(1);
});

it("asks a signed-out user to sign in, and Approve opens sign-in with no error", async () => {
  setup({ isSignedIn: false });
  await using screen = await render(<DeviceAuthSurface />);
  await enterCode(screen);
  await expect.element(screen.getByText("Sign in to approve this terminal.")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Approve" }));

  await vi.waitFor(() => expect(state.requestSignInDialog).toHaveBeenCalledTimes(1));
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  expect(screen.getByRole("alert").all()).toHaveLength(0);
  expect(state.submitDeviceDecision).not.toHaveBeenCalled();
});
