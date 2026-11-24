import { assert, describe, it } from "@effect/vitest";

import {
  resolvePreservedCloudOrigins,
  stripDesktopOriginHeaders,
  type MainWindowRequestHeaderPolicy,
} from "./RemoteRequestHeaders.ts";

const packagedPolicy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "cocode://app",
  mainWebContentsId: 42,
  preservedOrigins: [
    "https://rlzaoxidibcvuoizoimh.supabase.co",
    "https://relay.code.comonad.co.uk",
  ],
  isDevelopment: false,
};

const devPolicy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "cocode-dev://app",
  mainWebContentsId: 42,
  preservedOrigins: [
    "https://rlzaoxidibcvuoizoimh.supabase.co",
    "https://relay.code.comonad.co.uk",
  ],
  devServerOrigin: "http://devbox.internal:5733",
  isDevelopment: true,
};

describe("RemoteRequestHeaders", () => {
  it.each([
    "https://remote.example.com/.well-known/cocode/environment",
    "http://127.0.0.1:8080/api/auth/bootstrap",
    "ws://127.0.0.1:8080/ws?ticket=abc",
    "wss://remote.example.com/ws?ticket=abc",
  ])("strips Origin and Sec-Fetch-* on outbound main-window %s requests", (url) => {
    const headers = stripDesktopOriginHeaders(packagedPolicy, {
      url,
      webContentsId: 42,
      frame: { parent: null },
      requestHeaders: {
        Origin: "cocode://app",
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
        "sec-fetch-user": "?1",
        Authorization: "Bearer secret",
        DPoP: "proof-jwt",
      },
    });

    assert.deepEqual(headers, {
      Authorization: "Bearer secret",
      DPoP: "proof-jwt",
    });
  });

  it("strips lowercase origin headers and allows null frames (WebSocket upgrades and workers)", () => {
    const headers = stripDesktopOriginHeaders(packagedPolicy, {
      url: "wss://remote.example.com/ws",
      webContentsId: 42,
      frame: null,
      requestHeaders: {
        origin: "cocode://app",
        "Sec-Fetch-Site": "cross-site",
        Upgrade: "websocket",
      },
    });

    assert.deepEqual(headers, {
      Upgrade: "websocket",
    });
  });

  it("preserves headers for exact configured Supabase and Relay origins, while stripping other schemes, ports, or hosts", () => {
    for (const url of [
      "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/token?grant_type=refresh_token",
      "https://RLZAOXIDIBCVUOIZOIMH.SUPABASE.CO./auth/v1/settings",
      "wss://rlzaoxidibcvuoizoimh.supabase.co/realtime/v1/websocket",
      "https://relay.code.comonad.co.uk/api/v1/environments",
    ]) {
      const headers = stripDesktopOriginHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "cocode://app",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
        },
      });
      assert.isUndefined(headers);
    }

    for (const url of [
      "http://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/token",
      "https://rlzaoxidibcvuoizoimh.supabase.co:8443/auth/v1/token",
      "https://other.supabase.co/auth/v1/token",
    ]) {
      assert.deepEqual(
        stripDesktopOriginHeaders(packagedPolicy, {
          url,
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: {
            Origin: "cocode://app",
            "Sec-Fetch-Site": "cross-site",
            apikey: "sb_publishable_test",
          },
        }),
        { apikey: "sb_publishable_test" },
      );
    }
  });

  it("resolves preserved cloud origins from configured HTTPS URLs and defaults to the production Supabase origin", () => {
    assert.deepEqual(
      resolvePreservedCloudOrigins({
        supabaseUrl: "https://custom.supabase.co/auth/v1",
        relayUrl: "https://relay.example.test/path",
      }),
      ["https://custom.supabase.co", "https://relay.example.test"],
    );
    assert.deepEqual(
      resolvePreservedCloudOrigins({
        supabaseUrl: undefined,
        relayUrl: "http://insecure.example.test",
      }),
      ["https://rlzaoxidibcvuoizoimh.supabase.co"],
    );
  });

  it("preserves headers for dev loopback and exact devServerOrigin, while stripping other ports and remote hosts", () => {
    for (const url of [
      "http://localhost:3773/api/health",
      "http://app.localhost:3773/api/health",
      "http://127.0.0.1:3773/api/health",
      "http://[::1]:3773/api/health",
      "ws://127.0.0.1:3773/ws",
      "http://devbox.internal:5733/api/health",
      "ws://devbox.internal:5733/ws",
    ]) {
      assert.isUndefined(
        stripDesktopOriginHeaders(devPolicy, {
          url,
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: {
            Origin: "cocode-dev://app",
            "Sec-Fetch-Site": "cross-site",
          },
        }),
      );
    }

    for (const url of [
      "http://devbox.internal:8080/api/auth/bootstrap",
      "https://remote.example.com/api/auth/bootstrap",
    ]) {
      assert.deepEqual(
        stripDesktopOriginHeaders(devPolicy, {
          url,
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: {
            Origin: "cocode-dev://app",
            "Sec-Fetch-Site": "cross-site",
            "Content-Type": "application/json",
          },
        }),
        { "Content-Type": "application/json" },
      );
    }
  });

  it("never touches sandboxed iframes (Origin: null), subframes, or other webContents", () => {
    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "null",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: {} },
        requestHeaders: {
          Origin: "cocode://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 99,
        frame: { parent: null },
        requestHeaders: {
          Origin: "cocode://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: undefined,
        frame: null,
        requestHeaders: {
          Origin: "cocode://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );
  });
});
