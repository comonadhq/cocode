import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { completeConnectCliAuthorization, connectCliSignInRedirectUrl } from "./connectCliAuth";

describe("connectCliAuth", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("keeps the sign-in redirect on /connect so the hash request survives", () => {
    const connectUrl =
      "https://code.comonad.co.uk/connect#state=state-1&challenge=challenge-1&port=34338";
    expect(
      connectCliSignInRedirectUrl(
        { state: "state-1", challenge: "challenge-1", loopbackPort: 34338 },
        connectUrl,
      ),
    ).toBe(connectUrl);
  });

  it("exchanges the signed-in session for a loopback callback", async () => {
    vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://rlzaoxidibcvuoizoimh.supabase.co");
    vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_example");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "loopback-code" })),
    );

    const callback = await completeConnectCliAuthorization(
      { state: "state-1", challenge: "challenge-1", loopbackPort: 34338 },
      { accessToken: "access", refreshToken: "refresh", expiresIn: 3600 },
    );

    expect(callback).toBe("http://127.0.0.1:34338/callback?code=loopback-code&state=state-1");
    expect(fetch).toHaveBeenCalledWith(
      "https://relay.example.test/cli/oauth/authorize",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
