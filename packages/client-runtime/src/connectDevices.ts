import type {
  AuthClientMetadata,
  AuthConnectDevice,
  AuthPairingLink,
} from "@cocode/contracts/auth";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export type ConnectDeviceActionState =
  | { readonly kind: "available" }
  | { readonly kind: "managed"; readonly reason: string }
  | { readonly kind: "current-device" }
  | { readonly kind: "read-only" };

export type ConnectDeviceRow =
  | {
      readonly kind: "waiting";
      readonly pairingLinkId: string;
      readonly verificationCode: string;
      readonly name: string;
      readonly detail: string;
      readonly approve: ConnectDeviceActionState;
      readonly deny: ConnectDeviceActionState;
    }
  | {
      readonly kind: "trusted";
      readonly proofKeyThumbprint: string;
      readonly verificationCode: string;
      readonly name: string;
      readonly detail: string;
      readonly approvedAt: AuthConnectDevice["approvedAt"];
      readonly current: boolean;
      readonly revoke: ConnectDeviceActionState;
    };

export type ConnectDeviceRevokeChoice = "revoke" | "revoke-and-require-approval";

export function connectDeviceName(
  {
    client,
  }: {
    readonly client?: AuthClientMetadata | undefined;
  },
  resolve: M = mSource,
): string {
  return client?.label ?? client?.os ?? client?.browser ?? resolve(msg("this device"));
}

/** A device can describe itself as anything, so approvers trust the code, not this text. */
export function describeConnectDeviceClient(
  {
    client,
  }: {
    readonly client?: AuthClientMetadata | undefined;
  },
  resolve: M = mSource,
): string {
  const parts = [client?.label, client?.os, client?.browser, client?.ipAddress].filter(
    (value): value is string => value !== undefined,
  );
  return parts.length > 0 ? [...new Set(parts)].join(" · ") : resolve(msg("Unknown device"));
}

export function connectDeviceRows(input: {
  readonly pairingLinks: ReadonlyArray<Pick<AuthPairingLink, "id" | "connectDeviceRequest">>;
  readonly devices: ReadonlyArray<AuthConnectDevice>;
  readonly canWrite: boolean;
  readonly managedReason: string | undefined;
}): ReadonlyArray<ConnectDeviceRow> {
  const rows: Array<ConnectDeviceRow> = [];
  for (const link of input.pairingLinks) {
    const request = link.connectDeviceRequest;
    if (!request) continue;
    rows.push({
      kind: "waiting",
      pairingLinkId: link.id,
      verificationCode: request.verificationCode,
      name: connectDeviceName(request),
      detail: describeConnectDeviceClient(request),
      approve:
        input.managedReason !== undefined
          ? { kind: "managed", reason: input.managedReason }
          : input.canWrite
            ? { kind: "available" }
            : { kind: "read-only" },
      deny: input.canWrite ? { kind: "available" } : { kind: "read-only" },
    });
  }
  for (const device of input.devices) {
    const current = device.current === true;
    rows.push({
      kind: "trusted",
      proofKeyThumbprint: device.proofKeyThumbprint,
      verificationCode: device.verificationCode,
      name: connectDeviceName(device),
      detail: describeConnectDeviceClient(device),
      approvedAt: device.approvedAt,
      current,
      revoke: current
        ? { kind: "current-device" }
        : input.canWrite
          ? { kind: "available" }
          : { kind: "read-only" },
    });
  }
  return rows;
}

export function connectDeviceRevokeChoices(input: {
  readonly approvalSetting: boolean | null;
  readonly managedReason: string | undefined;
  readonly approvalLocked?: boolean;
}): ReadonlyArray<ConnectDeviceRevokeChoice> {
  if (
    input.approvalSetting === false &&
    input.managedReason === undefined &&
    input.approvalLocked !== true
  ) {
    return ["revoke", "revoke-and-require-approval"];
  }
  return ["revoke"];
}
