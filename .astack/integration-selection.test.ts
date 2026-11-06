import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { findTrackingViolations } from "../scripts/tracking-check.mjs";

const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

function runGate(script: string) {
  return NodeChildProcess.execFileSync(process.execPath, [NodePath.join(root, "scripts", script)], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("excluded upstream selection", () => {
  it("[control:int-selection-android-drag] leaves Android image dragging out of the selected composer", () => {
    const editor = NodeFS.readFileSync(
      NodePath.join(
        root,
        "apps/mobile/modules/cocode-composer-editor/android/src/main/java/expo/modules/cocodecomposereditor/CoCodeComposerEditorView.kt",
      ),
      "utf8",
    );
    expect(editor).not.toMatch(/\bonDragEvent\b|\bdropImages\b|\brequestDragAndDropPermissions\b/u);
  });

  it("[control:int-selection-forbidden-vendors] flags an excluded vendor and keeps the checkout clean", () => {
    const excludedPackage = `"${["post", "hog-js"].join("")}": "1.0.0"`;
    expect(
      findTrackingViolations([
        { path: "apps/web/package.json", text: `{ "dependencies": { ${excludedPackage} } }` },
        { path: "apps/web/src/main.tsx", text: 'import { Sentry } from "@sentry/react";' },
      ]).map(({ path, id }) => ({ path, id })),
    ).toEqual([{ path: "apps/web/package.json", id: "posthog" }]);

    expect(runGate("tracking-check.mjs")).toBe("tracking-check: clean\n");
    expect(runGate("cocode-rename-check.mjs")).toBe("cocode-rename-check: clean\n");
  });
});
