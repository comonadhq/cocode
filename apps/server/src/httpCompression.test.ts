import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import { expect, it } from "@effect/vitest";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerResponse } from "effect/http";
import * as NodeZlib from "node:zlib";
import { eventStreamResponse } from "./eventStreamResponse.ts";
import { layerHttpCompression } from "./http.ts";

it("[control:sync-fix-48474-compression] respects encoding quality, size and streaming event boundaries", async () => {
  const payload = "payload ".repeat(128);
  const app = Layer.mergeAll(
    HttpRouter.add("GET", "/body", HttpServerResponse.text(payload)),
    HttpRouter.add("GET", "/small", HttpServerResponse.text("x".repeat(511))),
    HttpRouter.add("GET", "/edge", HttpServerResponse.text("x".repeat(512))),
    HttpRouter.add(
      "GET",
      "/events",
      eventStreamResponse(Stream.make("first", "second"), (line) => Effect.succeed(line)),
    ),
    layerHttpCompression,
  ).pipe(Layer.provideMerge(NodeHttpPlatform.layer));
  const { handler, dispose } = HttpRouter.toWebHandler(app, { disableLogger: true });
  const get = (path: string, accept: string) =>
    handler(
      new Request("https://example.test/" + path, { headers: { "accept-encoding": accept } }),
    );
  try {
    const prefer = "zstd, br;q=0.9, gzip;q=0.8";
    for (const [accept, expected] of new Map([
      [prefer, "zstd"],
      ["zstd, br, gzip", "br"],
      ["br, zstd;q=0, gzip;q=0", "br"],
      ["zstd", "zstd"],
      ["gzip;q=0.3, identity;q=0.8", null],
      ["gzip;q=0.6, *;q=0.4", "gzip"],
      ["zstd;q=0.2, br;q=0.3, gzip;q=0.9", "gzip"],
      ["zstd;q=0,br", "br"],
      ["gzip", "gzip"],
      ["gzip;q=0,br;q=0,zstd;q=0", null],
      ["identity", null],
    ])) {
      const res = await get("body", accept);
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(res.headers.get("content-encoding")).toBe(expected);
      const decoded =
        expected === "zstd"
          ? NodeZlib.zstdDecompressSync(bytes)
          : expected === "br"
            ? NodeZlib.brotliDecompressSync(bytes)
            : expected === "gzip"
              ? NodeZlib.gunzipSync(bytes)
              : bytes;
      expect(decoded.toString()).toBe(payload);
    }
    expect((await get("small", prefer)).headers.get("content-encoding")).toBeNull();
    const edge = await get("edge", prefer);
    expect(NodeZlib.zstdDecompressSync(Buffer.from(await edge.arrayBuffer())).length).toBe(512);
    const events = await get("events", prefer);
    expect(events.headers.get("content-encoding")).toBeNull();
    expect(events.headers.get("cache-control")).toBe("no-store, no-transform");
    const text = await events.text();
    expect(text.split("\n").filter((line) => line.startsWith("data: "))).toEqual([
      "data: first",
      "data: second",
    ]);
  } finally {
    await dispose();
  }
});
