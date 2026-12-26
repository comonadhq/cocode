import { useLayoutEffect, useState } from "react";
import { Platform, Switch } from "react-native";

import { NativeSwitch } from "./NativeSwitch";
import type { ThemedSwitchProps } from "./NativeSwitch.types";

export type { ThemedSwitchProps } from "./NativeSwitch.types";

export function ThemedSwitch(props: ThemedSwitchProps) {
  if (Platform.OS === "android") {
    return <NativeSwitch {...props} />;
  }

  return <IosSwitch {...props} />;
}

// React Native resets the native switch if a list row still has its old value
// on the first commit after a tap.
function IosSwitch(props: ThemedSwitchProps) {
  const [picked, setPicked] = useState<{ readonly value: boolean } | null>(null);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- ends the picked value once its commit reached the native switch, so a refused change shows
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The next commit must take the caller's value again.
    if (picked !== null) setPicked(null);
  }, [picked]);
  return (
    <Switch
      {...props}
      value={picked?.value ?? props.value}
      onValueChange={(value) => {
        setPicked({ value });
        void props.onValueChange?.(value);
      }}
      ios_backgroundColorClassName="accent-switch-inactive-track"
      trackColorOffClassName="accent-switch-inactive-track"
      trackColorOnClassName="accent-switch-active-track"
    />
  );
}
