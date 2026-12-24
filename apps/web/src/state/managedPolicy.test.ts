import type { ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { describe, expect, it } from "vite-plus/test";

import { managedSettingReason } from "./managedPolicy";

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
