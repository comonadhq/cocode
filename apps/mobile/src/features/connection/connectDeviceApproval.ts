import type { AuthClientMetadata, AuthPairingLink } from "@cocode/contracts/auth";
import { type M, mSource, msg } from "gt-react-native";

export interface ConnectDeviceApprovalPrompt {
  readonly pairingLinkId: string;
  readonly title: string;
  readonly message: string;
  readonly approvable: boolean;
}

export function describeConnectDevice(
  device: AuthClientMetadata | undefined,
  m: M = mSource,
): string {
  const { label, browser, os } = device ?? {};
  if (label) return label;
  if (browser && os) return m(msg`${{ browser }} on ${{ os }}`);
  return browser ?? os ?? m(msg("A new device"));
}

/** Requests waiting on approval that have not been shown yet, oldest first. */
export function connectDeviceApprovalPrompts(
  input: {
    readonly environmentLabel: string;
    readonly pairingLinks: ReadonlyArray<AuthPairingLink>;
    readonly shownIds: ReadonlySet<string>;
    readonly managedReason?: string | undefined;
  },
  m: M = mSource,
): ReadonlyArray<ConnectDeviceApprovalPrompt> {
  const waiting = input.pairingLinks.flatMap((link) =>
    link.connectDeviceRequest !== undefined && !input.shownIds.has(link.id)
      ? [{ link, ...link.connectDeviceRequest }]
      : [],
  );
  return [...waiting]
    .sort(
      (left, right) =>
        left.link.createdAt.epochMilliseconds - right.link.createdAt.epochMilliseconds,
    )
    .map(({ link, verificationCode, client: device }) => {
      const deviceName = describeConnectDevice(device, m);
      return input.managedReason === undefined
        ? {
            pairingLinkId: link.id,
            title: m(msg("Approve this device?")),
            message: m(
              msg`${{ device: deviceName }} wants to connect to ${{ environment: input.environmentLabel }} through ${{ product: "CoCode Connect" }}. It shows code ${{ code: verificationCode }}. Approve it only if that code matches.`,
            ),
            approvable: true,
          }
        : {
            pairingLinkId: link.id,
            title: m(msg("A device is waiting")),
            message: m(
              msg`${{ device: deviceName }} wants to connect to ${{ environment: input.environmentLabel }} through ${{ product: "CoCode Connect" }}. ${{ reason: input.managedReason }}`,
            ),
            approvable: false,
          };
    });
}

type ApprovalPromptOutcome = "done" | "retry" | "later";

/** Shows one prompt at a time. "retry" shows it again first, and "later" waits for the next offer. */
export function createApprovalPromptQueue<P extends { readonly pairingLinkId: string }>(
  present: (prompt: P, answer: (outcome: ApprovalPromptOutcome) => void) => void,
) {
  const known = new Set<string>();
  const knownIds: ReadonlySet<string> = known;
  const waiting: P[] = [];
  let showing: { prompt: P; dropped: boolean } | null = null;
  const next = () => {
    if (showing) return;
    const prompt = waiting.shift();
    if (prompt === undefined) return;
    const current = { prompt, dropped: false };
    showing = current;
    let answered = false;
    present(prompt, (outcome) => {
      if (answered) return;
      answered = true;
      showing = null;
      if (outcome !== "done" && !current.dropped) waiting.unshift(current.prompt);
      if (outcome !== "later") next();
    });
  };
  return {
    known: knownIds,
    drop(matches: (prompt: P) => boolean) {
      if (showing && matches(showing.prompt)) {
        showing.dropped = true;
        known.delete(showing.prompt.pairingLinkId);
      }
      for (let index = waiting.length - 1; index >= 0; index--) {
        const prompt = waiting[index];
        if (prompt === undefined || !matches(prompt)) continue;
        waiting.splice(index, 1);
        known.delete(prompt.pairingLinkId);
      }
    },
    /** Shows a prompt the user asked for: now, or right after the one on screen. */
    open(prompt: P) {
      if (showing?.prompt.pairingLinkId === prompt.pairingLinkId) return;
      const index = waiting.findIndex((entry) => entry.pairingLinkId === prompt.pairingLinkId);
      if (index >= 0) waiting.splice(index, 1);
      known.add(prompt.pairingLinkId);
      waiting.unshift(prompt);
      next();
    },
    offer(prompts: ReadonlyArray<P>) {
      for (const prompt of prompts) {
        if (known.has(prompt.pairingLinkId)) continue;
        known.add(prompt.pairingLinkId);
        // A dropped prompt stays on screen because iOS cannot close an alert.
        if (showing?.dropped && showing.prompt.pairingLinkId === prompt.pairingLinkId) {
          showing.prompt = prompt;
          showing.dropped = false;
          continue;
        }
        waiting.push(prompt);
      }
      next();
    },
  };
}
