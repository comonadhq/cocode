import { THREAD_SEARCH_QUERY_MAX_LENGTH } from "@cocode/contracts/threadSearch";
import { describe, expect, it } from "vite-plus/test";

import { normalizeThreadSearchQuery, truncate } from "./String.ts";

describe("truncate", () => {
  it("cuts by Unicode code point so emoji stay whole", () => {
    expect(truncate("👍👍👍", 5)).toBe("👍👍👍");
    expect(truncate("👍👍👍👍", 3)).toBe("👍👍👍...");
  });

  it("drops whitespace at the cut before the ellipsis", () => {
    expect(truncate("hello world", 6)).toBe("hello...");
  });
});

it("[control:sync-text-53360] keeps a pasted search within the wire limit without splitting a grapheme", () => {
  const prefix = "a".repeat(THREAD_SEARCH_QUERY_MAX_LENGTH - 2);
  expect(normalizeThreadSearchQuery(`  ${prefix}🇩🇪  `)).toBe(prefix);
  expect(normalizeThreadSearchQuery(`  ${prefix}👍  `)).toBe(prefix + "👍");
  expect(normalizeThreadSearchQuery(`  ${prefix} é  `)).toBe(prefix);
});
