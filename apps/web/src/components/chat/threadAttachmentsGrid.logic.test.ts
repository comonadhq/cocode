import { describe, expect, it } from "vite-plus/test";

import {
  attachmentGridRows,
  distinctTileTexts,
  movedTileIndex,
} from "./threadAttachmentsGrid.logic";

describe("distinctTileTexts", () => {
  it("shows seconds, and then a number, only for tiles that read the same", () => {
    const tile = (name: string, second: string) => ({
      name,
      maker: "web-check",
      time: "14:02",
      timeWithSeconds: `14:02:${second}`,
    });
    expect(
      distinctTileTexts([
        tile("/orders", "01"),
        tile("/orders", "09"),
        tile("/orders", "09"),
        tile("/sign-in", "30"),
      ]),
    ).toEqual([
      { name: "/orders", maker: "web-check", time: "14:02:01" },
      { name: "/orders", maker: "web-check", time: "14:02:09" },
      { name: "/orders (2)", maker: "web-check", time: "14:02:09" },
      { name: "/sign-in", maker: "web-check", time: "14:02" },
    ]);
  });
});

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
