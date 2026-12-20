// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "COCODE_SUPABASE_URL=https://root.supabase.co\nCOCODE_SUPABASE_PUBLISHABLE_KEY=sb_root\nCOCODE_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "COCODE_SUPABASE_URL=https://local.supabase.co\nCOCODE_SUPABASE_PUBLISHABLE_KEY=sb_local\nCOCODE_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot }).COCODE_RELAY_URL).toBe(
      "https://local.example.test",
    );
    expect(
      loadRepoEnv({
        baseEnv: {
          COCODE_SUPABASE_URL: "https://ci.supabase.co",
          COCODE_SUPABASE_PUBLISHABLE_KEY: "sb_ci",
          COCODE_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      COCODE_SUPABASE_URL: "https://ci.supabase.co",
      VITE_COCODE_SUPABASE_URL: "https://ci.supabase.co",
      EXPO_PUBLIC_COCODE_SUPABASE_URL: "https://ci.supabase.co",
      COCODE_SUPABASE_PUBLISHABLE_KEY: "sb_ci",
      VITE_COCODE_SUPABASE_PUBLISHABLE_KEY: "sb_ci",
      EXPO_PUBLIC_COCODE_SUPABASE_PUBLISHABLE_KEY: "sb_ci",
      COCODE_RELAY_URL: "https://ci.example.test",
      VITE_COCODE_RELAY_URL: "https://ci.example.test",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
