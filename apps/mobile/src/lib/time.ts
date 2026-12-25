import { msg } from "gt-react-native";

import type { MessageResolver } from "../i18n/messages";

// Host timestamps may carry UTC offsets or mixed fractions, so text order is not time order.
export function compareTimestamps(left: string, right: string): number {
  return (Date.parse(left) || 0) - (Date.parse(right) || 0);
}

const DAY_MS = 86_400_000;

export function createDayHeading(options: {
  readonly locale: string;
  readonly resolve: MessageResolver;
  readonly timeZone?: string;
}): (createdAtMs: number, nowMs: number) => string {
  const { locale, resolve } = options;
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const calendar = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const thisYear = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const otherYear = new Intl.DateTimeFormat(locale, {
    timeZone,
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const calendarDay = (ms: number) => {
    const parts = new Map(calendar.formatToParts(ms).map(({ type, value }) => [type, value]));
    return `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`;
  };
  return (createdAtMs, nowMs) => {
    const day = calendarDay(createdAtMs);
    const today = calendarDay(nowMs);
    if (day >= today) return resolve(msg("Today"));
    if (Date.parse(today) - Date.parse(day) === DAY_MS) return resolve(msg("Yesterday"));
    return (day.slice(0, 4) === today.slice(0, 4) ? thisYear : otherYear).format(createdAtMs);
  };
}
