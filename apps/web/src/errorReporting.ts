import { SENTRY_DSN } from "@cocode/shared/sentry";
import * as Sentry from "@sentry/react";

import { isElectron } from "./env";

// Errors only: no PII, no tracing, no replays. Off in dev builds.
export function initErrorReporting(): void {
  if (import.meta.env.DEV) return;
  Sentry.init({
    dsn: import.meta.env.VITE_SENTRY_DSN || (isElectron ? SENTRY_DSN.desktop : SENTRY_DSN.web),
    environment: import.meta.env.VITE_HOSTED_APP_CHANNEL || "production",
    release: import.meta.env.APP_VERSION,
    sendDefaultPii: false,
    tracesSampleRate: 0,
  });
}
