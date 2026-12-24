import { type PhoneRow, phoneUpdated } from "@cocode/client-runtime/relay";
import type { TimestampFormat } from "@cocode/contracts/settings";
import type { M } from "gt-react";

import { resolveHour12 } from "../../../timestampFormat";

export function phoneUpdatedAt(
  phone: Pick<PhoneRow, "updatedAt">,
  locale: string | undefined,
  timestampFormat: TimestampFormat,
  resolve: M,
): string {
  const formatTime = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? null
      : new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
          hour12: resolveHour12(timestampFormat),
        }).format(date);
  };
  return phoneUpdated(phone, formatTime, resolve);
}
