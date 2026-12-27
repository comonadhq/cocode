import { attachmentGridRows } from "@cocode/client-runtime/state/threadAttachmentTiles";
import { describe, expect, it } from "vite-plus/test";

import { movedTileIndex, neighborKey } from "./threadAttachmentsGrid.logic";

describe("movedTileIndex over the rows 0-2 and 3 of one day and 4-5 of another", () => {
  const rows = attachmentGridRows(["Today", "Today", "Today", "Today", "Mon", "Mon"], 3);

  it.each([
    ["ArrowRight", 2, 3],
    ["ArrowRight", 5, 5],
    ["ArrowLeft", 4, 3],
    ["ArrowLeft", 0, 0],
    ["ArrowDown", 2, 3],
    ["ArrowDown", 3, 4],
    ["ArrowDown", 5, 5],
    ["ArrowUp", 5, 3],
    ["ArrowUp", 1, 1],
    ["Home", 4, 0],
    ["End", 1, 5],
    ["a", 1, null],
  ])("%s from tile %i goes to %s", (key, from, to) => {
    expect(movedTileIndex(rows, from, key)).toBe(to);
  });
});

it("moves one file at a time across day headings in list view", () => {
  const rows = attachmentGridRows(["Today", "Today", "Yesterday"], 1);
  expect(movedTileIndex(rows, 1, "ArrowDown")).toBe(2);
  expect(movedTileIndex(rows, 2, "ArrowUp")).toBe(1);
});

describe("neighborKey after a list a-e changed", () => {
  it.each([
    ["stays on a file that is still there", "c", ["new", "a", "b", "c"], "c"],
    ["goes to the next file that is left", "b", ["new", "a", "e"], "e"],
    ["goes back after the end", "d", ["new", "a", "b"], "b"],
    ["has no place in an empty list", "c", [], null],
    ["has no place before the first move", null, ["a", "b"], null],
  ])("%s", (_, key, next, expected) => {
    expect(neighborKey(["a", "b", "c", "d", "e"], next, key)).toBe(expected);
  });

  it("takes the first file of the next page when all loaded files are gone", () => {
    expect(neighborKey([], ["f", "g"], null)).toBe("f");
  });
});
