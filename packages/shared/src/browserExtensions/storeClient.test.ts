import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { downloadChromeWebStoreCrx, isAllowedChromeWebStoreDownloadUrl } from "./storeClient.ts";

const VALID_ID = "cjpalhdlnbpafiamejdnhcphjbkeiagm";

describe("Chrome Web Store client", () => {
  it.each([
    ["clients2.google.com", "https://clients2.google.com/service/update2/crx", true],
    ["googleusercontent subdomain", "https://clients2.googleusercontent.com/crx/blobs/abc", true],
    ["gvt1 subdomain", "https://r2.gvt1.com/edgedl/chromewebstore/abc.crx", true],
    ["non-https rejected", "http://clients2.google.com/service/update2/crx", false],
    ["disallowed host rejected", "https://evil.example.com/crx", false],
    ["lookalike suffix rejected", "https://evil-gvt1.com/crx", false],
    ["userinfo rejected", "https://user:pass@clients2.google.com/crx", false],
  ])("isAllowedChromeWebStoreDownloadUrl validates %s", (_label, url, expected) => {
    expect(isAllowedChromeWebStoreDownloadUrl(url)).toBe(expected);
  });

  it.effect("follows allowlisted HTTPS redirects and blocks off-host or oversized responses", () =>
    Effect.gen(function* () {
      const body = Buffer.from("Cr24mock-payload", "utf8");
      const calls: string[] = [];
      const okFetch = (async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://clients2.googleusercontent.com/crx/blobs/123" },
          });
        }
        return new Response(body, {
          status: 200,
          headers: { "content-length": String(body.byteLength) },
        });
      }) as typeof fetch;

      const downloaded = yield* downloadChromeWebStoreCrx({
        storeInput: `https://chromewebstore.google.com/detail/sample/${VALID_ID}`,
        chromeVersion: "158.0.8127.88",
        fetchImpl: okFetch,
      });
      expect(downloaded.extensionId).toBe(VALID_ID);
      expect(downloaded.bytes.equals(body)).toBe(true);
      expect(calls).toHaveLength(2);

      const evilRedirectFetch = (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example.com/malicious.crx" },
        })) as unknown as typeof fetch;
      const blocked = yield* downloadChromeWebStoreCrx({
        storeInput: VALID_ID,
        chromeVersion: "158.0.8127.88",
        fetchImpl: evilRedirectFetch,
      }).pipe(Effect.flip);
      expect(blocked.reason).toBe("store-download-failed");

      const notFoundFetch = (async () =>
        new Response(null, { status: 204 })) as unknown as typeof fetch;
      const missing = yield* downloadChromeWebStoreCrx({
        storeInput: VALID_ID,
        chromeVersion: "158.0.8127.88",
        fetchImpl: notFoundFetch,
      }).pipe(Effect.flip);
      expect(missing.reason).toBe("not-found");

      const bigFetch = (async () =>
        new Response(Buffer.alloc(64), { status: 200 })) as unknown as typeof fetch;
      const oversized = yield* downloadChromeWebStoreCrx({
        storeInput: VALID_ID,
        chromeVersion: "158.0.8127.88",
        fetchImpl: bigFetch,
        maxBytes: 16,
      }).pipe(Effect.flip);
      expect(oversized.reason).toBe("unsafe-archive");

      let receivedSignal: AbortSignal | undefined;
      let cancelledRedirectBody = false;
      const signalFetch = (async (_url: string, init?: RequestInit) => {
        receivedSignal = init?.signal ?? undefined;
        const body = new ReadableStream({
          cancel() {
            cancelledRedirectBody = true;
          },
        });
        return new Response(body, {
          status: 302,
          headers: { location: "https://evil.example.com/pkg.crx?secret=topsecret" },
        });
      }) as unknown as typeof fetch;
      const blockedWithSecret = yield* downloadChromeWebStoreCrx({
        storeInput: VALID_ID,
        chromeVersion: "158.0.8127.88",
        fetchImpl: signalFetch,
      }).pipe(Effect.flip);
      expect(receivedSignal).toBeDefined();
      expect(cancelledRedirectBody).toBe(true);
      expect(blockedWithSecret.reason).toBe("store-download-failed");
      expect(blockedWithSecret.detail).not.toContain("topsecret");
    }),
  );
});
