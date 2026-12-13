import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { HttpServerResponse } from "effect/http";

export function compactHistoryIds(
  params: URLSearchParams,
  acceptEncoding: string | undefined,
): boolean {
  return (
    params.get("compactIds") === "1" &&
    (!acceptEncoding || acceptEncoding.trim().toLowerCase() === "identity")
  );
}
export function matchesIfNoneMatch(value: string | undefined, etag: string | undefined): boolean {
  if (value === undefined) return false;
  if (value.trim() === "*") return true;
  if (!etag) return false;
  const target = etag.replace(/^W\//i, "");
  for (const item of value.matchAll(/(?:^|,)\s*(?:W\/)?("[^"]*")\s*(?=,|$)/gi)) {
    if (item[1] === target) return true;
  }
  return false;
}

export const conditionalBytes = Effect.fn("conditionalBytes")(function* (
  body: Uint8Array,
  options: {
    readonly headers: Readonly<Record<string, string>>;
    readonly ifNoneMatch: string | undefined;
    readonly prefix: string;
    readonly head?: boolean;
  },
) {
  const digest = yield* Digest.Digest;
  const hash = yield* digest.digestHex(Digest.sha256, body);
  const etag = `W/"${options.prefix}-${hash.slice(0, 32)}"`;
  const headers = { ...options.headers, etag, vary: "Accept-Encoding" };
  if (matchesIfNoneMatch(options.ifNoneMatch, etag))
    return HttpServerResponse.empty({ status: 304, headers });
  if (options.head)
    return HttpServerResponse.stream(Stream.empty, { headers, contentLength: body.byteLength });
  return HttpServerResponse.uint8Array(body, { headers });
});
