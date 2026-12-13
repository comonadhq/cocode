import { expect, it, vi } from "vite-plus/test";
import { nextLocalHour } from "./scheduledTaskTimeZone.ts";

it("[control:sync-fix-54163] suggests the next whole local hour across a fractional offset and daylight saving gap", () => {
  try {
    vi.stubEnv("TZ", "Asia/Kolkata");
    expect(nextLocalHour(Date.parse("2026-03-10T04:40:00Z")).toISOString()).toBe(
      "2026-03-10T05:30:00.000Z",
    );
    expect(nextLocalHour(Date.parse("2026-03-10T05:30:00Z")).toISOString()).toBe(
      "2026-03-10T06:30:00.000Z",
    );
    vi.stubEnv("TZ", "Australia/Lord_Howe");
    expect(nextLocalHour(Date.parse("2026-10-03T14:40:00Z")).toISOString()).toBe(
      "2026-10-03T16:00:00.000Z",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
