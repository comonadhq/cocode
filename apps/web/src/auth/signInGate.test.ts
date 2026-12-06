import { describe, expect, it } from "vite-plus/test";

import { canStartGoogleSignIn, requiresSignInGate } from "./signInGate";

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

describe("Google sign-in origin rule", () => {
  it.each([
    { name: "the desktop shell", hostname: "app", desktopShell: true, expected: true },
    { name: "the hosted app", hostname: "code.comonad.co.uk", desktopShell: false, expected: true },
    {
      name: "the latest channel",
      hostname: "latest.code.comonad.co.uk",
      desktopShell: false,
      expected: true,
    },
    {
      name: "a one-label tunnel host",
      hostname: "prod-a1.code.comonad.co.uk",
      desktopShell: false,
      expected: true,
    },
    { name: "localhost", hostname: "localhost", desktopShell: false, expected: true },
    { name: "127.0.0.1", hostname: "127.0.0.1", desktopShell: false, expected: true },
    { name: "a LAN address", hostname: "192.168.1.20", desktopShell: false, expected: false },
    {
      name: "a Tailscale host",
      hostname: "my-mac.tail1234.ts.net",
      desktopShell: false,
      expected: false,
    },
    {
      name: "a Vercel preview",
      hostname: "cocode-web-abc.vercel.app",
      desktopShell: false,
      expected: false,
    },
    {
      name: "a nested label under the hosted domain",
      hostname: "a.b.code.comonad.co.uk",
      desktopShell: false,
      expected: false,
    },
    {
      name: "another host that ends in the brand name",
      hostname: "evilcode.comonad.co.uk",
      desktopShell: false,
      expected: false,
    },
  ])("$name → $expected", ({ hostname, desktopShell, expected }) => {
    expect(canStartGoogleSignIn(hostname, desktopShell)).toBe(expected);
  });
});
