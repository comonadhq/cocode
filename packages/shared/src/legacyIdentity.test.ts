// oxlint-disable effecttsgo/node-builtin-import -- the home migration rewrites sqlite files and gitdir text on disk.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "@effect/vitest";

import {
  applyLegacyEnv,
  legacySafeStorageAppName,
  migrateLegacyHomeDirectory,
  previousSafeStorageAppNames,
  prepareProcessLegacyIdentity,
  safeStorageKeychainItem,
} from "./legacyIdentity.ts";

describe("applyLegacyEnv", () => {
  it("copies an unset COCODE variable and leaves an existing one", () => {
    const env: NodeJS.ProcessEnv = {
      T3CODE_PORT: "4000",
      T3CODE_HOME: "/keep",
      COCODE_HOME: "/current",
    };
    expect(applyLegacyEnv(env)).toEqual(["COCODE_PORT"]);
    expect(env.COCODE_PORT).toBe("4000");
    expect(env.COCODE_HOME).toBe("/current");
  });
});

describe("migrateLegacyHomeDirectory", () => {
  it("renames the legacy directory when the current one is absent", () => {
    const renamed: string[][] = [];
    const fs = {
      existsSync: (path: NodeFS.PathLike) => String(path).endsWith(".t3"),
      renameSync: (from: NodeFS.PathLike, to: NodeFS.PathLike) => {
        renamed.push([String(from), String(to)]);
      },
    };
    const result = migrateLegacyHomeDirectory("/Users/me", fs);
    NodeAssert.equal(result.status, "migrated");
    expect(renamed).toEqual([["/Users/me/.t3", "/Users/me/.cocode"]]);
  });

  it("does not rename when both directories exist", () => {
    const fs = {
      existsSync: (_path: NodeFS.PathLike) => true,
      renameSync: (_from: NodeFS.PathLike, _to: NodeFS.PathLike) => {
        throw new Error("renamed");
      },
    };
    expect(migrateLegacyHomeDirectory("/Users/me", fs).status).toBe("both-exist");
  });
});

describe("prepareProcessLegacyIdentity", () => {
  it("points a legacy default home at the renamed directory", () => {
    const env: NodeJS.ProcessEnv = { T3CODE_HOME: "/Users/me/.t3" };
    const fs = {
      existsSync: (path: NodeFS.PathLike) => String(path).endsWith(".t3"),
      renameSync: (_from: NodeFS.PathLike, _to: NodeFS.PathLike) => undefined,
    };
    const result = prepareProcessLegacyIdentity(env, "/Users/me", fs);
    expect(result.status).toBe("migrated");
    expect(env.COCODE_HOME).toBe("/Users/me/.cocode");
    expect(env.T3CODE_HOME).toBe("/Users/me/.t3");
  });
});

describe("safe storage names", () => {
  it("maps the current app name back to the legacy keychain item", () => {
    expect(legacySafeStorageAppName("CoCode Beta")).toBe("T3 Code Beta");
    expect(safeStorageKeychainItem("CoCode Beta")).toEqual({
      service: "CoCode Beta Safe Storage",
      account: "CoCode Beta",
    });
    expect(previousSafeStorageAppNames("CoCode")).toEqual([
      "CoCode Beta",
      "T3 Code Beta",
      "T3 Code",
    ]);
    expect(previousSafeStorageAppNames("CoCode Beta")).toEqual(["T3 Code Beta"]);
    expect(previousSafeStorageAppNames("CoCode Nightly")).toEqual(["T3 Code Nightly"]);
  });
});

describe("relocateLegacyHomeReferences", () => {
  it("rewrites stored paths and git worktree backlinks after the home directory moves", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-home-"));
    try {
      const from = NodePath.join(root, ".t3");
      const worktree = NodePath.join(from, "worktrees", "repo", "branch");
      const admin = NodePath.join(root, "repo.git", "worktrees", "branch");
      NodeFS.mkdirSync(worktree, { recursive: true });
      NodeFS.mkdirSync(admin, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(worktree, ".git"), `gitdir: ${admin}\n`);
      NodeFS.writeFileSync(NodePath.join(admin, "gitdir"), `${worktree}\n`);
      const dbDir = NodePath.join(from, "userdata");
      NodeFS.mkdirSync(dbDir, { recursive: true });
      const dbPath = NodePath.join(dbDir, "statev2.sqlite");
      const db = new NodeSqlite.DatabaseSync(dbPath);
      db.exec("CREATE TABLE projection_threads (worktree_path TEXT)");
      db.prepare("INSERT INTO projection_threads (worktree_path) VALUES (?)").run(worktree);
      db.close();
      NodeFS.writeFileSync(
        NodePath.join(dbDir, "settings.json"),
        JSON.stringify({ worktreesDirectory: NodePath.join(from, "worktrees") }),
      );

      const result = prepareProcessLegacyIdentity({}, root);
      NodeAssert.equal(result.status, "migrated");
      const moved = NodePath.join(root, ".cocode", "worktrees", "repo", "branch");
      const next = new NodeSqlite.DatabaseSync(
        NodePath.join(root, ".cocode", "userdata", "statev2.sqlite"),
      );
      const row = next.prepare("SELECT worktree_path FROM projection_threads").get() as {
        worktree_path: string;
      };
      next.close();
      expect(row.worktree_path).toBe(moved);
      expect(NodeFS.readFileSync(NodePath.join(admin, "gitdir"), "utf8").trim()).toBe(moved);
      expect(
        NodeFS.readFileSync(NodePath.join(root, ".cocode", "userdata", "settings.json"), "utf8"),
      ).toContain(NodePath.join(root, ".cocode", "worktrees"));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
