import { use, useState, useSyncExternalStore } from "react";

import { OwnerWindowContext } from "../lib/ownerWindow";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";

function layoutForWindow(view: Window | null) {
  const media = view?.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  let sheet = media?.matches ?? false;
  function subscribe(notify: () => void) {
    if (!view || !media) return () => {};
    const update = () => {
      if (view.document.fullscreenElement) return;
      sheet = media.matches;
      notify();
    };
    media.addEventListener("change", update);
    view.document.addEventListener("fullscreenchange", update);
    update();
    return () => {
      media.removeEventListener("change", update);
      view.document.removeEventListener("fullscreenchange", update);
    };
  }
  return { view, subscribe, getSnapshot: () => sheet };
}

export function useRightPanelSheetLayout(): boolean {
  const view = use(OwnerWindowContext) ?? (typeof window === "undefined" ? null : window);
  const [layout, setLayout] = useState(() => layoutForWindow(view));
  if (layout.view !== view) setLayout(layoutForWindow(view));
  return useSyncExternalStore(layout.subscribe, layout.getSnapshot, () => false);
}
