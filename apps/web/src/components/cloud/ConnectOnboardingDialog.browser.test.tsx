import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";

type SaveOutcome = "saved" | "failed";

const state = vi.hoisted(() => ({
  signedIn: false,
  authListeners: new Set<() => void>(),
  advertisesApproval: true,
  lockedSettings: Array<string>(),
  saveOutcomes: Array<SaveOutcome>(),
  events: Array<string>(),
}));

vi.mock("../../auth/AuthProvider", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    state.authListeners.add(listener);
    return () => state.authListeners.delete(listener);
  };
  return {
    useAuth: () => {
      const signedIn = useSyncExternalStore(subscribe, () => state.signedIn);
      return { isLoaded: true, isSignedIn: signedIn, userId: signedIn ? "user-1" : null };
    },
  };
});
vi.mock("~/cloud/publicConfig", async (importOriginal) => ({
  ...(await importOriginal()),
  hasCloudPublicConfig: () => true,
}));
vi.mock("~/hostedPairing", async (importOriginal) => ({
  ...(await importOriginal()),
  isHostedStaticApp: () => false,
}));
vi.mock("~/cloud/useCloudLinkController", () => ({
  useCloudLinkController: () => ({
    linkState: {
      target: { environmentId: "primary" },
      data: {
        linked: false,
        cloudUserId: null,
        relayUrl: null,
        relayIssuer: null,
        publishAgentActivity: false,
      },
      error: null,
      isPending: false,
      refresh: () => {},
    },
    operationError: null,
    tunnelLimit: null,
    reconcileCloudState: async (desired: { managedTunnel: boolean; publish: boolean }) => {
      state.events.push(`publish tunnel=${desired.managedTunnel} activity=${desired.publish}`);
      return true;
    },
  }),
}));
vi.mock("../clerk/CoCodeConnectAccountPages", () => ({
  useCoCodeConnectAccountPage: () => ({ open: null, portals: null }),
}));
vi.mock("./CloudEnvironmentConnectList", () => ({
  CloudEnvironmentConnectRows: () => null,
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal()),
  useUpdatePrimarySettings:
    () =>
    (
      patch: { requireConnectDeviceApproval?: boolean },
      options?: { onSaved?: () => void; onFailed?: () => void },
    ) => {
      const outcome = state.saveOutcomes.shift() ?? "failed";
      state.events.push(`save approval=${patch.requireConnectDeviceApproval} ${outcome}`);
      queueMicrotask(() => (outcome === "saved" ? options?.onSaved?.() : options?.onFailed?.()));
    },
}));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironments: () => ({ environments: [], isReady: true }),
  usePrimaryEnvironmentId: () => "primary",
  usePrimaryEnvironment: () => ({
    environmentId: "primary",
    serverConfig: {
      environment: { capabilities: { connectDeviceApproval: state.advertisesApproval } },
      settings: { requireConnectDeviceApproval: false },
    },
  }),
}));
vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: () =>
    new Map([
      [
        "primary",
        { managedPolicy: { organization: "Example Corp", lockedSettings: state.lockedSettings } },
      ],
    ]),
}));
vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/session")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const signedIn = Atom.make(AsyncResult.success({ authenticated: true }));
  return {
    ...actual,
    environmentSession: { ...actual.environmentSession, sessionStateAtom: () => signedIn },
    useEnvironmentScope: () => true,
    useEnvironmentCanConfigureRelay: () => true,
    readEnvironmentScope: () => true,
    readEnvironmentCanConfigureRelay: () => true,
  };
});

import { ConnectOnboardingDialog } from "./ConnectOnboardingDialog";

function setup(input: {
  advertisesApproval: boolean;
  saveOutcomes: Array<SaveOutcome>;
  lockedSettings?: Array<string>;
}) {
  state.signedIn = false;
  state.advertisesApproval = input.advertisesApproval;
  state.lockedSettings = input.lockedSettings ?? [];
  state.saveOutcomes = input.saveOutcomes;
  state.events = [];
}

async function renderAfterSignIn() {
  const screen = await render(<ConnectOnboardingDialog />);
  await vi.waitFor(() => expect(state.authListeners.size).toBeGreaterThan(0));
  await act(() => {
    state.signedIn = true;
    for (const listener of state.authListeners) listener();
  });
  return screen;
}

describe("ConnectOnboardingDialog", () => {
  it("[control:auth-connect-onboarding-approval] saves device approval before it publishes, and a failed save publishes nothing", async () => {
    setup({ advertisesApproval: true, saveOutcomes: ["failed", "saved"] });
    await using _screen = await renderAfterSignIn();
    const approval = page.getByRole("switch", { name: "Require approval for new devices" });
    await expect.element(approval).not.toBeChecked();

    await userEvent.click(approval);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await vi.waitFor(() => expect(state.events).toEqual(["save approval=true failed"]));
    await expect.element(page.getByRole("button", { name: "Continue" })).toBeEnabled();

    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await vi.waitFor(() =>
      expect(state.events).toEqual([
        "save approval=true failed",
        "save approval=true saved",
        "publish tunnel=true activity=true",
      ]),
    );
  });

  it("keeps device approval read-only with the reason when the policy locks it", async () => {
    setup({
      advertisesApproval: true,
      saveOutcomes: [],
      lockedSettings: ["requireConnectDeviceApproval"],
    });
    await using _screen = await renderAfterSignIn();
    const approval = page.getByRole("switch", { name: "Require approval for new devices" });
    await expect.element(approval).toBeInTheDocument();
    expect(approval.element().closest("[inert]")).not.toBeNull();
    await expect
      .element(page.getByRole("group", { name: "Managed by Example Corp." }))
      .toBeVisible();
  });

  it("offers device approval only on a host that advertises it", async () => {
    setup({ advertisesApproval: false, saveOutcomes: [] });
    await using _screen = await renderAfterSignIn();

    await expect
      .element(page.getByRole("switch", { name: "Publish this environment" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: "Require approval for new devices" }))
      .not.toBeInTheDocument();
  });
});
