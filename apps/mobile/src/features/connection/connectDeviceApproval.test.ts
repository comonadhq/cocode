import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { connectDeviceRows } from "@cocode/client-runtime/connect-devices";
import type { AuthConnectDevice, AuthPairingLink } from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { connectDeviceApprovalPrompts, createApprovalPromptQueue } from "./connectDeviceApproval";
import {
  deriveConnectDeviceApprovalSwitchState,
  executeConnectDeviceRevoke,
  planConnectDeviceRevokeAlert,
  type LiveConnectDeviceTargetState,
} from "./connectDeviceSettings";

type Outcome = "done" | "retry" | "later";

const link = (
  id: string,
  createdAtMs: number,
  request?: AuthPairingLink["connectDeviceRequest"],
): AuthPairingLink => ({
  id,
  scopes: [],
  subject: "cloud-connect",
  createdAt: DateTime.makeUnsafe(createdAtMs),
  expiresAt: DateTime.makeUnsafe(createdAtMs + 600_000),
  ...(request ? { connectDeviceRequest: request } : {}),
});

function recordingQueue<P extends { readonly pairingLinkId: string }>() {
  const shown: string[] = [];
  const answers: Array<(outcome: Outcome) => void> = [];
  const queue = createApprovalPromptQueue<P>((prompt, answer) => {
    shown.push(prompt.pairingLinkId);
    answers.push(answer);
  });
  const answerLast = (outcome: Outcome) => answers.at(-1)?.(outcome);
  return { queue, shown, answerLast };
}

describe("connectDeviceApprovalPrompts", () => {
  it("prompts once per waiting device, oldest first, and skips ordinary pairing links", () => {
    const prompts = connectDeviceApprovalPrompts({
      environmentLabel: "Mac mini",
      pairingLinks: [
        link("newer", 2_000, { verificationCode: "WXYZ-2345" }),
        link("plain", 500),
        link("older", 1_000, {
          verificationCode: "ABCD-EFGH",
          client: { deviceType: "desktop", browser: "Chrome", os: "macOS" },
        }),
        link("oldest", 100, { verificationCode: "JKLM-NPQR" }),
      ],
      shownIds: new Set(["oldest"]),
      managedReason: undefined,
    });

    expect(prompts).toEqual([
      {
        pairingLinkId: "older",
        title: "Approve this device?",
        message:
          "Chrome on macOS wants to connect to Mac mini through CoCode Connect. It shows code ABCD-EFGH. Approve it only if that code matches.",
        approvable: true,
      },
      {
        pairingLinkId: "newer",
        title: "Approve this device?",
        message:
          "A new device wants to connect to Mac mini through CoCode Connect. It shows code WXYZ-2345. Approve it only if that code matches.",
        approvable: true,
      },
    ]);
  });

  it("[control:policy-ios-connect-approval] names the policy and offers no approval when Connect is off", () => {
    const prompts = connectDeviceApprovalPrompts({
      environmentLabel: "Mac mini",
      pairingLinks: [link("waiting", 1_000, { verificationCode: "ABCD-EFGH" })],
      shownIds: new Set(),
      managedReason: "Example Corp's policy does not allow CoCode Connect.",
    });

    expect(prompts).toEqual([
      {
        pairingLinkId: "waiting",
        title: "A device is waiting",
        message:
          "A new device wants to connect to Mac mini through CoCode Connect. Example Corp's policy does not allow CoCode Connect.",
        approvable: false,
      },
    ]);
  });
});

describe("createApprovalPromptQueue", () => {
  it("shows one prompt at a time, offers a failed one again first, and waits after another dialog", () => {
    const { queue, shown, answerLast } = recordingQueue<{ pairingLinkId: string }>();

    queue.offer([{ pairingLinkId: "a" }, { pairingLinkId: "b" }]);
    queue.offer([{ pairingLinkId: "a" }]);
    expect(shown).toEqual(["a"]);

    answerLast("retry");
    expect(shown).toEqual(["a", "a"]);
    answerLast("later");
    expect(shown).toEqual(["a", "a"]);
    queue.offer([]);
    expect(shown).toEqual(["a", "a", "a"]);
    answerLast("done");
    expect(shown).toEqual(["a", "a", "a", "b"]);
  });

  it("forgets a dropped host's prompts, so other hosts go first and the host can offer them again", () => {
    const { queue, shown, answerLast } = recordingQueue<{ pairingLinkId: string; host: string }>();

    queue.offer([
      { pairingLinkId: "a", host: "mini" },
      { pairingLinkId: "b", host: "mini" },
      { pairingLinkId: "c", host: "laptop" },
    ]);
    queue.drop((prompt) => prompt.host === "mini");
    answerLast("retry");
    expect(shown).toEqual(["a", "c"]);

    answerLast("done");
    queue.offer([
      { pairingLinkId: "a", host: "mini" },
      { pairingLinkId: "b", host: "mini" },
    ]);
    expect(shown).toEqual(["a", "c", "a"]);
  });

  it("keeps the prompt on screen when its host reconnects and offers it again", () => {
    const { queue, shown, answerLast } = recordingQueue<{ pairingLinkId: string; host: string }>();

    queue.offer([{ pairingLinkId: "a", host: "mini" }]);
    queue.drop((prompt) => prompt.host === "mini");
    queue.offer([{ pairingLinkId: "a", host: "mini" }]);
    answerLast("done");
    expect(shown).toEqual(["a"]);

    queue.offer([{ pairingLinkId: "b", host: "mini" }]);
    queue.drop((prompt) => prompt.host === "mini");
    queue.offer([{ pairingLinkId: "b", host: "mini" }]);
    answerLast("retry");
    expect(shown).toEqual(["a", "b", "b"]);
  });
});

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makeTargetState(
  overrides: Partial<LiveConnectDeviceTargetState> = {},
): LiveConnectDeviceTargetState {
  return {
    activeEnvironmentId: ENV_A,
    connected: true,
    canWrite: true,
    approvalSetting: false,
    managedReason: undefined,
    approvalLocked: false,
    targetDevice: { exists: true, current: false },
    ...overrides,
  };
}

describe("connectDeviceSettings", () => {
  it("[control:s5-ios-connect-revoke-order] orders approval save before revoke, preserves saved approval on revoke failure or lost response, refreshes before retry, and performs zero writes on cancel", async () => {
    const offPlan = planConnectDeviceRevokeAlert({
      deviceName: "MacBook Pro",
      approvalSetting: false,
      managedReason: undefined,
      approvalLocked: false,
      canWrite: true,
    });
    expect(offPlan.buttons.map((b) => b.choice)).toEqual([
      "revoke-and-require-approval",
      "revoke",
      "cancel",
    ]);

    const onPlan = planConnectDeviceRevokeAlert({
      deviceName: "MacBook Pro",
      approvalSetting: true,
      managedReason: undefined,
      approvalLocked: false,
      canWrite: true,
    });
    expect(onPlan.buttons.map((b) => b.choice)).toEqual(["cancel", "revoke"]);

    // 1. Cancel performs zero writes.
    const cancelOps: string[] = [];
    const cancelled = await executeConnectDeviceRevoke({
      targetEnvironmentId: ENV_A,
      proofKeyThumbprint: "jkt-1",
      deviceName: "MacBook Pro",
      choice: "cancel",
      readCurrentState: () => makeTargetState(),
      saveApproval: async () => {
        cancelOps.push("saveApproval");
        return { ok: true };
      },
      revokeDevice: async () => {
        cancelOps.push("revokeDevice");
        return { ok: true };
      },
      refreshTarget: () => {
        cancelOps.push("refreshTarget");
      },
    });
    expect(cancelled).toEqual({ kind: "cancelled" });
    expect(cancelOps).toEqual([]);

    // 2. Settings failure aborts without calling revoke.
    const saveFailOps: string[] = [];
    const saveFailed = await executeConnectDeviceRevoke({
      targetEnvironmentId: ENV_A,
      proofKeyThumbprint: "jkt-1",
      deviceName: "MacBook Pro",
      choice: "revoke-and-require-approval",
      readCurrentState: () => makeTargetState({ approvalSetting: false }),
      saveApproval: async (id) => {
        saveFailOps.push(`saveApproval:${id}`);
        return { ok: false, message: "disk read-only" };
      },
      revokeDevice: async (id, jkt) => {
        saveFailOps.push(`revokeDevice:${id}:${jkt}`);
        return { ok: true };
      },
      refreshTarget: () => {
        saveFailOps.push("refreshTarget");
      },
    });
    expect(saveFailed.kind).toBe("approval-save-failed");
    expect(saveFailOps).toEqual(["saveApproval:env-a"]);

    // 3. Revoke failure after approval save keeps approval ON, refreshes target, and retry completes with revoke-only.
    let approvalOn = false;
    let devicePresent = true;
    const partialOps: string[] = [];
    const partial = await executeConnectDeviceRevoke({
      targetEnvironmentId: ENV_A,
      proofKeyThumbprint: "jkt-1",
      deviceName: "MacBook Pro",
      choice: "revoke-and-require-approval",
      readCurrentState: () =>
        makeTargetState({
          approvalSetting: approvalOn,
          targetDevice: { exists: devicePresent, current: false },
        }),
      saveApproval: async (id) => {
        partialOps.push(`saveApproval:${id}`);
        approvalOn = true;
        return { ok: true };
      },
      revokeDevice: async (id, jkt) => {
        partialOps.push(`revokeDevice:${id}:${jkt}`);
        return { ok: false, message: "503 temporary outage" };
      },
      refreshTarget: async (id) => {
        partialOps.push(`refreshTarget:${id}`);
      },
    });
    expect(partial.kind).toBe("partial-revoke-failed");
    if (partial.kind === "partial-revoke-failed") {
      expect(partial.approvalSaved).toBe(true);
      expect(partial.refreshed).toBe(true);
      expect(partial.message).toContain("Approval for new devices is now on");
    }
    expect(approvalOn).toBe(true);
    expect(partialOps).toEqual([
      "saveApproval:env-a",
      "revokeDevice:env-a:jkt-1",
      "refreshTarget:env-a",
    ]);

    // Retry sees approval already ON -> 2-button revoke-only alert -> succeeds without touching settings.
    const retryPlan = planConnectDeviceRevokeAlert({
      deviceName: "MacBook Pro",
      approvalSetting: approvalOn,
      managedReason: undefined,
      approvalLocked: false,
      canWrite: true,
    });
    expect(retryPlan.buttons.map((b) => b.choice)).toEqual(["cancel", "revoke"]);
    const retryOps: string[] = [];
    const retryOutcome = await executeConnectDeviceRevoke({
      targetEnvironmentId: ENV_A,
      proofKeyThumbprint: "jkt-1",
      deviceName: "MacBook Pro",
      choice: "revoke",
      readCurrentState: () =>
        makeTargetState({
          approvalSetting: approvalOn,
          targetDevice: { exists: devicePresent, current: false },
        }),
      saveApproval: async () => {
        retryOps.push("saveApproval");
        return { ok: true };
      },
      revokeDevice: async (id, jkt) => {
        retryOps.push(`revokeDevice:${id}:${jkt}`);
        devicePresent = false;
        return { ok: true };
      },
      refreshTarget: () => {
        retryOps.push("refreshTarget");
      },
    });
    expect(retryOutcome.kind).toBe("completed");
    expect(retryOps).toEqual(["revokeDevice:env-a:jkt-1"]);

    // 4. Lost response after server completed revoke: keeps approval ON, refreshes target, observes device gone.
    let lostApprovalOn = false;
    let lostDeviceExists = true;
    const lostOps: string[] = [];
    const lostOutcome = await executeConnectDeviceRevoke({
      targetEnvironmentId: ENV_A,
      proofKeyThumbprint: "jkt-2",
      deviceName: "iPad",
      choice: "revoke-and-require-approval",
      readCurrentState: () =>
        makeTargetState({
          approvalSetting: lostApprovalOn,
          targetDevice: { exists: lostDeviceExists, current: false },
        }),
      saveApproval: async (id) => {
        lostOps.push(`saveApproval:${id}`);
        lostApprovalOn = true;
        return { ok: true };
      },
      revokeDevice: async (id, jkt) => {
        lostOps.push(`revokeDevice:${id}:${jkt}`);
        // Server committed the revoke, then the socket dropped before the reply arrived.
        return { ok: false, interrupted: true, message: "connection dropped" };
      },
      refreshTarget: async (id) => {
        lostOps.push(`refreshTarget:${id}`);
        lostDeviceExists = false;
      },
    });
    expect(lostApprovalOn).toBe(true);
    expect(lostOps).toEqual([
      "saveApproval:env-a",
      "revokeDevice:env-a:jkt-2",
      "refreshTarget:env-a",
    ]);
    expect(lostOutcome).toEqual({
      kind: "completed-after-refresh",
      approvalSaved: true,
      notice: "Approval for new devices is on, and iPad is no longer trusted.",
    });
  });

  it("[control:s5-ios-connect-stale-alert] re-evaluates confirmation against the original environment and live grants, policy, and current-device state", async () => {
    const writes: string[] = [];
    const runWithState = (
      state: LiveConnectDeviceTargetState,
      choice: "revoke" | "revoke-and-require-approval" = "revoke-and-require-approval",
    ) =>
      executeConnectDeviceRevoke({
        targetEnvironmentId: ENV_A,
        proofKeyThumbprint: "jkt-1",
        deviceName: "Laptop",
        choice,
        readCurrentState: () => state,
        saveApproval: async (id) => {
          writes.push(`save:${id}`);
          return { ok: true };
        },
        revokeDevice: async (id, jkt) => {
          writes.push(`revoke:${id}:${jkt}`);
          return { ok: true };
        },
        refreshTarget: () => {
          writes.push("refresh");
        },
      });

    // Environment switched while native alert was open -> zero writes on either host.
    expect(await runWithState(makeTargetState({ activeEnvironmentId: ENV_B }))).toEqual({
      kind: "aborted",
      reason: "environment-changed",
      approvalSaved: false,
      message: null,
    });
    expect(writes).toEqual([]);

    // access:write grant removed while native alert was open -> zero writes.
    expect(await runWithState(makeTargetState({ canWrite: false }))).toMatchObject({
      kind: "aborted",
      reason: "unauthorized",
      approvalSaved: false,
    });
    expect(writes).toEqual([]);

    // Device became the current device while native alert was open -> zero writes.
    expect(
      await runWithState(makeTargetState({ targetDevice: { exists: true, current: true } })),
    ).toMatchObject({
      kind: "aborted",
      reason: "current-device",
      approvalSaved: false,
    });
    expect(writes).toEqual([]);

    // Managed policy disabled Connect while 3-button alert was open -> combined aborts with zero writes.
    const managedReason = "Example Corp's policy does not allow CoCode Connect.";
    expect(
      await runWithState(makeTargetState({ managedReason }), "revoke-and-require-approval"),
    ).toMatchObject({
      kind: "aborted",
      reason: "approval-managed",
      approvalSaved: false,
      message: managedReason,
    });
    expect(writes).toEqual([]);

    // Under managed policy with Connect off, authorized revoke-only STILL works.
    expect(await runWithState(makeTargetState({ managedReason }), "revoke")).toEqual({
      kind: "completed",
      approvalSaved: false,
      notice: "Laptop was revoked.",
    });
    expect(writes).toEqual(["revoke:env-a:jkt-1"]);

    // Switch and row policy under managed Connect off: switch and Approve show managed reason,
    // current device hides revoke, and authorized Deny + Revoke remain available.
    const switchState = deriveConnectDeviceApprovalSwitchState({
      connected: true,
      approvalSetting: false,
      canWrite: true,
      managedReason,
      approvalLocked: false,
      managedOrganization: "Example Corp",
      busy: false,
    });
    expect(switchState).toEqual({
      visible: true,
      checked: false,
      disabled: true,
      description: managedReason,
      managedReason,
    });

    const devices: ReadonlyArray<AuthConnectDevice> = [
      {
        proofKeyThumbprint: "jkt-self",
        verificationCode: "SELF-1234",
        approvedAt: DateTime.makeUnsafe(1_000),
        current: true,
        client: { deviceType: "mobile", label: "iPhone 17" },
      },
      {
        proofKeyThumbprint: "jkt-other",
        verificationCode: "OTHR-5678",
        approvedAt: DateTime.makeUnsafe(2_000),
        client: { deviceType: "desktop", label: "MacBook Pro" },
      },
    ];
    const rows = connectDeviceRows({
      pairingLinks: [link("wait-1", 3_000, { verificationCode: "WAIT-9999" })],
      devices,
      canWrite: true,
      managedReason,
    });
    expect(rows).toMatchObject([
      {
        kind: "waiting",
        verificationCode: "WAIT-9999",
        approve: { kind: "managed", reason: managedReason },
        deny: { kind: "available" },
      },
      {
        kind: "trusted",
        verificationCode: "SELF-1234",
        current: true,
        revoke: { kind: "current-device" },
      },
      {
        kind: "trusted",
        verificationCode: "OTHR-5678",
        current: false,
        revoke: { kind: "available" },
      },
    ]);
  });

  it("opens a request again on demand, and never beside the prompt on screen", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string }>((prompt, answer) => {
      shown.push(prompt.pairingLinkId);
      answers.push(answer);
    });
    queue.offer([{ pairingLinkId: "a" }, { pairingLinkId: "b" }, { pairingLinkId: "c" }]);
    queue.open({ pairingLinkId: "a" });
    queue.open({ pairingLinkId: "c" });
    expect(shown).toEqual(["a"]);

    requirePresent(answers.at(-1))("later");
    expect(shown).toEqual(["a"]);
    queue.open({ pairingLinkId: "a" });
    requirePresent(answers.at(-1))("done");
    requirePresent(answers.at(-1))("done");
    requirePresent(answers.at(-1))("done");
    expect(shown).toEqual(["a", "a", "c", "b"]);
  });
});
