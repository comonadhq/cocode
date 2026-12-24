import { describe, expect, it } from "vite-plus/test";

import {
  attachmentGridRows,
  distinctTileTexts,
  showsWholePicture,
} from "./threadAttachmentTiles.ts";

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

describe("attachmentGridRows", () => {
  it("starts a new row for each day", () => {
    expect(attachmentGridRows(["Today", "Today", "Today", "Monday"], 2)).toEqual([
      { kind: "day", key: "day:0", day: "Today" },
      { kind: "tiles", key: "tiles:0", day: "Today", start: 0, length: 2 },
      { kind: "tiles", key: "tiles:2", day: "Today", start: 2, length: 1 },
      { kind: "day", key: "day:3", day: "Monday" },
      { kind: "tiles", key: "tiles:3", day: "Monday", start: 3, length: 1 },
    ]);
  });
});

describe("showsWholePicture", () => {
  it.each([
    ["a phone screenshot", { width: 1179, height: 2556 }, true],
    ["a wide page", { width: 1280, height: 720 }, false],
    ["a square", { width: 500, height: 500 }, false],
    ["a full page that is as long as three screens", { width: 400, height: 1200 }, false],
    ["a picture of unknown size", undefined, false],
  ])("%s", (_, size, whole) => {
    expect(showsWholePicture(size)).toBe(whole);
  });
});
