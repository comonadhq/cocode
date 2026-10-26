import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { hasCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hasCloudPublicConfig", () => {
  it("rejects an insecure relay URL", () => {
    vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://rlzaoxidibcvuoizoimh.supabase.co");
    vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_example");
    vi.stubEnv("VITE_COCODE_RELAY_URL", "http://relay.example.test");

    expect(hasCloudPublicConfig()).toBe(false);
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

        expect(hasCloudPublicConfig()).toBe(true);
      },
    );

    it.each(["http://localhost:3773", "http://127.0.0.1:5733"])(
      "enables auth on loopback: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect(hasCloudPublicConfig()).toBe(true);
      },
    );

    it.each([
      "https://machine.example.ts.net",
      "http://code.comonad.co.uk",
      "https://code.comonad.co.uk:3773",
    ])("rejects private and non-canonical hosted origins: %s", (origin) => {
      vi.stubGlobal("window", { location: new URL(origin) });

      expect(hasCloudPublicConfig()).toBe(false);
    });

    it.each(["https://notcode.comonad.co.uk", "https://code.comonad.co.uk.evil.test"])(
      "rejects domain lookalikes: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect(hasCloudPublicConfig()).toBe(false);
      },
    );

    it("keeps the keys available in the Electron auth shell", () => {
      vi.stubGlobal("window", { location: new URL("file:///app/index.html"), desktopBridge: {} });

      expect(hasCloudPublicConfig()).toBe(true);
    });
  });
});
