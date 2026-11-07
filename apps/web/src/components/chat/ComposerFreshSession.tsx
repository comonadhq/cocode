import { EraserIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function freshSessionBannerItem(onUndo: () => void): ComposerBannerStackItem {
  return {
    id: "fresh-session",
    variant: "info",
    icon: <EraserIcon />,
    title: "Your next message starts a fresh session",
    description:
      "Earlier messages stay visible without transcript replay. Enabled shared context remains available.",
    dismissLabel: "Keep the current session",
    onDismiss: onUndo,
  };
}
