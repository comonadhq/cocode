// Must stay first: the render counter wraps the DevTools hook before any React commit.
import "./src/features/development/render-counter-entry";
import { SENTRY_DSN } from "@cocode/shared/sentry";
import * as Sentry from "@sentry/react-native";
import "./src/features/files/text-decoder-polyfill";
import { registerRootComponent } from "expo";
import Constants from "expo-constants";
import "react-native-gesture-handler";
import { LogBox } from "react-native";
import { featureFlags } from "react-native-screens";

import "./src/i18n/intl-polyfills";
import App from "./src/App";

// Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
featureFlags.experiment.synchronousScreenUpdatesEnabled = true;

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  LogBox.ignoreAllLogs();
}

// Crash and error reporting for release builds. No PII, no performance tracing.
Sentry.init({
  dsn: process.env.EXPO_PUBLIC_SENTRY_DSN || SENTRY_DSN.ios,
  enabled: !__DEV__ && process.env.EXPO_PUBLIC_SHOWCASE !== "1",
  environment:
    typeof Constants.expoConfig?.extra?.appVariant === "string"
      ? Constants.expoConfig.extra.appVariant
      : "production",
  sendDefaultPii: false,
  tracesSampleRate: 0,
});

registerRootComponent(Sentry.wrap(App));
