import "vite-plus/test/config";
import * as NodeOS from "node:os";

import { defaultInclude, defineConfig } from "vite-plus";
import { Rolldown } from "vite-plus/pack";

import { isDesktopRuntimeExternalDependency } from "../../scripts/lib/desktop-external-packages.ts";
import { loadRepoEnv } from "../../scripts/lib/public-config.ts";
import { testWorkerLimit } from "../../packages/shared/src/testing/workerLimit.ts";

const domTests = ["src/preview/PickPreload.test.ts"];
const repoEnv = loadRepoEnv();

// Install only bundle externals; the server bundle already carries its dependency tree.
const isMainProcessExternal = (id: string) =>
  id === "electron" || id.startsWith("electron/") || isDesktopRuntimeExternalDependency(id);
const shouldLaunchElectronAfterPack = process.env.COCODE_DESKTOP_DEV === "1";
// tsdown runs onSuccess through a shell. dash forks instead of exec'ing the last command, which
// would leave an `sh` between `vp pack` and the supervisor and hide `vp pack` dying from it.
const devElectronCommand =
  // oxlint-disable-next-line cocode/no-global-process-runtime -- Build config has no Effect runtime.
  NodeOS.platform() === "win32"
    ? "node scripts/dev-electron.mjs"
    : "exec node scripts/dev-electron.mjs";

// vp pack uses Rolldown directly, without Vite's ?raw loader.
const rawAssets: Rolldown.Plugin = {
  name: "cocode:raw-assets",
  async load(id) {
    if (!id.endsWith("?raw")) return null;
    const file = id.slice(0, -4);
    this.addWatchFile(file);
    return { code: await this.fs.readFile(file, { encoding: "utf8" }), moduleType: "text" };
  },
};

const PAGE_WORLD_MODULE = /[\\/]src[\\/]preview[\\/]PageWorld\.ts$/;
const PASSKEY_WORLD_MODULE = /[\\/]src[\\/]preview[\\/]PasskeyWorld\.ts$/;

/**
 * Sandboxed preview preloads pass a main-world initializer to `contextBridge.executeInMainWorld`,
 * which runs the function's source text in the page. Inline its imports so the text is self-contained.
 */
const inlineMainWorldFunction = (
  name: string,
  modulePattern: RegExp,
  globalName: string,
  exportName: string,
): Rolldown.Plugin => ({
  name,
  async load(id) {
    if (!modulePattern.test(id)) return null;
    const bundle = await Rolldown.rolldown({ input: id, platform: "browser" });
    try {
      const { output } = await bundle.generate({ format: "iife", name: globalName });
      for (const file of await bundle.watchFiles) this.addWatchFile(file);
      return `export function ${exportName}(host) {\n${output[0].code}\nreturn ${globalName}.${exportName}(host);\n}\n`;
    } finally {
      await bundle.close();
    }
  },
});

const pageWorldFunction = () =>
  inlineMainWorldFunction(
    "cocode:preview-page-world",
    PAGE_WORLD_MODULE,
    "pageWorld",
    "installPageWorld",
  );

const passkeyWorldFunction = () =>
  inlineMainWorldFunction(
    "cocode:preview-passkey-world",
    PASSKEY_WORLD_MODULE,
    "passkeyWorld",
    "installPasskeyWorld",
  );

export default defineConfig({
  run: {
    tasks: {
      build: {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-mac-modifier-pair.ts && node scripts/build-preview-annotation-css.mjs && vp pack",
        dependsOn: ["cocode#build"],
        cache: false,
      },
      "build:bundle": {
        command: "node scripts/build-preview-annotation-css.mjs && vp pack",
        dependsOn: ["cocode#build"],
        cache: false,
      },
      dev: {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-mac-modifier-pair.ts && node scripts/build-preview-annotation-css.mjs && cross-env COCODE_DESKTOP_DEV=1 vp pack --watch",
        dependsOn: ["cocode#build"],
        cache: false,
      },
      "dev:bundle": {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-mac-modifier-pair.ts && node scripts/build-preview-annotation-css.mjs && vp pack --watch",
        cache: false,
      },
      "dev:electron": {
        command: "node scripts/dev-electron.mjs",
        dependsOn: ["cocode#build"],
        cache: false,
      },
      typecheck: {
        command: "effect-tsgo tsrs --noEmit",
        cache: { input: [{ auto: true }, "!*.tsbuildinfo"] },
      },
    },
  },
  pack: [
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      // Main only uses a small set of schemas; avoid pulling unused client/RPC re-exports at boot.
      inputOptions: {
        treeshake: {
          moduleSideEffects: [
            { test: /[\\/]packages[\\/]contracts[\\/]src[\\/][^\\/]+\.ts$/, sideEffects: false },
            {
              test: /[\\/]packages[\\/]client-runtime[\\/]src[\\/][^\\/]+[\\/]index\.ts$/,
              sideEffects: false,
            },
          ],
        },
      },
      outputOptions: { codeSplitting: false },
      entry: ["src/main.ts"],
      plugins: [rawAssets],
      clean: true,
      deps: {
        alwaysBundle: (id) => !id.startsWith("node:") && !isMainProcessExternal(id),
        neverBundle: isMainProcessExternal,
        onlyBundle: false,
      },
      define: {
        __COCODE_BUILD_RELAY_URL__: JSON.stringify(
          repoEnv.VITE_COCODE_RELAY_URL?.trim() || repoEnv.COCODE_RELAY_URL?.trim() || "",
        ),
        __COCODE_BUILD_SUPABASE_URL__: JSON.stringify(
          repoEnv.VITE_COCODE_SUPABASE_URL?.trim() ||
            repoEnv.COCODE_SUPABASE_URL?.trim() ||
            "https://rlzaoxidibcvuoizoimh.supabase.co",
        ),
      },
      ...(shouldLaunchElectronAfterPack ? { onSuccess: devElectronCommand } : {}),
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: [
        "src/app/DesktopWaylandOutputWorker.ts",
        "src/backend/DesktopBackendRecoveryWorker.ts",
        "src/electron/WindowsForegroundFocusWorker.ts",
        "src/snapShot/GlobalShiftShortcutWorker.ts",
        "src/snapShot/RegionSnapShotWorker.ts",
        "src/snapShot/SnapShotAccessibilityWorker.ts",
      ],
      clean: false,
      deps: {
        alwaysBundle: (id) => !id.startsWith("node:") && !isMainProcessExternal(id),
        neverBundle: isMainProcessExternal,
        onlyBundle: false,
      },
    },
    {
      // boot.cjs requires the other two at runtime, so all three stay separate files.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/boot.ts", "src/compileCache.ts", "src/serverCompileCache.ts"],
      clean: false,
      deps: {
        neverBundle: (id) => id === "./main.cjs" || id === "./compileCache.cjs",
      },
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/preview-pick-preload.ts"],
      plugins: [pageWorldFunction()],
      deps: {
        alwaysBundle: (id) => id === "@cocode/shared/keybindingMatching",
      },
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/preview-passkey-preload.ts"],
      plugins: [passkeyWorldFunction()],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/preview-pip-preload.ts"],
    },
    {
      // Sandboxed preloads must be self-contained, without shared runtime chunks.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/mac-permission-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/extension-preload.ts"],
    },
  ],
  test: {
    ...testWorkerLimit(),
    // The Windows lane runs workspace suites concurrently; filesystem-heavy
    // desktop integration tests can exceed Vitest's 5 second default there.
    testTimeout: 15_000,
    // `require("electron")` downloads a missing binary, so concurrent workers race to
    // extract it into the same dist/. Install it once before any worker starts.
    globalSetup: ["./scripts/ensure-electron-runtime.mjs"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: [...defaultInclude, "../../native/kde-snap-shot/src/*.test.ts"],
          exclude: ["**/node_modules/**", ...domTests],
          setupFiles: [
            "../../packages/shared/src/testing/longTempDir.ts",
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          include: domTests,
          environment: "jsdom",
          setupFiles: [
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
    ],
  },
});
