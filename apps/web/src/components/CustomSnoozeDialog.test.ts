import { expect, it, vi } from "vite-plus/test";
import "./CustomSnoozeDialog";

const loadCalendar = vi.hoisted(() => vi.fn(() => ({ Calendar: () => null })));
vi.mock("./ui/calendar", () => loadCalendar());

const onRegistration = loadCalendar.mock.calls.length;
await import("./ui/calendar");
const withCalendar = loadCalendar.mock.calls.length;

it("[control:sync-fix-49476] registering the snooze action leaves its calendar unloaded", () => {
  expect({ onRegistration, withCalendar }).toEqual({ onRegistration: 0, withCalendar: 1 });
});
