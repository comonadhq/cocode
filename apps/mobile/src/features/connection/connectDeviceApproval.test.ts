import type { AuthPairingLink } from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { connectDeviceApprovalPrompts, createApprovalPromptQueue } from "./connectDeviceApproval";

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
