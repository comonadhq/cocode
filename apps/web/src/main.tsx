import "./i18n/initializeI18n";
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { trackKeyboardLayout } from "@cocode/shared/keyboardLayout";
import { hasCloudPublicConfig } from "./cloud/publicConfig";
import { isElectron } from "./env";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { initErrorReporting, reactRootErrorHandlers } from "./errorReporting";
import { whenLocaleReady } from "./i18n/runtime";
import { chunkLoadState } from "./lib/chunkReloadGuard";
import { takeWebAuthReturn } from "./auth/googleSignIn";
import { requiresSignInGate } from "./auth/signInGate";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";

const stopTrackingKeyboardLayout = trackKeyboardLayout();
import.meta.hot?.dispose(stopTrackingKeyboardLayout);

initErrorReporting();
const authReturn = takeWebAuthReturn();
const router = startAppServices();

// Hosted origins without sign-in configuration render nothing (fail closed).
const app = <AppRoot router={router} />;

const managedAuthShellModule = hasCloudPublicConfig()
  ? isElectron
    ? import("./components/clerk/ElectronManagedAuthShell")
    : import("./components/clerk/BrowserManagedAuthShell")
  : null;

const initialRouteLoad = router.load();
if (isElectron) {
  // Preload the /_chat route chunk while Electron's root auth check waits on the local server.
  const chatRoute = router.routesById["/_chat"];
  const { matchedRoutes } = router.getMatchedRoutes(router.state.location.pathname);
  if (matchedRoutes.includes(chatRoute)) {
    void router.loadRouteChunk(chatRoute)?.catch(() => undefined);
  }
}

export const startup = Promise.all([
  managedAuthShellModule?.then((module) => module.default) ?? null,
  // Chained so settings have usually hydrated; English resolves without a chunk load.
  initialRouteLoad.then(whenLocaleReady),
])
  .then(([ManagedAuthShell]) => {
    // Route chunk failures resolve router.load() and surface later through the error boundary.
    if (chunkLoadState.reloadScheduled) return;
    ReactDOM.createRoot(
      document.getElementById("root") as HTMLElement,
      reactRootErrorHandlers,
    ).render(
      <React.StrictMode>
        <AppAtomRegistryProvider>
          {ManagedAuthShell ? (
            <ManagedAuthShell authReturn={authReturn}>{app}</ManagedAuthShell>
          ) : requiresSignInGate(window.location.hostname, isElectron) ? null : (
            app
          )}
        </AppAtomRegistryProvider>
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    if (chunkLoadState.reloadScheduled) return;
    throw error;
  });
