import { describe, expect, it, vi } from "vite-plus/test";

import { resolveCloudPublicConfig } from "./publicConfig";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {},
    },
  },
}));

describe("resolveCloudPublicConfig", () => {
  it("rejects an insecure relay URL", () => {
    expect(
      resolveCloudPublicConfig({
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
      observability: {
        tracesUrl: null,
        tracesDataset: null,
        tracesToken: null,
      },
    });
  });
});
