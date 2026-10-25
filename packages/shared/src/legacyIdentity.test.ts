import assert from "node:assert/strict";
import { describe, expect, it } from "@effect/vitest";

import {
  applyLegacyEnv,
  legacySafeStorageAppName,
  migrateLegacyHomeDirectory,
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
      existsSync: (path: string) => path.endsWith(".t3"),
      renameSync: (from: string, to: string) => {
        renamed.push([from, to]);
      },
    };
    const result = migrateLegacyHomeDirectory("/Users/me", fs);
    assert.equal(result.status, "migrated");
    expect(renamed).toEqual([["/Users/me/.t3", "/Users/me/.cocode"]]);
  });

  it("does not rename when both directories exist", () => {
    const fs = {
      existsSync: () => true,
      renameSync: () => {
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
      existsSync: (path: string) => path.endsWith(".t3"),
      renameSync: () => undefined,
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
  });
});
