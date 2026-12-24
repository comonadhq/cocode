import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { phoneUpdatedAt } from "./phoneUpdatedAt";

it("[control:sync-fix-51808] follows the system clock when the display language uses the opposite hour cycle", () => {
  const system = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
  const locale = system ? "en-GB" : "en-US";
  const date = new Date(2026, 3, 9, 15, 30);
  const updated = (hour12: boolean) =>
    `Updated ${new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", hour12 }).format(date)}`;
  const phone = { updatedAt: date.toISOString() };
  expect(phoneUpdatedAt(phone, locale, "locale", mSource)).toBe(updated(system === true));
  expect(phoneUpdatedAt(phone, locale, "12-hour", mSource)).toBe(updated(true));
  expect(phoneUpdatedAt(phone, locale, "24-hour", mSource)).toBe(updated(false));
  expect(phoneUpdatedAt({ updatedAt: "invalid" }, locale, "locale", mSource)).toBe(
    "Update time unavailable",
  );
});
