import * as Effect from "effect/Effect";
import { HttpClientRequest } from "effect/http";

export function encodeBrowserTraceRequest(
  request: HttpClientRequest.HttpClientRequest,
  supportsGzip: () => boolean,
) {
  const original = request.body;
  if (original._tag !== "Uint8Array" || typeof CompressionStream === "undefined" || !supportsGzip())
    return Effect.succeed(request);
  return HttpClientRequest.compressBody(request, "gzip").pipe(
    Effect.map((compressed) =>
      compressed.body._tag === "Uint8Array" &&
      compressed.body.body.byteLength < original.body.byteLength &&
      supportsGzip()
        ? compressed
        : request,
    ),
  );
}
