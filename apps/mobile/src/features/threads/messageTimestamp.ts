const ZONE_RECHECK_MS = 1_000;
let checkedZone: { readonly timeZone: string; readonly checkedAt: number } | null = null;

export function refreshMessageTimeZone(): string {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  checkedZone = { timeZone, checkedAt: Date.now() };
  return timeZone;
}

export function currentMessageTimeZone(): string {
  if (checkedZone && Math.abs(Date.now() - checkedZone.checkedAt) < ZONE_RECHECK_MS) {
    return checkedZone.timeZone;
  }
  return refreshMessageTimeZone();
}

// Formatters pin the default zone when built, and Hermes keeps Date's local offset until a cold
// start (react/react-native#59131), so formatting and day checks follow the zone Intl reports.
function buildFormatters(timeZone: string, locale?: string, is24Hour?: boolean) {
  return {
    timeZone,
    time: new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
      ...(is24Hour === undefined ? {} : { hourCycle: is24Hour ? "h23" : "h12" }),
    }),
    date: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", timeZone }),
    dateWithYear: new Intl.DateTimeFormat(locale, {
      month: "numeric",
      day: "numeric",
      year: "numeric",
      timeZone,
    }),
    year: new Intl.DateTimeFormat(locale, { year: "numeric", timeZone }),
  };
}

/** `is24Hour` overrides the locale's hour cycle with the system clock preference when known. */
export function createMessageTimeFormatter(is24Hour?: boolean, locale?: string) {
  let cached: ReturnType<typeof buildFormatters> | null = null;
  return (input: string, nowMs = Date.now()): string => {
    const timestamp = Date.parse(input);
    if (Number.isNaN(timestamp)) return "";
    const timeZone = currentMessageTimeZone();
    if (cached?.timeZone !== timeZone) cached = buildFormatters(timeZone, locale, is24Hour);
    const time = cached.time.format(timestamp);
    const dateWithYear = cached.dateWithYear.format(timestamp);
    if (dateWithYear === cached.dateWithYear.format(nowMs)) return time;
    const sameYear = cached.year.format(timestamp) === cached.year.format(nowMs);
    return `${sameYear ? cached.date.format(timestamp) : dateWithYear} ${time}`;
  };
}

export const formatMessageTimestamp = createMessageTimeFormatter();
