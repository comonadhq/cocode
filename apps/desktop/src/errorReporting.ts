import { SENTRY_DSN } from "@cocode/shared/sentry";
import * as Sentry from "@sentry/electron/main";
import * as Electron from "electron";

// Main-process crashes and errors for packaged builds only. The renderer reports through @sentry/react.
if (Electron.app.isPackaged) {
  Sentry.init({
    dsn: process.env.COCODE_SENTRY_DSN || SENTRY_DSN.desktop,
    release: Electron.app.getVersion(),
    sendDefaultPii: false,
    tracesSampleRate: 0,
  });
}
