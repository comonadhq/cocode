const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SIGN_IN_RESEND_COOLDOWN_MS = 30_000;
export const SIGN_IN_SUBTITLE = "We'll email you a one-time code.";

export function isSignInEmailValid(email: string): boolean {
  return EMAIL.test(email.trim());
}

export function normalizeSignInCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function signInResendRemainingMs(
  sentAtMs: number,
  nowMs: number,
  cooldownMs = SIGN_IN_RESEND_COOLDOWN_MS,
): number {
  return Math.max(0, cooldownMs - (nowMs - sentAtMs));
}
