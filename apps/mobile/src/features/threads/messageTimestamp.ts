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

// Hermes can retain Date's local offset after a zone change (react/react-native#59131).
function buildFormatters(timeZone: string) {
  return {
    timeZone,
    times: new Map<string, Intl.DateTimeFormat>(),
    date: new Intl.DateTimeFormat(undefined, { timeZone, month: "numeric", day: "numeric" }),
    dateWithYear: new Intl.DateTimeFormat(undefined, {
      timeZone,
      month: "numeric",
      day: "numeric",
      year: "numeric",
    }),
    year: new Intl.DateTimeFormat(undefined, { timeZone, year: "numeric" }),
  };
}

let cached: ReturnType<typeof buildFormatters> | null = null;

export function createMessageTimeFormatter(is24Hour?: boolean, locale?: string) {
  const hourCycle = is24Hour === undefined ? undefined : is24Hour ? "h23" : "h12";
  const timeKey = `${hourCycle ?? ""}:${locale ?? ""}`;
  return (input: string, nowMs = Date.now()): string => {
    const timestamp = Date.parse(input);
    if (Number.isNaN(timestamp)) return "";
    const timeZone = currentMessageTimeZone();
    if (cached?.timeZone !== timeZone) cached = buildFormatters(timeZone);

    let timeFormatter = cached.times.get(timeKey);
    if (!timeFormatter) {
      timeFormatter = new Intl.DateTimeFormat(locale, {
        timeZone,
        hour: "numeric",
        minute: "2-digit",
        ...(hourCycle ? { hourCycle } : {}),
      });
      cached.times.set(timeKey, timeFormatter);
    }
    const time = timeFormatter.format(timestamp);
    const dateWithYear = cached.dateWithYear.format(timestamp);
    if (dateWithYear === cached.dateWithYear.format(nowMs)) return time;
    const sameYear = cached.year.format(timestamp) === cached.year.format(nowMs);
    return `${sameYear ? cached.date.format(timestamp) : dateWithYear} ${time}`;
  };
}

export const formatMessageTimestamp = createMessageTimeFormatter();
