import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";
import { compareTimestamps, createDayHeading } from "./time";

describe("timestamp order", () => {
  it("orders host timestamps by instant across offsets and fractional seconds, missing ones first", () => {
    const dates = [
      "2026-07-05T00:30:00.5Z",
      "2026-07-05T01:00:00+02:00",
      "",
      "2026-07-05T00:30:00Z",
    ];

    expect(dates.toSorted(compareTimestamps)).toEqual([
      "",
      "2026-07-05T01:00:00+02:00",
      "2026-07-05T00:30:00Z",
      "2026-07-05T00:30:00.5Z",
    ]);
  });
});

describe("createDayHeading", () => {
  const heading = (createdAt: string, now: string, timeZone: string) =>
    createDayHeading({ locale: "en-GB", timeZone, resolve: mSource })(
      Date.parse(createdAt),
      Date.parse(now),
    );

  it.each([
    ["the first minute of today", "2026-12-24T00:00:00Z", "UTC", "Today"],
    ["the last minute of yesterday", "2026-12-23T23:59:59Z", "UTC", "Yesterday"],
    ["the same instant in a zone where it is today", "2026-12-23T23:59:59Z", "Asia/Tokyo", "Today"],
    ["the day before yesterday", "2026-12-22T12:00:00Z", "UTC", "Tuesday 22 December"],
    ["another year", "2025-12-24T12:00:00Z", "UTC", "24 December 2025"],
    ["a host clock that is ahead", "2026-12-25T01:00:00Z", "UTC", "Today"],
  ])("%s", (_, createdAt, timeZone, expected) => {
    expect(heading(createdAt, "2026-12-24T12:00:00Z", timeZone)).toBe(expected);
  });

  it("says yesterday across the day with 25 hours", () => {
    expect(heading("2026-10-24T23:30:00Z", "2026-10-26T00:10:00Z", "Europe/London")).toBe(
      "Yesterday",
    );
  });
});
