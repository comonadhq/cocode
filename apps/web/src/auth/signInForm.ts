const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const SIGN_IN_RESEND_COOLDOWN_MS = 30_000;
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

/** Placeholder #a3a3a3 on the #0a0a0a field. */
export function signInPlaceholderContrast(): number {
  return contrast("#a3a3a3", "#0a0a0a");
}

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrast(foreground: string, background: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((start) =>
      channelLuminance(Number.parseInt(hex.slice(start, start + 2), 16)),
    ) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const lighter = Math.max(lum(foreground), lum(background));
  const darker = Math.min(lum(foreground), lum(background));
  return (lighter + 0.05) / (darker + 0.05);
}
