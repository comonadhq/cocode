import { describe, expect, it } from "vite-plus/test";

import { resolveCloudPublicConfigFromExtra } from "./publicConfig.logic";

describe("resolveCloudPublicConfig", () => {
  it("rejects an insecure relay URL", () => {
    expect(
      resolveCloudPublicConfigFromExtra({
        supabase: {
          url: "https://example.supabase.co/auth/v1",
          publishableKey: "sb_publishable_example",
        },
        relay: { url: "http://relay.example.test" },
      }),
    ).toEqual({
      supabase: {
        url: "https://example.supabase.co",
        publishableKey: "sb_publishable_example",
      },
      relay: {
        url: null,
      },
    });
  });
});
