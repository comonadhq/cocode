import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { listMcpClientsMirror } from "./mcpClientsMirror.ts";
import * as RpcHttp from "../rpc/http.ts";

const SNAPSHOT = {
  environments: [
    {
      environmentId: "laptop",
      receivedAt: "2026-10-31T09:00:00.000Z",
      clients: [
        {
          sessionId: "codex-oauth",
          label: "Codex",
          credential: "oauth",
          access: "auto",
          redirectHost: "127.0.0.1",
          issuedAt: "2026-10-01T00:00:00.000Z",
          expiresAt: "2026-12-30T00:00:00.000Z",
          lastUsedAt: null,
        },
      ],
    },
  ],
};

function recordingFetch() {
  const requests: Array<{ readonly url: string; readonly authorization: string | null }> = [];
  const fetchFn = ((input, init) => {
    requests.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return Promise.resolve(Response.json(SNAPSHOT));
  }) satisfies typeof globalThis.fetch;
  return { requests, layer: RpcHttp.layerRemoteHttpClient(fetchFn) };
}

describe("listMcpClientsMirror", () => {
  it.effect("reads the snapshots of linked environments with the account bearer", () => {
    const fetch = recordingFetch();
    return Effect.gen(function* () {
      const environments = yield* listMcpClientsMirror({
        relayUrl: "https://relay.example.test",
        clerkToken: "supabase-token",
      });

      expect(fetch.requests).toEqual([
        {
          url: "https://relay.example.test/v1/client/mcp-clients",
          authorization: "Bearer supabase-token",
        },
      ]);
      expect(environments).toEqual([
        {
          environmentId: "laptop",
          receivedAt: DateTime.makeUnsafe("2026-10-31T09:00:00.000Z"),
          clients: [
            {
              sessionId: "codex-oauth",
              label: "Codex",
              credential: "oauth",
              access: "auto",
              redirectHost: "127.0.0.1",
              issuedAt: DateTime.makeUnsafe("2026-10-01T00:00:00.000Z"),
              expiresAt: DateTime.makeUnsafe("2026-12-30T00:00:00.000Z"),
              lastUsedAt: null,
            },
          ],
        },
      ]);
    }).pipe(Effect.provide(fetch.layer));
  });

  it.effect("refuses a relay URL that is not https before it sends the bearer", () => {
    const fetch = recordingFetch();
    return Effect.gen(function* () {
      const error = yield* listMcpClientsMirror({
        relayUrl: "http://relay.example.test",
        clerkToken: "supabase-token",
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "ManagedRelayUrlInvalidError",
        relayUrl: "http://relay.example.test",
      });
      expect(fetch.requests).toEqual([]);
    }).pipe(Effect.provide(fetch.layer));
  });
});
