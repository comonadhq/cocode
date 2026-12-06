import { describe, expect, it } from "vite-plus/test";

import {
  approveDeviceCode,
  denyDeviceCode,
  DEVICE_CODE_TTL_MS,
  DEVICE_POLL_INTERVAL_SECONDS,
  deviceVerificationUrls,
  issueDeviceCode,
  issueLoopbackCode,
  pkceS256Challenge,
  pollDeviceCode,
  readAuthCallback,
  redeemLoopbackCode,
  sha256Hex,
  type ApprovedSession,
  type AuthCallback,
} from "./deviceCode.ts";

const NOW = 1_700_000_000_000;
const SESSION: ApprovedSession = {
  userId: "11111111-1111-4111-8111-111111111111",
  accessToken: "access",
  refreshToken: "refresh",
  expiresIn: 3600,
};

describe("device code flow", () => {
  it("polls pending, slows down, then returns tokens once", async () => {
    const issued = await issueDeviceCode(NOW);
    expect(issued.userCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/u);
    expect(issued.record.codeHash).toBe(await sha256Hex(issued.deviceCode));
    expect(issued.record.expiresAtEpochMs).toBe(NOW + DEVICE_CODE_TTL_MS);

    const pending = pollDeviceCode(issued.record, NOW);
    expect(pending.error).toBe("authorization_pending");
    if (pending.error === null) return;

    const early = pollDeviceCode(pending.record, NOW + 1000);
    expect(early.error).toBe("slow_down");
    if (early.error === null) return;
    expect(early.record.pollIntervalSeconds).toBe(DEVICE_POLL_INTERVAL_SECONDS + 5);

    const approved = approveDeviceCode(early.record, SESSION, NOW);
    expect(typeof approved).not.toBe("string");
    if (typeof approved === "string") return;
    const granted = pollDeviceCode(approved, NOW + 20_000);
    expect(granted).toMatchObject({
      error: null,
      accessToken: "access",
      refreshToken: "refresh",
      expiresIn: 3600,
    });
    if (granted.error !== null) return;
    expect(pollDeviceCode(granted.record, NOW + 20_000).error).toBe("expired_token");
  });

  it("expires and denies", async () => {
    const issued = await issueDeviceCode(NOW);
    expect(pollDeviceCode(issued.record, NOW + DEVICE_CODE_TTL_MS).error).toBe("expired_token");
    const denied = denyDeviceCode(issued.record, NOW);
    expect(typeof denied).not.toBe("string");
    if (typeof denied === "string") return;
    expect(pollDeviceCode(denied, NOW).error).toBe("access_denied");
    expect(approveDeviceCode(denied, SESSION, NOW)).toBe("not_pending");
  });

  it("redeems a loopback code only with the matching verifier", async () => {
    const issued = await issueLoopbackCode({
      nowEpochMs: NOW,
      codeChallenge: "not-the-challenge",
      session: SESSION,
    });
    const wrong = await redeemLoopbackCode(issued.record, "verifier", NOW);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.record.status).toBe("approved");

    const verifier = "loopback-verifier";
    const challenge = await pkceS256Challenge(verifier);
    const matching = await issueLoopbackCode({
      nowEpochMs: NOW,
      codeChallenge: challenge,
      session: SESSION,
    });
    const redeemed = await redeemLoopbackCode(matching.record, verifier, NOW);
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    const replay = await redeemLoopbackCode(redeemed.record, verifier, NOW);
    expect(replay.ok).toBe(false);
  });

  it("[control:cli-login-loopback-expiry-unit] clears loopback tokens on expiry while keeping live wrong-verifier codes redeemable", async () => {
    const verifier = "loopback-verifier";
    const challenge = await pkceS256Challenge(verifier);
    const issued = await issueLoopbackCode({
      nowEpochMs: NOW,
      codeChallenge: challenge,
      session: SESSION,
    });

    const wrongLive = await redeemLoopbackCode(issued.record, "wrong-verifier", NOW + 1000);
    expect(wrongLive.ok).toBe(false);
    expect(wrongLive.record.status).toBe("approved");
    expect(wrongLive.record.accessToken).toBe(SESSION.accessToken);
    expect(wrongLive.record.refreshToken).toBe(SESSION.refreshToken);

    const expired = await redeemLoopbackCode(issued.record, verifier, NOW + DEVICE_CODE_TTL_MS);
    expect(expired.ok).toBe(false);
    expect(expired.record.status).toBe("consumed");
    expect(expired.record.accessToken).toBeNull();
    expect(expired.record.refreshToken).toBeNull();
  });

  it("builds the hosted device URL", () => {
    expect(deviceVerificationUrls("https://code.comonad.co.uk", "ABCD-EFGH")).toEqual({
      verificationUri: "https://code.comonad.co.uk/device",
      verificationUriComplete: "https://code.comonad.co.uk/device?code=ABCD-EFGH",
    });
  });

  const DESKTOP_CALLBACK = "cocode://auth/callback";
  const WEB_CALLBACK = "https://code.comonad.co.uk/auth/callback";

  it.each([
    [
      "returns the code on cocode://",
      "cocode://auth/callback?code=abc",
      DESKTOP_CALLBACK,
      { kind: "code", code: "abc" },
    ],
    [
      "returns the code on cocode-dev:// with a trailing slash",
      "cocode-dev://auth/callback/?code=dev",
      "cocode-dev://auth/callback",
      { kind: "code", code: "dev" },
    ],
    [
      "returns the code on the hosted web callback",
      "https://code.comonad.co.uk/auth/callback?code=web",
      WEB_CALLBACK,
      { kind: "code", code: "web" },
    ],
    [
      "names a refused account as not linked, with fixed text",
      "cocode://auth/callback?error=access_denied&error_code=signup_disabled&error_description=Signups+not+allowed+for+this+instance",
      DESKTOP_CALLBACK,
      {
        kind: "error",
        message:
          "This Google account is not linked to a CoCode account. Choose another account and try again.",
      },
    ],
    [
      "reads an error in the hash and never shows its error_description",
      "https://code.comonad.co.uk/auth/callback#error=server_error&error_description=Your+session+expired.+Verify+at+evil.example",
      WEB_CALLBACK,
      { kind: "error", message: "Google sign-in did not finish. Try again." },
    ],
    [
      "ignores a /device user code",
      "https://code.comonad.co.uk/device?code=ABCD-EFGH",
      WEB_CALLBACK,
      null,
    ],
    [
      "ignores a path that only starts with the callback path",
      "cocode://auth/callbacks?code=abc",
      DESKTOP_CALLBACK,
      null,
    ],
    [
      "ignores a provider auth return on another host",
      "cocode-dev://app/auth/callback?code=clerk-code",
      "cocode-dev://auth/callback",
      null,
    ],
    ["ignores another scheme", "cocode-dev://auth/callback?code=dev", DESKTOP_CALLBACK, null],
    ["ignores a launch argument that is not a URL", "--inspect", DESKTOP_CALLBACK, null],
  ] satisfies ReadonlyArray<readonly [string, string, string, AuthCallback | null]>)(
    "readAuthCallback %s",
    (_, value, redirectUri, expected) => {
      expect(readAuthCallback(value, redirectUri)).toEqual(expected);
    },
  );

  it("reads the web callback on Safari 17, where URL.parse is missing", () => {
    const parse = URL.parse;
    Reflect.deleteProperty(URL, "parse");
    try {
      expect(readAuthCallback(`${WEB_CALLBACK}?code=web`, WEB_CALLBACK)).toEqual({
        kind: "code",
        code: "web",
      });
    } finally {
      URL.parse = parse;
    }
  });
});
