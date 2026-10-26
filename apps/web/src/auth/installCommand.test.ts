import { describe, expect, it } from "vite-plus/test";

import { installCommand } from "./installCommand";

describe("install command", () => {
  it("passes the sign-in token to the public bootstrap", () => {
    expect(installCommand("tok", "connect")).toBe(
      "curl -fsSL https://code.comonad.co.uk/install.sh | COCODE_ACCESS_TOKEN=tok sh && ~/.local/bin/cocode connect",
    );
  });

  it("shows sign-in guidance instead of a broken command without a token", () => {
    expect(installCommand(null, "pair")).toMatch(/^# Sign in at https:\/\/code\.comonad\.co\.uk/);
  });
});
