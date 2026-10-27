import { describe, expect, it } from "vite-plus/test";

import {
  isSignInEmailValid,
  normalizeSignInCode,
  signInPlaceholderContrast,
  signInResendRemainingMs,
} from "./signInForm";

describe("sign-in form", () => {
  it("accepts a normal email and rejects anything else", () => {
    expect(isSignInEmailValid("you@company.com")).toBe(true);
    expect(isSignInEmailValid("  you@company.com  ")).toBe(true);
    expect(isSignInEmailValid("")).toBe(false);
    expect(isSignInEmailValid("not-an-email")).toBe(false);
    expect(isSignInEmailValid("a@b")).toBe(false);
  });

  it("keeps a 6-digit numeric code", () => {
    expect(normalizeSignInCode("12 34-56")).toBe("123456");
    expect(normalizeSignInCode("123456789")).toBe("123456");
    expect(normalizeSignInCode("ab")).toBe("");
  });

  it("holds resend for 30 seconds", () => {
    expect(signInResendRemainingMs(1_000, 1_000)).toBe(30_000);
    expect(signInResendRemainingMs(1_000, 16_000)).toBe(15_000);
    expect(signInResendRemainingMs(1_000, 31_000)).toBe(0);
  });

  it("keeps the placeholder at 4.5:1 on the field", () => {
    expect(signInPlaceholderContrast()).toBeGreaterThanOrEqual(4.5);
  });
});
