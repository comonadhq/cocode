import { requireOptionalNativeModule } from "expo";
import { useEffect, useMemo, useState } from "react";
import { AppState, Platform } from "react-native";
import { createMessageTimeFormatter, formatMessageTimestamp } from "./messageTimestamp";

function readClockPreference() {
  if (Platform.OS !== "android") return undefined;
  return requireOptionalNativeModule<{ is24HourFormat?: () => boolean }>(
    "CoCodeNativeControls",
  )?.is24HourFormat?.();
}

export function useMessageTimeFormatter() {
  const [is24Hour, setIs24Hour] = useState(readClockPreference);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- reads the native setting when Android returns to the foreground
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setIs24Hour(readClockPreference());
    });
    return () => subscription.remove();
  }, []);
  return useMemo(
    () => (is24Hour === undefined ? formatMessageTimestamp : createMessageTimeFormatter(is24Hour)),
    [is24Hour],
  );
}
