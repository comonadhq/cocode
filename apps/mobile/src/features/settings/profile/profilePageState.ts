import type { SignOutReach, SignOutResult } from "@cocode/client-runtime/google-sign-in";
import type { ProfileSources } from "@cocode/client-runtime/relay";
import { useEffect, useState, useSyncExternalStore } from "react";

export function isPageVisible(focused: boolean, tab: { readonly active: boolean } | null): boolean {
  return focused && (tab?.active ?? true);
}

export interface PhoneRegistration {
  readonly getStatus: () => NonNullable<ProfileSources["thisPhone"]>["status"];
  readonly subscribe: (listener: () => void) => () => void;
  readonly send: () => Promise<"accepted" | "refused">;
  readonly readPhones: () => void;
}

export function useRegistrationStatus(registration: PhoneRegistration) {
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- reads the phone list again when the relay registers this phone while the page is open
  useEffect(() => {
    let last = registration.getStatus();
    return registration.subscribe(() => {
      const next = registration.getStatus();
      if (next === "registered" && last !== "registered") registration.readPhones();
      last = next;
    });
  }, [registration]);
  return useSyncExternalStore(
    registration.subscribe,
    registration.getStatus,
    registration.getStatus,
  );
}

export function useRegisterAgain(registration: PhoneRegistration) {
  const [attempt, setAttempt] = useState<"idle" | "running" | "failed">("idle");
  const registerAgain = async () => {
    const statusStaysRegistered = registration.getStatus() === "registered";
    setAttempt("running");
    const answer = await registration.send();
    if (answer === "accepted" && statusStaysRegistered) registration.readPhones();
    setAttempt(answer === "accepted" ? "idle" : "failed");
  };
  return { attempt, registerAgain };
}

type SignOutStep =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly reach: SignOutReach }
  | { readonly kind: "settled"; readonly reach: SignOutReach; readonly result: SignOutResult };

export function useSignOut(ports: {
  readonly confirm: (reach: SignOutReach, onConfirm: () => void) => void;
  readonly signOut: (reach: SignOutReach) => Promise<SignOutResult>;
}) {
  const [step, setStep] = useState<SignOutStep>({ kind: "idle" });
  const run = async (reach: SignOutReach) => {
    setStep({ kind: "running", reach });
    const result = await ports.signOut(reach);
    setStep({ kind: "settled", reach, result });
  };
  return {
    step,
    ask: (reach: SignOutReach) => ports.confirm(reach, () => void run(reach)),
  };
}
