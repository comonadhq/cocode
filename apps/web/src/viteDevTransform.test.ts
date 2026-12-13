import * as NodeURL from "node:url";
import { loadConfigFromFile, transformWithOxc } from "vite";
import { expect, it } from "vite-plus/test";

it("[control:sync-fix-51063] lowers using declarations in web development transforms", async () => {
  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "development" },
    NodeURL.fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
  );
  if (!loaded || loaded.config.oxc === false) throw new Error("Missing web development transforms");
  const result = await transformWithOxc(
    "export function start(){using session = openSession(); run(session)}",
    "session.ts",
    loaded.config.oxc,
  );
  expect(result.code).toContain("openSession()");
  expect(result.code).not.toMatch(/\busing\s+session\s*=/);
});
