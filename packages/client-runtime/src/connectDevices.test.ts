import type { AuthConnectDevice, AuthPairingLink } from "@cocode/contracts/auth";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  connectDeviceName,
  connectDeviceRevokeChoices,
  connectDeviceRows,
  describeConnectDeviceClient,
} from "./connectDevices.ts";

const APPROVED_AT = DateTime.makeUnsafe("2026-12-01T12:00:00.000Z");

function makeWaitingLink(
  id: string,
  verificationCode: string,
  client?: AuthConnectDevice["client"],
): Pick<AuthPairingLink, "id" | "connectDeviceRequest"> {
  return {
    id,
    connectDeviceRequest: {
      verificationCode,
      ...(client ? { client } : {}),
    },
  };
}

function makeTrustedDevice(
  proofKeyThumbprint: string,
  verificationCode: string,
  options?: {
    readonly client?: AuthConnectDevice["client"];
    readonly current?: boolean;
  },
): AuthConnectDevice {
  return {
    proofKeyThumbprint,
    verificationCode,
    approvedAt: APPROVED_AT,
    ...(options?.client ? { client: options.client } : {}),
    ...(options?.current !== undefined ? { current: options.current } : {}),
  };
}

describe("connectDevices", () => {
  it("formats device names and deduplicates client descriptions", () => {
    expect(connectDeviceName({ client: undefined })).toBe("this device");
    expect(
      connectDeviceName({ client: { deviceType: "mobile", os: "iOS", browser: "Safari" } }),
    ).toBe("iOS");
    expect(
      connectDeviceName({ client: { deviceType: "mobile", label: "Alex iPhone", os: "iOS" } }),
    ).toBe("Alex iPhone");
    expect(describeConnectDeviceClient({ client: undefined })).toBe("Unknown device");
    expect(
      describeConnectDeviceClient({
        client: {
          deviceType: "desktop",
          label: "Safari",
          os: "macOS",
          browser: "Safari",
          ipAddress: "10.0.0.5",
        },
      }),
    ).toBe("Safari · macOS · 10.0.0.5");
  });

  it("[control:s2-connect-devices-model] derives waiting and trusted row actions across access:write, managed policy, and current device", () => {
    const pairingLinks = [
      { id: "plain-link" },
      makeWaitingLink("wait-1", "ABCD-1234", {
        deviceType: "tablet",
        label: "New iPad",
        os: "iPadOS",
      }),
    ];
    const devices = [
      makeTrustedDevice("key-self", "SELF-0001", {
        client: { deviceType: "desktop", label: "Current Mac" },
        current: true,
      }),
      makeTrustedDevice("key-other", "OTHR-0002", {
        client: { deviceType: "mobile", label: "Old Phone" },
      }),
    ];

    const managedWrite = connectDeviceRows({
      pairingLinks,
      devices,
      canWrite: true,
      managedReason: "Managed by Example Corp.",
    });
    expect(managedWrite).toHaveLength(3);
    expect(managedWrite[0]).toMatchObject({
      kind: "waiting",
      pairingLinkId: "wait-1",
      approve: { kind: "managed", reason: "Managed by Example Corp." },
      deny: { kind: "available" },
    });
    expect(managedWrite[1]).toMatchObject({
      kind: "trusted",
      proofKeyThumbprint: "key-self",
      current: true,
      revoke: { kind: "current-device" },
    });
    expect(managedWrite[2]).toMatchObject({
      kind: "trusted",
      proofKeyThumbprint: "key-other",
      current: false,
      revoke: { kind: "available" },
    });

    const readOnly = connectDeviceRows({
      pairingLinks,
      devices,
      canWrite: false,
      managedReason: undefined,
    });
    expect(readOnly[0]).toMatchObject({
      kind: "waiting",
      approve: { kind: "read-only" },
      deny: { kind: "read-only" },
    });
    expect(readOnly[1]).toMatchObject({
      kind: "trusted",
      revoke: { kind: "current-device" },
    });
    expect(readOnly[2]).toMatchObject({
      kind: "trusted",
      revoke: { kind: "read-only" },
    });

    const openWrite = connectDeviceRows({
      pairingLinks,
      devices,
      canWrite: true,
      managedReason: undefined,
    });
    expect(openWrite[0]).toMatchObject({
      kind: "waiting",
      approve: { kind: "available" },
      deny: { kind: "available" },
    });
  });

  it("offers revoke-and-require-approval only when approval is off, unlocked, and Connect is allowed", () => {
    expect(
      connectDeviceRevokeChoices({
        approvalSetting: false,
        managedReason: undefined,
      }),
    ).toEqual(["revoke", "revoke-and-require-approval"]);
    expect(
      connectDeviceRevokeChoices({
        approvalSetting: false,
        managedReason: "Managed by Example Corp.",
      }),
    ).toEqual(["revoke"]);
    expect(
      connectDeviceRevokeChoices({
        approvalSetting: false,
        managedReason: undefined,
        approvalLocked: true,
      }),
    ).toEqual(["revoke"]);
    expect(
      connectDeviceRevokeChoices({
        approvalSetting: true,
        managedReason: undefined,
      }),
    ).toEqual(["revoke"]);
    expect(
      connectDeviceRevokeChoices({
        approvalSetting: null,
        managedReason: undefined,
      }),
    ).toEqual(["revoke"]);
  });
});
