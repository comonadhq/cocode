import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { cloudAvailability, hasCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cloudAvailability", () => {
  it.each([
    { fault: "an insecure relay URL", key: "sb_publishable_example", relay: "http://relay.test" },
    { fault: "no sign-in key", key: "", relay: "https://relay.test" },
  ])("names the build and not the address for $fault", ({ key, relay }) => {
    vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://rlzaoxidibcvuoizoimh.supabase.co");
    vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", key);
    vi.stubEnv("VITE_COCODE_RELAY_URL", relay);
    vi.stubGlobal("window", { location: new URL("http://192.168.1.4:3773") });

    expect([cloudAvailability(), hasCloudPublicConfig()]).toEqual(["not-configured", false]);
  });

  describe("browser origins", () => {
    beforeEach(() => {
      vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://rlzaoxidibcvuoizoimh.supabase.co");
      vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_example");
      vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay.example.test");
    });

    it.each(["https://code.comonad.co.uk", "https://nightly.code.comonad.co.uk"])(
      "enables auth on the hosted host and its subdomains: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect([cloudAvailability(), hasCloudPublicConfig()]).toEqual(["available", true]);
      },
    );

    it.each(["http://localhost:3773", "http://127.0.0.1:5733"])(
      "enables auth on loopback: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect([cloudAvailability(), hasCloudPublicConfig()]).toEqual(["available", true]);
      },
    );

    it.each([
      "https://machine.example.ts.net",
      "http://192.168.1.4:3773",
      "http://code.comonad.co.uk",
      "https://code.comonad.co.uk:3773",
    ])("rejects private and non-canonical hosted origins: %s", (origin) => {
      vi.stubGlobal("window", { location: new URL(origin) });

      expect([cloudAvailability(), hasCloudPublicConfig()]).toEqual([
        "origin-not-supported",
        false,
      ]);
    });

    it.each(["https://notcode.comonad.co.uk", "https://code.comonad.co.uk.evil.test"])(
      "rejects domain lookalikes: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect([cloudAvailability(), hasCloudPublicConfig()]).toEqual([
          "origin-not-supported",
          false,
        ]);
      },
    );

    it("keeps the keys available in the Electron auth shell", () => {
      vi.stubGlobal("window", { location: new URL("file:///app/index.html"), desktopBridge: {} });

      expect([cloudAvailability(), hasCloudPublicConfig()]).toEqual(["available", true]);
    });
  });
});
