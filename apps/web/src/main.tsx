import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { hasCloudPublicConfig } from "./cloud/publicConfig";
import { isElectron } from "./env";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { initErrorReporting, reactRootErrorHandlers } from "./errorReporting";
import { reloadOnceForChunkLoadError } from "./lib/chunkReloadGuard";
import { requiresSignInGate } from "./auth/signInGate";
import { whenLocaleReady } from "./i18n/runtime";

initErrorReporting();
const router = startAppServices();

let reloadScheduled = false;
window.addEventListener("vite:preloadError", (event) => {
  if (reloadOnceForChunkLoadError()) {
    reloadScheduled = true;
    event.preventDefault();
  }
});

// Hosted origins without sign-in configuration render nothing (fail closed).
const app = <AppRoot router={router} />;

const managedAuthShellModule = hasCloudPublicConfig()
  ? isElectron
    ? import("./components/clerk/ElectronManagedAuthShell")
    : import("./components/clerk/BrowserManagedAuthShell")
  : null;

export const startup = Promise.all([
  managedAuthShellModule?.then((module) => module.default) ?? null,
  router.load().then(whenLocaleReady),
])
  .then(([ManagedAuthShell]) => {
    // Route chunk failures resolve router.load() and surface later through the error boundary.
    if (reloadScheduled) return;
    ReactDOM.createRoot(
      document.getElementById("root") as HTMLElement,
      reactRootErrorHandlers,
    ).render(
      <React.StrictMode>
        {ManagedAuthShell ? (
          <ManagedAuthShell>{app}</ManagedAuthShell>
        ) : requiresSignInGate(window.location.hostname, isElectron) ? null : (
          app
        )}
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    if (reloadScheduled) return;
    throw error;
  });
