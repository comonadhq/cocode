import { ProviderDriverKind, type ManagedPolicySummary } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import { managedInstanceLocks, managedSettingReason } from "./managedPolicy";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");

const policy: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: {
    providers: {
      lockedInstanceFields: {
        [codex]: ["config.binaryPath", "environment.OPENAI_BASE_URL", "environment.HTTPS_PROXY"],
      },
    },
  },
};

describe("managedInstanceLocks", () => {
  it("splits locked instance paths into config keys and environment names", () => {
    const locks = managedInstanceLocks(policy, codex);
    expect(locks && [...locks.configKeys]).toEqual(["binaryPath"]);
    expect(locks && [...locks.environmentNames]).toEqual(["OPENAI_BASE_URL", "HTTPS_PROXY"]);
    expect(locks?.reason).toBe("Managed by Example Corp.");
  });

  it("treats a bare environment path as every variable", () => {
    const ceilingPolicy = {
      ...policy,
      limits: {
        providers: { lockedInstanceFields: { [codex]: ["config.binaryPath", "environment"] } },
      },
    };
    const locks = managedInstanceLocks(ceilingPolicy, codex);
    expect(locks?.wholeEnvironment).toBe(true);
    expect(managedInstanceLocks(policy, codex)?.wholeEnvironment).toBe(false);
  });

  it("locks nothing for drivers the policy does not pin, or without a policy", () => {
    expect(managedInstanceLocks(policy, claude)).toBeUndefined();
    expect(managedInstanceLocks(undefined, codex)).toBeUndefined();
  });
});

describe("managedSettingReason", () => {
  const locking: ManagedPolicySummary = {
    organization: "Example Corp",
    lockedSettings: ["storageCleanup.logsAfterDays"],
  };

  it.each([
    [
      "a locked path on any target",
      [undefined, locking],
      ["storageCleanup.logsAfterDays"],
      "Managed by Example Corp.",
    ],
    [
      "a setting that holds a locked path",
      [locking],
      ["storageCleanup"],
      "Managed by Example Corp.",
    ],
    ["a sibling path", [locking], ["storageCleanup.browserArtifactsAfterDays"], undefined],
    ["no policy", [undefined], ["storageCleanup.logsAfterDays"], undefined],
  ] as const)("names the organization for %s", (_name, policies, paths, expected) => {
    expect(managedSettingReason(policies, paths)).toBe(expected);
  });
});
