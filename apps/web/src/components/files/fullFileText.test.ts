import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import { downloadText } from "./fullFileText";
import { RENDERED_MAX_LINES } from "./largeTextProtocol";

const encoder = new TextEncoder();

const download = (...chunks: Uint8Array[]) =>
  downloadText("http://localhost/assets/file.ts").pipe(
    Stream.runLast,
    Effect.map(Option.getOrThrow),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk);
              controller.close();
            },
          }),
        ),
      ),
    ),
  );

describe("downloadText", () => {
  it.effect("stops at the first text past the lines the main thread can lay out", () =>
    Effect.gen(function* () {
      const file = yield* download(encoder.encode("\n".repeat(RENDERED_MAX_LINES + 10)));
      expect(file.lines).toBeGreaterThan(RENDERED_MAX_LINES);
    }),
  );
  it.effect(
    "[control:sync-fix-52236] reads legacy text across chunks and preserves valid UTF-8",
    () =>
      Effect.gen(function* () {
        const read = (...chunks: Array<ArrayLike<number>>) =>
          download(...chunks.map((chunk) => Uint8Array.from(chunk)));
        expect((yield* read([0x41, 0xd6], [0xd0, 0xce, 0xc4, 0x0a])).text).toBe("A中文\n");
        expect((yield* read([0xb9, 0xe8, 0xc1], [0xa4, 0xb9, 0xf8, 0xc8, 0xa3])).text).toBe(
          "배정번호",
        );
        const prefix = "a".repeat(1024 * 1024);
        const full = yield* download(
          encoder.encode(prefix),
          Uint8Array.of(0xd6),
          Uint8Array.of(0xd0, 0x0a),
        );
        expect([full.text.slice(prefix.length), full.lines]).toEqual(["中\n", 2]);
        expect((yield* download(encoder.encode("valid � text"))).text).toBe("valid � text");
        expect((yield* read([0x63, 0x61, 0x66, 0xe9, 0x20, 0x78])).text).toBe("caf\uFFFD x");
      }),
  );
});
