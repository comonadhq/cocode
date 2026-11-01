import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  completeConnectCliAuthorization,
  connectCliSignInRedirectUrl,
  submitDeviceDecision,
} from "./connectCliAuth";

const relayUrl = "https://relay.example.test";
const authorizeRequest = { state: "state-1", challenge: "challenge-1", loopbackPort: 34338 };
const session = { accessToken: "access", refreshToken: "refresh", expiresIn: 3600 };

describe("connectCliAuth", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("keeps the sign-in redirect on /connect so the hash request survives", () => {
    const connectUrl =
      "https://code.comonad.co.uk/connect#state=state-1&challenge=challenge-1&port=34338";
    expect(connectCliSignInRedirectUrl(authorizeRequest, connectUrl)).toBe(connectUrl);
  });

  it("exchanges the signed-in session for a loopback callback", async () => {
    vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://rlzaoxidibcvuoizoimh.supabase.co");
    vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_example");
    vi.stubEnv("VITE_COCODE_RELAY_URL", relayUrl);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "loopback-code" })),
    );

    const result = await completeConnectCliAuthorization(authorizeRequest, session);

    expect(result).toEqual({
      ok: true,
      callbackUrl: "http://127.0.0.1:34338/callback?code=loopback-code&state=state-1",
    });
    expect(fetch).toHaveBeenCalledWith(
      `${relayUrl}/cli/oauth/authorize`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it.each([
    ["a reply that is not JSON", () => new Response("<html>", { status: 200 }), "unavailable"],
    [
      "a session the relay cannot verify",
      () => Response.json({ error: "invalid_token" }, { status: 401 }),
      "sign_in",
    ],
  ] as const)("maps %s to its connect authorization failure", async (_case, reply, reason) => {
    vi.stubEnv("VITE_COCODE_RELAY_URL", relayUrl);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply()),
    );

    await expect(completeConnectCliAuthorization(authorizeRequest, session)).resolves.toEqual({
      ok: false,
      reason,
    });
  });

  it.each([
    ["approve", {}],
    ["deny", { deny: true }],
  ] as const)("sends the %s decision with the session to the relay", async (decision, extra) => {
    vi.stubEnv("VITE_COCODE_RELAY_URL", relayUrl);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await submitDeviceDecision("ABCD-EFGH", session, decision);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${relayUrl}/cli/device/approve`);
    expect(JSON.parse(String(init?.body))).toEqual({
      user_code: "ABCD-EFGH",
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3600,
      ...extra,
    });
  });

  it.each([
    ["an accepted decision", relayUrl, () => Response.json({ ok: true }), { ok: true }],
    [
      "an expired or used code",
      relayUrl,
      () => Response.json({ error: "expired_token" }, { status: 400 }),
      { ok: false, reason: "expired" },
    ],
    [
      "a session the relay cannot verify",
      relayUrl,
      () => Response.json({ error: "invalid_token" }, { status: 401 }),
      { ok: false, reason: "sign_in" },
    ],
    [
      "a lost write race",
      relayUrl,
      () => Response.json({ error: "slow_down" }, { status: 400 }),
      { ok: false, reason: "unavailable" },
    ],
    [
      "a relay server error",
      relayUrl,
      () => Response.json({ error: "server_error" }, { status: 500 }),
      { ok: false, reason: "unavailable" },
    ],
    [
      "a network failure",
      relayUrl,
      () => Promise.reject(new TypeError("Failed to fetch")),
      { ok: false, reason: "unavailable" },
    ],
    [
      "a missing relay URL",
      "",
      () => Response.json({ ok: true }),
      { ok: false, reason: "unavailable" },
    ],
    [
      "any other rejection",
      relayUrl,
      () => Response.json({ error: "invalid_request" }, { status: 400 }),
      { ok: false, reason: "not_accepted" },
    ],
  ] as const)("maps %s to its device decision result", async (_case, relay, reply, expected) => {
    vi.stubEnv("VITE_COCODE_RELAY_URL", relay);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply()),
    );

    await expect(submitDeviceDecision("ABCD-EFGH", session, "approve")).resolves.toEqual(expected);
  });
});
