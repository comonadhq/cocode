import {
  BROWSER_EXTENSION_MAX_ARCHIVE_BYTES,
  BrowserExtensionError,
  parseChromeWebStoreInput,
} from "@cocode/contracts/browserExtension";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const isBrowserExtensionError = Schema.is(BrowserExtensionError);

const MAX_STORE_REDIRECTS = 5;

const ALLOWED_STORE_EXACT_HOSTS = new Set([
  "clients2.google.com",
  "clients2.googleusercontent.com",
  "dl.google.com",
]);

const ALLOWED_STORE_HOST_SUFFIXES = [".googleusercontent.com", ".gvt1.com"] as const;

export function isAllowedChromeWebStoreDownloadUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.port !== "" && parsed.port !== "443") return false;
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_STORE_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_STORE_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
}

function buildChromeWebStoreDownloadUrl(extensionId: string, chromeVersion: string): string {
  const version = /^\d+\.\d+\.\d+\.\d+$/.test(chromeVersion) ? chromeVersion : "158.0.0.0";
  const xParam = `id=${extensionId}&installsource=ondemand&uc`;
  const params = new URLSearchParams({
    response: "redirect",
    acceptformat: "crx3",
    prodversion: version,
    x: xParam,
  });
  return `https://clients2.google.com/service/update2/crx?${params.toString()}`;
}

export interface DownloadStoreCrxInput {
  readonly storeInput: string;
  readonly chromeVersion: string;
  readonly fetchImpl?: typeof fetch;
  readonly maxBytes?: number;
}

const STORE_DOWNLOAD_TIMEOUT_MS = 30_000;

function safeUrlHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host || "unknown host";
  } catch {
    return "invalid URL";
  }
}

export const downloadChromeWebStoreCrx = Effect.fn("browserExtensions.downloadStoreCrx")(function* (
  input: DownloadStoreCrxInput,
) {
  const parsed = parseChromeWebStoreInput(input.storeInput);
  if (parsed === null) {
    return yield* new BrowserExtensionError({
      reason: "invalid-source",
      detail: "Enter a 32-character Chrome extension ID or a Chrome Web Store detail URL.",
    });
  }
  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const maxBytes = input.maxBytes ?? BROWSER_EXTENSION_MAX_ARCHIVE_BYTES;
  let currentUrl = buildChromeWebStoreDownloadUrl(parsed.extensionId, input.chromeVersion);

  const bytes = yield* Effect.tryPromise({
    try: async (fiberSignal) => {
      const requestSignal = AbortSignal.any([
        fiberSignal,
        AbortSignal.timeout(STORE_DOWNLOAD_TIMEOUT_MS),
      ]);
      for (let hops = 0; hops <= MAX_STORE_REDIRECTS; hops += 1) {
        if (!isAllowedChromeWebStoreDownloadUrl(currentUrl)) {
          throw new BrowserExtensionError({
            reason: "store-download-failed",
            detail: `Blocked Chrome Web Store redirect to disallowed host: ${safeUrlHost(currentUrl)}`,
          });
        }
        const response = await fetchFn(currentUrl, { redirect: "manual", signal: requestSignal });
        if (
          response.status === 301 ||
          response.status === 302 ||
          response.status === 303 ||
          response.status === 307 ||
          response.status === 308
        ) {
          const location = response.headers.get("location");
          await response.body?.cancel().catch(() => undefined);
          if (!location) {
            throw new BrowserExtensionError({
              reason: "store-download-failed",
              detail: "Chrome Web Store returned a redirect without a destination.",
            });
          }
          if (hops === MAX_STORE_REDIRECTS) {
            throw new BrowserExtensionError({
              reason: "store-download-failed",
              detail: "Chrome Web Store download exceeded the redirect limit.",
            });
          }
          currentUrl = new URL(location, currentUrl).href;
          continue;
        }
        if (response.status === 204 || response.status === 404) {
          await response.body?.cancel().catch(() => undefined);
          throw new BrowserExtensionError({
            reason: "not-found",
            detail: `Chrome Web Store extension ${parsed.extensionId} was not found or is unavailable for this Chrome version.`,
          });
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new BrowserExtensionError({
            reason: "store-download-failed",
            detail: `Chrome Web Store returned HTTP ${response.status}.`,
          });
        }
        const declaredLength = response.headers.get("content-length");
        if (declaredLength !== null && Number(declaredLength) > maxBytes) {
          await response.body?.cancel().catch(() => undefined);
          throw new BrowserExtensionError({
            reason: "unsafe-archive",
            detail: "Extension package exceeds the 25 MB download limit.",
          });
        }
        if (!response.body) {
          const arrayBuffer = await response.arrayBuffer();
          if (arrayBuffer.byteLength > maxBytes) {
            throw new BrowserExtensionError({
              reason: "unsafe-archive",
              detail: "Extension package exceeds the 25 MB download limit.",
            });
          }
          return Buffer.from(arrayBuffer);
        }
        const chunks: Buffer[] = [];
        let total = 0;
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => undefined);
              throw new BrowserExtensionError({
                reason: "unsafe-archive",
                detail: "Extension package exceeds the 25 MB download limit.",
              });
            }
            chunks.push(Buffer.from(value));
          }
        } catch (cause) {
          await reader.cancel().catch(() => undefined);
          throw cause;
        } finally {
          reader.releaseLock();
        }
        return Buffer.concat(chunks, total);
      }
      throw new BrowserExtensionError({
        reason: "store-download-failed",
        detail: "Chrome Web Store download did not complete.",
      });
    },
    catch: (cause) =>
      isBrowserExtensionError(cause)
        ? cause
        : new BrowserExtensionError({
            reason: "store-download-failed",
            detail: "Could not download extension package from Chrome Web Store.",
            cause,
          }),
  });

  return { extensionId: parsed.extensionId, bytes };
});
