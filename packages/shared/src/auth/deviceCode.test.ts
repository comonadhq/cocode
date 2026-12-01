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
  readAuthCallbackCode,
  redeemLoopbackCode,
  sha256Hex,
  type ApprovedSession,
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

  it("builds the hosted device URL and reads desktop callbacks", () => {
    expect(deviceVerificationUrls("https://code.comonad.co.uk", "ABCD-EFGH")).toEqual({
      verificationUri: "https://code.comonad.co.uk/device",
      verificationUriComplete: "https://code.comonad.co.uk/device?code=ABCD-EFGH",
    });
    expect(readAuthCallbackCode("cocode://auth/callback?code=abc")).toBe("abc");
    expect(readAuthCallbackCode("cocode-dev://auth/callback?code=dev")).toBe("dev");
    expect(readAuthCallbackCode("https://code.comonad.co.uk/auth/callback?code=no")).toBeNull();
  });
});
