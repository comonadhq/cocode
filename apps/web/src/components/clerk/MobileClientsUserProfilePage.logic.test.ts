import { expect, it } from "vite-plus/test";
import { mobileClientUpdatedAtLabel } from "./MobileClientsUserProfilePage.logic";

it("[control:sync-fix-51808] follows the system clock when the display language uses the opposite hour cycle", () => {
  const system = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
  const locale = system ? "en-GB" : "en-US";
  const date = new Date(2026, 3, 9, 15, 30);
  const updated = (hour12: boolean) =>
    `Updated ${new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", hour12 }).format(date)}`;
  expect(mobileClientUpdatedAtLabel(date.toISOString(), locale, "locale")).toBe(
    updated(system === true),
  );
  expect(mobileClientUpdatedAtLabel(date.toISOString(), locale, "12-hour")).toBe(updated(true));
  expect(mobileClientUpdatedAtLabel(date.toISOString(), locale, "24-hour")).toBe(updated(false));
  expect(mobileClientUpdatedAtLabel("invalid", locale, "locale")).toBe("Update time unavailable");
});
