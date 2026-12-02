import {
  connectDeviceRevokeChoices,
  type ConnectDeviceRevokeChoice,
} from "@cocode/client-runtime/connect-devices";
import type { EnvironmentId } from "@cocode/contracts";

export interface ConnectDeviceApprovalSwitchState {
  readonly visible: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly description: string;
  readonly managedReason: string | undefined;
}

export function deriveConnectDeviceApprovalSwitchState(input: {
  readonly connected: boolean;
  readonly approvalSetting: boolean | null;
  readonly canWrite: boolean;
  readonly managedReason: string | undefined;
  readonly approvalLocked: boolean;
  readonly managedOrganization: string | undefined;
  readonly busy: boolean;
}): ConnectDeviceApprovalSwitchState {
  if (input.approvalSetting === null) {
    return {
      visible: false,
      checked: false,
      disabled: true,
      description: "",
      managedReason: undefined,
    };
  }
  const lockReason =
    input.approvalLocked && input.managedOrganization !== undefined
      ? `Managed by ${input.managedOrganization}.`
      : input.approvalLocked
        ? "Managed by organization policy."
        : undefined;
  const managedReason = input.managedReason ?? lockReason;
  const description =
    managedReason !== undefined
      ? managedReason
      : !input.canWrite
        ? "Your session does not have permission to manage access."
        : "Devices that sign in to your CoCode Connect account wait until someone already connected here approves them.";
  return {
    visible: true,
    checked: input.approvalSetting,
    disabled: !input.connected || !input.canWrite || managedReason !== undefined || input.busy,
    description,
    managedReason,
  };
}

export interface ConnectDeviceRevokeAlertButton {
  readonly text: string;
  readonly style: "cancel" | "destructive";
  readonly choice: ConnectDeviceRevokeChoice | "cancel";
}

export interface ConnectDeviceRevokeAlertPlan {
  readonly title: string;
  readonly message: string;
  readonly buttons: ReadonlyArray<ConnectDeviceRevokeAlertButton>;
}

export function planConnectDeviceRevokeAlert(input: {
  readonly deviceName: string;
  readonly approvalSetting: boolean | null;
  readonly managedReason: string | undefined;
  readonly approvalLocked: boolean;
  readonly canWrite: boolean;
}): ConnectDeviceRevokeAlertPlan {
  const choices = connectDeviceRevokeChoices({
    approvalSetting: input.approvalSetting,
    managedReason: input.managedReason,
    approvalLocked: input.approvalLocked,
  });
  if (input.canWrite && choices.includes("revoke-and-require-approval")) {
    return {
      title: `Revoke ${input.deviceName}?`,
      message:
        "Approval for new devices is off, so a revoked device that is signed in to your CoCode Connect account can connect again on its own.",
      buttons: [
        {
          text: "Turn on approval and revoke",
          style: "destructive",
          choice: "revoke-and-require-approval",
        },
        {
          text: "Revoke only",
          style: "destructive",
          choice: "revoke",
        },
        {
          text: "Cancel",
          style: "cancel",
          choice: "cancel",
        },
      ],
    };
  }
  return {
    title: `Revoke ${input.deviceName}?`,
    message: "This device will lose CoCode Connect access to this environment.",
    buttons: [
      {
        text: "Cancel",
        style: "cancel",
        choice: "cancel",
      },
      {
        text: "Revoke",
        style: "destructive",
        choice: "revoke",
      },
    ],
  };
}

export interface LiveConnectDeviceTargetState {
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly connected: boolean;
  readonly canWrite: boolean;
  readonly approvalSetting: boolean | null;
  readonly managedReason: string | undefined;
  readonly approvalLocked: boolean;
  /** Snapshot status of the targeted device, or null when access snapshot is unavailable. */
  readonly targetDevice: {
    readonly exists: boolean;
    readonly current: boolean;
  } | null;
}

export type ConnectDeviceMutationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string; readonly interrupted?: boolean };

export type ConnectDeviceRevokeExecutionResult =
  | { readonly kind: "cancelled" }
  | { readonly kind: "completed"; readonly approvalSaved: boolean; readonly notice: string }
  | {
      readonly kind: "completed-after-refresh";
      readonly approvalSaved: boolean;
      readonly notice: string;
    }
  | {
      readonly kind: "aborted";
      readonly reason:
        | "environment-changed"
        | "disconnected"
        | "unauthorized"
        | "current-device"
        | "already-revoked"
        | "approval-managed";
      readonly approvalSaved: boolean;
      readonly message: string | null;
    }
  | {
      readonly kind: "approval-save-failed";
      readonly approvalSaved: false;
      readonly message: string;
    }
  | {
      readonly kind: "partial-revoke-failed";
      readonly approvalSaved: true;
      readonly refreshed: true;
      readonly message: string;
    }
  | {
      readonly kind: "revoke-failed";
      readonly approvalSaved: false;
      readonly refreshed: true;
      readonly message: string;
    };

function validateRevokeGuard(
  targetEnvironmentId: EnvironmentId,
  state: LiveConnectDeviceTargetState,
  requireApprovalSave: boolean,
): {
  readonly reason:
    | "environment-changed"
    | "disconnected"
    | "unauthorized"
    | "current-device"
    | "already-revoked"
    | "approval-managed";
  readonly message: string | null;
} | null {
  if (state.activeEnvironmentId !== targetEnvironmentId) {
    return { reason: "environment-changed", message: null };
  }
  if (!state.connected) {
    return {
      reason: "disconnected",
      message: "Connect this environment before managing CoCode Connect devices.",
    };
  }
  if (!state.canWrite) {
    return {
      reason: "unauthorized",
      message: "Your session no longer has permission to manage CoCode Connect devices.",
    };
  }
  if (state.targetDevice?.current === true) {
    return {
      reason: "current-device",
      message: "This device is currently in use and cannot be revoked.",
    };
  }
  if (state.targetDevice !== null && !state.targetDevice.exists) {
    return {
      reason: "already-revoked",
      message: "This device is no longer trusted.",
    };
  }
  if (requireApprovalSave) {
    if (
      state.managedReason !== undefined ||
      state.approvalLocked ||
      state.approvalSetting === null
    ) {
      return {
        reason: "approval-managed",
        message:
          state.managedReason ?? "Device approval is managed by policy and cannot be changed here.",
      };
    }
  }
  return null;
}

/**
 * Executes a confirmed Connect-device revoke against the original environment captured when the
 * native alert opened. Re-checks live grants, managed policy, and current-device status before
 * each write, saves approval before revoking for the combined action, never rolls back saved
 * approval on revoke failure, and refreshes the target before reporting partial failure.
 */
export async function executeConnectDeviceRevoke(input: {
  readonly targetEnvironmentId: EnvironmentId;
  readonly proofKeyThumbprint: string;
  readonly deviceName: string;
  readonly choice: ConnectDeviceRevokeChoice | "cancel";
  readonly readCurrentState: (environmentId: EnvironmentId) => LiveConnectDeviceTargetState;
  readonly saveApproval: (environmentId: EnvironmentId) => Promise<ConnectDeviceMutationResult>;
  readonly revokeDevice: (
    environmentId: EnvironmentId,
    proofKeyThumbprint: string,
  ) => Promise<ConnectDeviceMutationResult>;
  readonly refreshTarget: (environmentId: EnvironmentId) => Promise<void> | void;
}): Promise<ConnectDeviceRevokeExecutionResult> {
  if (input.choice === "cancel") {
    return { kind: "cancelled" };
  }

  const initial = input.readCurrentState(input.targetEnvironmentId);
  const needsApprovalSave =
    input.choice === "revoke-and-require-approval" && initial.approvalSetting !== true;
  const initialFailure = validateRevokeGuard(
    input.targetEnvironmentId,
    initial,
    input.choice === "revoke-and-require-approval",
  );
  if (initialFailure !== null) {
    return {
      kind: "aborted",
      reason: initialFailure.reason,
      approvalSaved: false,
      message: initialFailure.message,
    };
  }

  let approvalSaved = false;
  if (needsApprovalSave) {
    const saved = await input.saveApproval(input.targetEnvironmentId);
    if (!saved.ok) {
      return {
        kind: "approval-save-failed",
        approvalSaved: false,
        message: saved.interrupted
          ? "The connection dropped before approval could be turned on. The device was not revoked."
          : `Could not turn on approval for new devices: ${saved.message}. The device was not revoked.`,
      };
    }
    approvalSaved = true;

    const afterSave = input.readCurrentState(input.targetEnvironmentId);
    const postSaveFailure = validateRevokeGuard(input.targetEnvironmentId, afterSave, false);
    if (postSaveFailure !== null) {
      await input.refreshTarget(input.targetEnvironmentId);
      return {
        kind: "aborted",
        reason: postSaveFailure.reason,
        approvalSaved: true,
        message:
          postSaveFailure.message === null
            ? null
            : `Approval for new devices is now on, but ${postSaveFailure.message}`,
      };
    }
  }

  const revoked = await input.revokeDevice(input.targetEnvironmentId, input.proofKeyThumbprint);
  if (revoked.ok) {
    return {
      kind: "completed",
      approvalSaved,
      notice: approvalSaved
        ? `Approval for new devices is on, and ${input.deviceName} was revoked.`
        : `${input.deviceName} was revoked.`,
    };
  }

  await input.refreshTarget(input.targetEnvironmentId);
  const refreshed = input.readCurrentState(input.targetEnvironmentId);
  if (refreshed.targetDevice !== null && !refreshed.targetDevice.exists) {
    return {
      kind: "completed-after-refresh",
      approvalSaved,
      notice: approvalSaved
        ? `Approval for new devices is on, and ${input.deviceName} is no longer trusted.`
        : `${input.deviceName} is no longer trusted.`,
    };
  }

  if (approvalSaved) {
    return {
      kind: "partial-revoke-failed",
      approvalSaved: true,
      refreshed: true,
      message: revoked.interrupted
        ? `Approval for new devices is now on, but the connection dropped before confirming revoke for ${input.deviceName}. The device list has been refreshed. Retry if it is still listed.`
        : `Approval for new devices is now on, but ${input.deviceName} could not be revoked: ${revoked.message}. The device list has been refreshed. Retry if it is still listed.`,
    };
  }

  return {
    kind: "revoke-failed",
    approvalSaved: false,
    refreshed: true,
    message: revoked.interrupted
      ? `The connection dropped before confirming revoke for ${input.deviceName}. The device list has been refreshed.`
      : `Could not revoke ${input.deviceName}: ${revoked.message}`,
  };
}
