import { expect, it } from "vite-plus/test";
import { findThreadSearchOccurrences } from "./threadSearch.ts";

it("[control:sync-text-50330] finds non-overlapping occurrences without invalidating Unicode offsets", () => {
  expect(findThreadSearchOccurrences("Deploy the Deployment", "deploy").offsets).toEqual([0, 11]);
  expect(findThreadSearchOccurrences("aaaa", "aa").offsets).toEqual([0, 2]);
  expect(findThreadSearchOccurrences("İİİ needle", "needle").offsets).toEqual([4]);
  expect(
    findThreadSearchOccurrences('Add "use client" at the top', "“use client”").offsets,
  ).toEqual([4]);
  expect(
    findThreadSearchOccurrences("Add “use client” at the top", '"use client"').offsets,
  ).toEqual([4]);
});

it("[control:sync-find-51477] matches a leading query space against a whole whitespace run without a partial match", () => {
  expect(findThreadSearchOccurrences("a  z", " z")).toEqual({ offsets: [1], lengths: [3] });
  expect(findThreadSearchOccurrences("a.b   Z a.b z", "a.b z")).toEqual({
    offsets: [0, 8],
    lengths: [7, 5],
  });
  expect(findThreadSearchOccurrences(`${" ".repeat(100_000)}x`, " z").offsets).toEqual([]);
});
