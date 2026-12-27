import { describe, expect, it } from "vite-plus/test";

import {
  allowsPreviewTunnel,
  clampManagedRuntimeMode,
  isManagedSettingPath,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "./managedPolicy.ts";

const summary = (limits: ManagedPolicySummary["limits"]): ManagedPolicySummary => ({
  organization: "Example Corp",
  lockedSettings: ["storageCleanup.logsAfterDays"],
  ...(limits === undefined ? {} : { limits }),
});

describe("managed policy helpers", () => {
  it.each([
    ["the locked path", "storageCleanup.logsAfterDays", true],
    ["a parent of the locked path", "storageCleanup", true],
    ["a child of the locked path", "storageCleanup.logsAfterDays.unit", true],
    ["a sibling that shares a prefix", "storageCleanup.logsAfterDaysMax", false],
    ["a top-level key that shares a prefix", "storage", false],
  ])("isManagedSettingPath matches %s", (_name, path, expected) => {
    expect(isManagedSettingPath(summary(undefined), path)).toBe(expected);
  });

  it("clampManagedRuntimeMode returns the broadest mode under the ceiling", () => {
    const ceiling = summary({ maxRuntimeMode: "auto-accept-edits" });
    expect(clampManagedRuntimeMode(ceiling, "full-access")).toBe("auto-accept-edits");
    expect(clampManagedRuntimeMode(ceiling, "approval-required")).toBe("approval-required");
    expect(clampManagedRuntimeMode(ceiling, "auto", ["full-access", "auto"])).toBeUndefined();
    expect(clampManagedRuntimeMode(undefined, "full-access")).toBe("full-access");
  });

  it.each([
    [
      "connect off",
      { connect: false },
      "connect",
      "Example Corp's policy does not allow CoCode Connect.",
    ],
    ["connect unset", {}, "connect", undefined],
    [
      "clients without remote",
      { clients: ["desktop"] },
      "remoteClients",
      "Example Corp's policy does not allow connecting from other devices.",
    ],
    ["clients with remote", { clients: ["desktop", "remote"] }, "remoteClients", undefined],
    [
      "browser extensions off",
      { browserExtensions: false },
      "browserExtensions",
      "Example Corp's policy does not allow installing or running browser extensions.",
    ],
    ["browser extensions unset", {}, "browserExtensions", undefined],
    [
      "browser extension native messaging off",
      { browserExtensionNativeMessaging: false },
      "browserExtensionNativeMessaging",
      "Example Corp's policy does not allow browser extension native messaging.",
    ],
    ["browser extension native messaging unset", {}, "browserExtensionNativeMessaging", undefined],
  ] as const)("managedCapabilityDenial with %s", (_name, limits, capability, expected) => {
    expect(managedCapabilityDenial(summary(limits), capability)).toBe(expected);
  });

  it("[control:policy-preview-tunnel-closed] allowsPreviewTunnel is false when the policy turns the tunnel off", () => {
    const settings = { enablePreviewTunnel: true };
    expect(allowsPreviewTunnel({ settings })).toBe(true);
    expect(
      allowsPreviewTunnel({ settings, managedPolicy: summary({ previewTunnel: false }) }),
    ).toBe(false);
    expect(allowsPreviewTunnel({ settings: { enablePreviewTunnel: false } })).toBe(false);
  });
});
