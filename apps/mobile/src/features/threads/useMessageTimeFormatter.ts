import { requireOptionalNativeModule } from "expo";
import { useEffect, useMemo, useState } from "react";
import { AppState, Platform } from "react-native";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  createMessageTimeFormatter,
  currentMessageTimeZone,
  refreshMessageTimeZone,
} from "./messageTimestamp";

function readClockPreference() {
  if (Platform.OS !== "android") return undefined;
  return requireOptionalNativeModule<{ is24HourFormat?: () => boolean }>(
    "CoCodeNativeControls",
  )?.is24HourFormat?.();
}

export function useMessageTimeFormatter() {
  const locale = useFormattingLocale();
  const [settings, setSettings] = useState(() => ({
    is24Hour: readClockPreference(),
    timeZone: currentMessageTimeZone(),
  }));
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- reads OS clock settings on foreground
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      const next = { is24Hour: readClockPreference(), timeZone: refreshMessageTimeZone() };
      setSettings((current) =>
        current.is24Hour === next.is24Hour && current.timeZone === next.timeZone ? current : next,
      );
    });
    return () => subscription.remove();
  }, []);
  return useMemo(() => createMessageTimeFormatter(settings.is24Hour, locale), [settings, locale]);
}
