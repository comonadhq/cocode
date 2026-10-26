import { describe, expect, it } from "vite-plus/test";

import { requiresSignInGate } from "./signInGate";

describe("hosted sign-in gate", () => {
  it("gates the hosted app and its subdomains", () => {
    expect(requiresSignInGate("code.comonad.co.uk", false)).toBe(true);
    expect(requiresSignInGate("latest.code.comonad.co.uk", false)).toBe(true);
    expect(requiresSignInGate("cocode-web-abc.vercel.app", false)).toBe(true);
  });

  it("leaves the desktop shell and local servers ungated", () => {
    expect(requiresSignInGate("code.comonad.co.uk", true)).toBe(false);
    expect(requiresSignInGate("localhost", false)).toBe(false);
    expect(requiresSignInGate("evilcode.comonad.co.uk", false)).toBe(false);
  });
});
