import { describe, expect, it, vi } from "vite-plus/test";

import { createMessageTimeFormatter, formatMessageTimestamp } from "./messageTimestamp";

describe("formatMessageTimestamp", () => {
  const now = new Date(2026, 10, 8, 20, 0).getTime();

  it("uses device clock format when it differs from the locale", () => {
    const midnight = new Date(2026, 10, 8, 0, 7).toISOString();
    const afternoon = new Date(2026, 10, 8, 15, 7).toISOString();
    const format24 = createMessageTimeFormatter(true, "en-US");
    expect(format24(midnight, now)).toBe("00:07");
    expect(format24(afternoon, now)).toBe("15:07");
    const format12 = createMessageTimeFormatter(false, "en-GB");
    expect(format12(afternoon, now)).toMatch(/^3:07\s*pm$/i);
  });

  it("[control:native-display-clock] preserves the device hour cycle after a zone change", () => {
    using _reset = {
      [Symbol.dispose]: () => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      },
    };
    vi.useFakeTimers({ now: 0 });
    vi.stubEnv("TZ", "America/New_York");
    const format24 = createMessageTimeFormatter(true, "en-US");
    const format12 = createMessageTimeFormatter(false, "en-US");
    const crossing = "2026-01-01T00:07:00.000Z";
    const nextDay = Date.parse("2026-01-01T05:00:00.000Z");
    const nyDate = new Intl.DateTimeFormat(undefined, {
      timeZone: "America/New_York",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).format(Date.parse(crossing));
    expect(format24(crossing, nextDay)).toBe(`${nyDate} 19:07`);
    expect(format12(crossing, nextDay)).toMatch(/7:07\s*PM$/i);

    vi.stubEnv("TZ", "Asia/Bangkok");
    vi.setSystemTime(1_000);
    expect(format24(crossing, nextDay)).toBe("07:07");
    expect(format12(crossing, nextDay)).toMatch(/^7:07\s*AM$/i);
    expect(formatMessageTimestamp(crossing, nextDay)).toBe(
      new Intl.DateTimeFormat(undefined, {
        timeZone: "Asia/Bangkok",
        hour: "numeric",
        minute: "2-digit",
      }).format(Date.parse(crossing)),
    );
  });
});
