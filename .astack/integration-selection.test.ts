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
  it("[control:int-selection-android-voice] keeps the Apple module without importing Android dictation", () => {
    const moduleRoot = NodePath.join(root, "apps/mobile/modules/cocode-voice-transcription");
    expect(
      NodeFS.existsSync(NodePath.join(moduleRoot, "ios/CoCodeVoiceTranscriptionModule.swift")),
    ).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(moduleRoot, "android"))).toBe(false);
    const descriptor: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(moduleRoot, "expo-module.config.json"), "utf8"),
    );
    expect(descriptor).toMatchObject({ platforms: ["apple"] });
    expect(
      NodeFS.readFileSync(NodePath.join(root, "patches/expo-audio@58.0.12.patch"), "utf8"),
    ).not.toContain("class RecordingInputRoute");
    for (const path of [
      "voiceTranscription.android.ts",
      "voiceTranscription.android.test.ts",
      "voiceRecorder.android.ts",
    ]) {
      expect(NodeFS.existsSync(NodePath.join(root, "apps/mobile/src/native", path))).toBe(false);
    }
  });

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

  it("[control:int-selection-shipped] retains the shipped provider, icon, theme tools and source control sign-in", () => {
    for (const path of [
      "packages/provider-kiro/package.json",
      "apps/mobile/assets/context-chip-icons/provider-kiro.png",
      "apps/server/src/mcp/toolkits/theme/handlers.ts",
      "packages/source-control-github/src/server/GitHubAppSignIn.ts",
    ]) {
      expect(NodeFS.statSync(NodePath.join(root, path)).isFile(), path).toBe(true);
    }
  });

  it("[control:int-selection-deferred-r4] keeps excluded upstream integrations out", () => {
    for (const path of [
      "apps/web/src/components/mcp/UseInAnotherAppDialog.tsx",
      "apps/web/src/components/mcp/mcpGate.ts",
      "scripts/install.ps1",
    ]) {
      expect(NodeFS.existsSync(NodePath.join(root, path))).toBe(false);
    }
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
  });

  it("[control:int-selection-branding] checks the selected tree for upstream identifiers", () => {
    expect(runGate("cocode-rename-check.mjs")).toBe("cocode-rename-check: clean\n");
  });

  it("[control:int7-selection-excluded] keeps the round 7 exclusions out of the selected snapshot", () => {
    for (const app of ["web", "mobile", "desktop"]) {
      expect(NodeFS.readdirSync(NodePath.join(root, "apps", app, "src/i18n/translations"))).toEqual(
        ["en.json"],
      );
    }
    const tunnel = NodePath.join(root, "apps/mobile/modules/cocode-preview-tunnel");
    expect(NodeFS.readdirSync(tunnel).toSorted()).toEqual([
      "expo-module.config.json",
      "ios",
      "tests",
    ]);
    const descriptor: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(tunnel, "expo-module.config.json"), "utf8"),
    );
    expect(descriptor).toMatchObject({ platforms: ["apple"] });
    for (const path of [
      "packaging",
      "infra/relay/src/monitoring.ts",
      "infra/relay/src/mobileTelemetry",
      "packages/shared/src/terminalLabelsCopy.ts",
      "packages/shared/src/threadLinksCopy.ts",
    ]) {
      expect(NodeFS.existsSync(NodePath.join(root, path))).toBe(false);
    }
    expect(
      NodeFS.readFileSync(NodePath.join(root, "apps/server/src/cloud/bootService.ts"), "utf8"),
    ).not.toContain("encodeServiceTask");
  });
});
