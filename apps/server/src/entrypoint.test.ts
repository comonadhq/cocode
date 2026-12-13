// @effect-diagnostics nodeBuiltinImport:off - entrypoint detection is a Node filesystem boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { isEntrypoint } from "./entrypoint.ts";
import { symlinksSupported } from "@cocode/shared/testing/symlinks";

const makeTempDir = () =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-entrypoint-test-"));

describe("isEntrypoint", () => {
  it("matches the entrypoint path when the runtime has no import.meta.main", () => {
    // Node 22.16, 22.17 and 23.11 are inside `engines.node` but leave it undefined.
    const dir = makeTempDir();
    const entry = NodePath.join(dir, "bin.mjs");
    NodeFS.writeFileSync(entry, "");

    expect(
      isEntrypoint({
        moduleUrl: NodeURL.pathToFileURL(entry).href,
        entryPath: entry,
        runtimeMain: undefined,
      }),
    ).toBe(true);
  });

  it.skipIf(!symlinksSupported)(
    "matches through a symlinked entrypoint, as npm and npx install it",
    () => {
      const dir = makeTempDir();
      const real = NodePath.join(dir, "bin.mjs");
      const link = NodePath.join(dir, "cocode");
      NodeFS.writeFileSync(real, "");
      NodeFS.symlinkSync(real, link);

      // macOS temp directories can be symlinks; Node resolves module URLs to real paths.
      expect(
        isEntrypoint({
          moduleUrl: NodeURL.pathToFileURL(NodeFS.realpathSync(real)).href,
          entryPath: link,
          runtimeMain: undefined,
        }),
      ).toBe(true);
    },
  );
});

describe("cocode CLI", () => {
  it("[control:sync-fix-49813] sets the Linux process name and keeps the CLI arguments", () => {
    const dir = makeTempDir();
    try {
      const probe = NodePath.join(dir, "probe.mjs");
      NodeFS.writeFileSync(
        probe,
        `
        import fs from "node:fs";

        import { syncBuiltinESMExports } from "node:module";
        const original = fs.writeFileSync;
        const title = process.title;
        const platform=process.platform;
        Object.defineProperty(process,"platform",{value:"linux",configurable:true});
        fs.writeFileSync = (file,data,...args) => {
          if (file !== "/proc/self/comm") return original(file,data,...args);
          Object.defineProperty(process,"platform",{value:platform});
          process.stderr.write(JSON.stringify([data, process.argv.slice(2), process.title===title]));
          throw Object.assign(new Error("procfs is read-only"), {code:"EROFS"});
        };
        syncBuiltinESMExports();
      `,
      );
      const args = ["serve", "--host", "127.0.0.1", "--port", "3773", "--help"];
      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--import",
          NodeURL.pathToFileURL(probe).href,
          NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url)),
          ...args,
        ],
        { encoding: "utf8", env: { ...process.env, COCODE_HOME: dir, HOME: dir } },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain(JSON.stringify(["cocode", args, true]));
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("[control:sync-fix-52156] reports an unexpected failure on stderr, so --json stdout stays empty", () => {
    const dir = makeTempDir();
    try {
      const baseDir = NodePath.join(dir, "not-a-directory");
      NodeFS.writeFileSync(baseDir, "");

      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [
          NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url)),
          "thread",
          "list",
          "--json",
          "--base-dir",
          baseDir,
        ],
        { encoding: "utf8", env: { ...process.env, COCODE_HOME: dir } },
      );

      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("ERROR");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
