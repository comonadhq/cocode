import type { PlatformOSType } from "react-native";

export function formSheetDetents(
  os: PlatformOSType,
  initialDetent: number,
  androidExpandedDetent = 0.92,
) {
  if (os !== "ios") return [initialDetent, androidExpandedDetent];
  // The Duo moves its status bar at full height. Dragging between adjacent stops there can loop in UIKit layout.
  return initialDetent > 0.9 ? [1] : [initialDetent, 1];
}
