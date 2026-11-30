import { describe, expect, it, vi } from "vite-plus/test";

import {
  formatChatTimestampTooltip,
  formatDateTimeTimestamp,
  formatDayAwareTimestamp,
  formatUpcomingTimestamp,
} from "./timestampFormat";

it("uses the current system zone for message labels after an offset and date change", () => {
  using _reset = { [Symbol.dispose]: () => vi.unstubAllEnvs() };
  const first = "2026-11-01T05:30:00.000Z";
  const repeated = "2026-11-01T06:30:00.000Z";
  const now = Date.parse(repeated);
  const local24 = (iso: string, timeZone: string) =>
    new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: false,
      timeZone,
    }).format(Date.parse(iso));

  vi.stubEnv("TZ", "America/New_York");
  expect(formatDayAwareTimestamp(first, "24-hour", now)).toBe(local24(first, "America/New_York"));
  expect(formatDayAwareTimestamp(repeated, "24-hour", now)).toBe(
    local24(repeated, "America/New_York"),
  );
  expect(formatChatTimestampTooltip("2026-10-31T20:00:00.000Z", "24-hour")).toMatch(
    /31st October 2026$/,
  );

  vi.stubEnv("TZ", "Asia/Bangkok");
  expect(formatDayAwareTimestamp(first, "24-hour", now)).toBe(local24(first, "Asia/Bangkok"));
  expect(formatChatTimestampTooltip("2026-10-31T20:00:00.000Z", "24-hour")).toMatch(
    /1st November 2026$/,
  );
});

describe("timestamps in an explicit time zone", () => {
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});
it("renders date and time labels in the new zone", () => {
  using _reset = { [Symbol.dispose]: () => vi.unstubAllEnvs() };
  const iso = "2026-11-07T04:45:00.000Z";
  const dateTimeIn = (timeZone: string) =>
    new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      hour12: true,
      timeZone,
    }).format(new Date(iso));
  vi.stubEnv("TZ", "America/New_York");
  expect(formatDateTimeTimestamp(iso, "12-hour")).toBe(dateTimeIn("America/New_York"));

  vi.stubEnv("TZ", "Asia/Bangkok");
  expect(formatDateTimeTimestamp(iso, "12-hour")).toBe(dateTimeIn("Asia/Bangkok"));
});
