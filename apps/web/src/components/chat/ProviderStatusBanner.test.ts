import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@cocode/contracts";
import {
  dismissProviderStatusBannerForSession,
  showProviderStatusBannerForSession,
  getProviderStatusBannerKey,
  getProviderStatusDismissalKey,
  providerBlocksComposer,
  providerStatusLabel,
  isProviderStatusBannerDismissedForSession,
  shouldShowProviderStatusBanner,
  welcomeSetupFor,
} from "./ProviderStatusBanner";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex-work"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-22T00:00:00Z",
  models: [],
  skills: [],
  slashCommands: [],
  compatibilityAdvisory: {
    status: "unsupported",
    message: "Unsupported version. Use 2.0.0.",
    recommendedVersion: "2.0.0",
    recommendedRange: null,
  },
};

function shownAfterDismissing(dismissed: ServerProvider, shown: ServerProvider): boolean {
  return shouldShowProviderStatusBanner(
    shown,
    getProviderStatusBannerKey(shown) === getProviderStatusBannerKey(dismissed),
  );
}

describe("compatibility banners", () => {
  it("shows and dismisses a warning on a healthy provider, then clears it after policy relaxation", () => {
    expect(shouldShowProviderStatusBanner(provider, false)).toBe(true);
    expect(shownAfterDismissing(provider, provider)).toBe(false);
    expect(shownAfterDismissing(provider, { ...provider, version: "1.0.1" })).toBe(true);
    const relaxed: ServerProvider = {
      ...provider,
      compatibilityAdvisory: {
        ...provider.compatibilityAdvisory!,
        status: "supported",
        message: null,
      },
    };
    expect(getProviderStatusBannerKey(relaxed)).toBeNull();
    expect(getProviderStatusBannerKey({ ...provider, status: "disabled" })).toBeNull();
    expect(
      getProviderStatusBannerKey({
        ...provider,
        compatibilityAdvisory: { ...provider.compatibilityAdvisory!, status: "graceful" },
      }),
    ).toBeNull();
  });
});

describe("banner dismissal", () => {
  const { compatibilityAdvisory: _advisory, ...healthy } = provider;
  const failing: ServerProvider = {
    ...healthy,
    instanceId: ProviderInstanceId.make("codex-dismissal"),
    status: "error",
    message: "Could not start Codex CLI.",
  };

  it("keeps a dismissed status hidden in other views until the status changes", () => {
    const key = getProviderStatusDismissalKey("environment-a", failing);
    expect(isProviderStatusBannerDismissedForSession(key)).toBe(false);

    dismissProviderStatusBannerForSession(key);

    expect(
      isProviderStatusBannerDismissedForSession(
        getProviderStatusDismissalKey("environment-a", failing),
      ),
    ).toBe(true);
    expect(
      isProviderStatusBannerDismissedForSession(
        getProviderStatusDismissalKey("environment-a", { ...failing, message: "Codex exited." }),
      ),
    ).toBe(false);
    showProviderStatusBannerForSession(key);
    expect(isProviderStatusBannerDismissedForSession(key)).toBe(false);
  });
});

describe("provider down", () => {
  const missing: ServerProvider = {
    ...provider,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Could not start Codex CLI (`codex`).",
  };
  const signedOut: ServerProvider = {
    ...provider,
    status: "warning",
    auth: { status: "unauthenticated" },
  };
  const limited: ServerProvider = { ...provider, status: "warning" };

  it.each([
    {
      name: "a missing install blocks the composer",
      status: missing,
      blocks: true,
      label: "Codex offline",
    },
    {
      name: "a signed-out provider blocks the composer",
      status: signedOut,
      blocks: true,
      label: "Codex signed out",
    },
    {
      name: "a limited provider can still send",
      status: limited,
      blocks: false,
      label: "Codex limited",
    },
  ])("$name", ({ status, blocks, label }) => {
    expect(providerBlocksComposer(status)).toBe(blocks);
    expect(providerStatusLabel(status)).toBe(label);
  });

  it("lets a ready, disabled or unselected provider send", () => {
    expect(providerBlocksComposer(provider)).toBe(false);
    expect(providerBlocksComposer({ ...missing, status: "disabled" })).toBe(false);
    expect(providerBlocksComposer(undefined)).toBe(false);
  });
});

describe("welcomeSetupFor", () => {
  it("sends a CLI that was never installed, or a signed-out one, to Welcome when the server can set it up", () => {
    const canSetUp = { canInstall: true, canAuthenticate: true };
    const missing = { installed: false, status: "error", auth: { status: "unknown" } } as const;
    const signedOut = { status: "error", auth: { status: "unauthenticated" } } as const;
    expect(welcomeSetupFor({ ...provider, ...missing, setup: canSetUp })).toBe("install");
    expect(welcomeSetupFor({ ...provider, ...signedOut, setup: canSetUp })).toBe("signIn");
    expect(welcomeSetupFor({ ...provider, ...missing })).toBe(null);
    expect(welcomeSetupFor({ ...provider, ...signedOut })).toBe(null);
    expect(welcomeSetupFor({ ...provider, setup: canSetUp })).toBe(null);
  });
});
