import { MessageId, TurnItemId } from "@cocode/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  attachmentGridRows,
  attachmentRecordJumpId,
  attachmentTypeBadge,
  distinctTileTexts,
  formatImageDimensions,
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

describe("attachmentTypeBadge", () => {
  it.each([
    [{ kind: "page" as const, name: "Mini disk maintenance", mimeType: "text/html" }, "HTML"],
    [{ kind: "file" as const, name: "report.pdf", mimeType: "application/pdf" }, "PDF"],
    [{ kind: "file" as const, name: "prices.csv", mimeType: "text/csv" }, "CSV"],
    [{ kind: "file" as const, name: "Archive", mimeType: "application/zip" }, "ZIP"],
    [{ kind: "file" as const, name: "untitled", mimeType: null }, "FILE"],
    [{ kind: "video" as const, name: "demo.webm", mimeType: "video/webm" }, "WEBM"],
    [{ kind: "video" as const, name: "Browser recording", mimeType: null }, "VIDEO"],
    [{ kind: "image" as const, name: "photo.jpeg", mimeType: "image/jpeg" }, "JPG"],
    [{ kind: "image" as const, name: "Image", mimeType: "image/png" }, "PNG"],
  ])("formats badge for %o as %s", (entry, expected) => {
    expect(attachmentTypeBadge(entry)).toBe(expected);
  });
});

describe("formatImageDimensions", () => {
  it("formats positive dimensions and omits invalid values", () => {
    expect(formatImageDimensions({ width: 1280, height: 800 })).toBe("1280×800");
    expect(formatImageDimensions({ width: 0, height: 800 })).toBeNull();
    expect(formatImageDimensions(undefined)).toBeNull();
  });
});

describe("attachmentRecordJumpId", () => {
  it("maps message and turn-item records to jump ids", () => {
    expect(attachmentRecordJumpId({ _tag: "message", messageId: MessageId.make("msg-1") })).toBe(
      "msg-1",
    );
    expect(attachmentRecordJumpId({ _tag: "turn-item", itemId: TurnItemId.make("item-1") })).toBe(
      "item-1",
    );
  });
});
