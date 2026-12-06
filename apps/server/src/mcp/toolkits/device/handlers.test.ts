import type { DeviceHostSummary } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import { agentDeviceQuickStart, resolveHostId } from "./handlers.ts";

const device = {
  hostId: "local",
  id: "ABCD-1234",
  platform: "ios" as const,
  name: "iPhone 17 Pro",
  version: "iOS 27.0",
  booted: true,
  physical: false,
};

const hosts = [
  { id: "local", label: "This machine" },
  { id: "0dc4f37b-5e0a-4f4c-9a51-0c6b8e8a1f2d", label: "oliverMac" },
  { id: "mini-1", label: "Mac mini" },
  { id: "mini-2", label: "Mac mini" },
].map((host): DeviceHostSummary => ({
  ...host,
  kind: host.id === "local" ? "local" : "ssh",
  platforms: [],
  hubInstalled: true,
  agentDeviceInstalled: true,
}));

describe("device tool helpers", () => {
  it.effect("resolves a host by exact id or case-insensitive label", () =>
    Effect.gen(function* () {
      const mac = "0dc4f37b-5e0a-4f4c-9a51-0c6b8e8a1f2d";
      expect(yield* resolveHostId(hosts, undefined)).toBeUndefined();
      expect(yield* resolveHostId([...hosts, { ...hosts[1]!, label: "local" }], "local")).toBe(
        "local",
      );
      expect(yield* resolveHostId(hosts, mac)).toBe(mac);
      expect(yield* resolveHostId(hosts, "olivermac")).toBe(mac);
    }),
  );

  it("shows a bound launcher's commands without flags and keeps device actions off simctl and ssh", () => {
    const command = "/state/device/targets/cocode-a/agent-device";
    const text = agentDeviceQuickStart(device, [], command);
    const examples = text.split("\n").filter((line) => line.trimStart().startsWith(command));
    expect(examples).toContain(`  ${command} snapshot -i  # accessibility tree with @eN refs`);
    expect(examples.find((line) => line.includes(" screenshot "))).toContain("--pixel-density <n>");
    expect(agentDeviceQuickStart({ ...device, platform: "android" }, [], command)).not.toContain(
      "--pixel-density",
    );
    expect(examples.join("\n")).not.toMatch(/--(?:platform|udid|serial|config|session)\b/);
    expect(text).not.toContain("remain available");
    expect(text).toContain("Do not use simctl, idb, adb or ssh for those actions.");
    expect(text).toContain("If it is missing, call device_open again.");
  });
});
