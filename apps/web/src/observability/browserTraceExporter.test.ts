import { expect, it } from "@effect/vitest";
import * as NodeZlib from "node:zlib";
import { HttpClientRequest } from "effect/http";
import * as Effect from "effect/Effect";
import { encodeBrowserTraceRequest } from "./browserTraceExporter";

it.effect(
  "[control:sync-fix-50503-client] keeps the original trace bytes across peer changes",
  () =>
    Effect.gen(function* () {
      const body = JSON.stringify({
        resourceSpans: Array.from({ length: 40 }, (_, i) => ({
          name: "chat.update",
          spanId: String(i),
        })),
      });
      const request = HttpClientRequest.post(
        "https://backend.example/api/observability/v1/traces",
      ).pipe(HttpClientRequest.bodyText(body, "application/json"));
      expect(yield* encodeBrowserTraceRequest(request, () => false)).toBe(request);
      let reads = 0;
      expect(yield* encodeBrowserTraceRequest(request, () => ++reads === 1)).toBe(request);
      const compressed = yield* encodeBrowserTraceRequest(request, () => true);
      expect(compressed.headers["content-encoding"]).toBe("gzip");
      if (compressed.body._tag !== "Uint8Array") throw new Error("Expected OTLP bytes");
      expect(NodeZlib.gunzipSync(compressed.body.body).toString("utf8")).toBe(body);
      expect(compressed.body.body.byteLength).toBeLessThan(Buffer.byteLength(body));
      const small = HttpClientRequest.post("https://backend.example").pipe(
        HttpClientRequest.bodyText("{}", "application/json"),
      );
      expect(yield* encodeBrowserTraceRequest(small, () => true)).toBe(small);
    }),
);
