import { expect, it } from "vite-plus/test";
import { providerInstanceInitials } from "./providerInstanceDisplay.ts";
it.each([
  ["🇺🇸 Remote", "🇺🇸R"],
  ["👩🏽‍💻 Engine", "👩🏽‍💻E"],
  ["👍🏿🧪test", "👍🏿🧪"],
  ["#️⃣ Work", "WO"],
  ["Codex (hub)", "CH"],
])("[control:sync-fix-50979] keeps whole glyphs in %s", (name, expected) => {
  expect(providerInstanceInitials(name)).toBe(expected);
});
