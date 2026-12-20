import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react-native";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import { environmentCatalog } from "../connection/catalog";
import { installAppIntents } from "../features/intents/intentsRuntime";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import {
  homeWidgetSourcesAtom,
  publishHomeWidgets,
  syncHomeWidgetEdits,
} from "./homeWidgetsRuntime";
import { createWidgetTheme } from "./widgetTheme";

const INITIAL_WIDGET_PUBLISH_DELAY_MS = 750;
const WIDGET_PUBLISH_DEBOUNCE_MS = 300;

export interface HomeWidgetsCoordinatorProps {
  /** Optional link opener; when provided, also installs App Intents from the coordinator. */
  readonly onOpenLink?: (href: string) => void;
}

/**
 * Publishes agent-authored Home Screen widgets to WidgetKit, drains interactive taps back to the
 * server on foreground return, and optionally runs the App Intents runtime.
 */
export function HomeWidgetsCoordinator({ onOpenLink }: HomeWidgetsCoordinatorProps) {
  const {
    themeMode,
    themeVariablesByAppearance,
    isReady: appearanceReady,
  } = useAppearancePreferences();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const homeWidgetSources = useAtomValue(homeWidgetSourcesAtom);
  const resolve = useMessages();
  const hasPublishedOnceRef = useRef(false);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- publishes agent-authored widgets and theme to the iOS widget store
  useEffect(() => {
    if (!catalog.isReady || !appearanceReady) return;
    const delay = hasPublishedOnceRef.current
      ? WIDGET_PUBLISH_DEBOUNCE_MS
      : INITIAL_WIDGET_PUBLISH_DELAY_MS;
    const timer = setTimeout(() => {
      hasPublishedOnceRef.current = true;
      try {
        publishHomeWidgets(
          homeWidgetSources,
          createWidgetTheme(themeMode, themeVariablesByAppearance),
          resolve,
        );
      } catch (error: unknown) {
        console.warn("Could not update custom home screen widgets", error);
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [
    catalog.isReady,
    appearanceReady,
    homeWidgetSources,
    themeMode,
    themeVariablesByAppearance,
    resolve,
  ]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- drains interactive widget taps when the app returns to foreground
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncHomeWidgetEdits();
    });
    return () => subscription.remove();
  }, []);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- installs App Intents bridge when the caller passes a link opener
  useEffect(() => {
    if (onOpenLink === undefined) return;
    return installAppIntents(onOpenLink);
  }, [onOpenLink]);

  return null;
}
