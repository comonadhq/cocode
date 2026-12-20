import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const UI_DIR = import.meta.dirname;
const ASSET_REFERENCING_FILES = [
  "WelcomeIntro.tsx",
  "SplitButton.android.tsx",
  "WorkspaceAppBar.android.tsx",
] as const;

describe("mobile static UI assets", () => {
  it("[control:hotfix-v0130-ios-assets] resolves every relative require asset on disk", () => {
    const missing: Array<string> = [];
    for (const fileName of ASSET_REFERENCING_FILES) {
      const sourcePath = NodePath.join(UI_DIR, fileName);
      const source = NodeFS.readFileSync(sourcePath, "utf8");
      for (const match of source.matchAll(/require\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g)) {
        const relativePath = match[1];
        if (relativePath === undefined) continue;
        const resolved = NodePath.resolve(UI_DIR, relativePath);
        if (!NodeFS.existsSync(resolved)) {
          missing.push(`${fileName} -> ${relativePath}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
