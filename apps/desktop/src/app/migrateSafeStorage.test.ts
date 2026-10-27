import { describe, expect, it } from "@effect/vitest";

import { linuxSafeStorageLookupArgs, linuxSafeStorageStoreArgs } from "./migrateSafeStorage.ts";

describe("linux safeStorage migration", () => {
  it("uses Chromium's application attribute", () => {
    expect(linuxSafeStorageLookupArgs("CoCode Beta")).toEqual([
      "lookup",
      "application",
      "CoCode Beta",
    ]);
    expect(linuxSafeStorageStoreArgs("CoCode")).toEqual([
      "store",
      "--label",
      "CoCode Safe Storage",
      "application",
      "CoCode",
    ]);
  });
});
