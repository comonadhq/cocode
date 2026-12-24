import { type FocusEvent, useEffect, useRef } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";

interface FocusedControl {
  readonly element: HTMLElement;
  readonly section: HTMLElement | null;
}

/**
 * Single parent focus-fallback handler for settings sections, avoiding N per-item effects.
 * Moves focus to the owning section, else to `fallbackId`, when a focused control unmounts.
 */
export function useFocusFallback(fallbackId?: string) {
  const tracked = useRef<FocusedControl | null>(null);

  const onFocusCapture = useStableCallback((event: FocusEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const section = target.closest("section");
    if (section !== null || fallbackId !== undefined) {
      tracked.current = { element: target, section };
    }
  });

  const onBlurCapture = useStableCallback((event: FocusEvent<HTMLElement>) => {
    const current = tracked.current;
    if (current === null || event.target !== current.element) return;
    if (event.relatedTarget instanceof Node) {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        tracked.current = null;
      }
      return;
    }
    if (
      !current.element.matches(":disabled") &&
      current.element.getAttribute("aria-disabled") !== "true"
    ) {
      tracked.current = null;
    }
  });

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Moves DOM focus to the section when a focused control unmounts.
  useEffect(() => {
    const current = tracked.current;
    if (current === null || current.element.isConnected) return;
    tracked.current = null;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    const fallback = fallbackId === undefined ? null : document.getElementById(fallbackId);
    const target = current.section?.isConnected ? current.section : fallback;
    target?.focus({ preventScroll: true });
  });

  return { onFocusCapture, onBlurCapture };
}
