import type { ComponentRef, RefObject } from "react";
import { AccessibilityInfo, type View } from "react-native";

export function moveAccessibilityFocus(target: RefObject<ComponentRef<typeof View> | null>): void {
  if (target.current) AccessibilityInfo.sendAccessibilityEvent(target.current, "focus");
}
