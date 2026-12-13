import { runAtomCommand } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isAppActive, subscribeAppState } from "../lib/appState";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { installGatedSubscriptionUsageRefresh } from "./subscriptionUsageWidgetGate";
import { subscriptionUsageWidgetPresence } from "./subscriptionUsageWidgetPresence";

const shellSettledAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const shell = get(environmentShell.stateValueAtom(environmentId));
    return shell.status === "live" || Option.isSome(shell.error);
  }),
);

const refreshableEnvironmentsAtom = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom)]
    .filter(
      ([environmentId, presentation]) =>
        presentation.connection.phase === "connected" && get(shellSettledAtom(environmentId)),
    )
    .map(([environmentId]) => environmentId),
);

export function installSubscriptionUsageRefresh(): () => void {
  return installGatedSubscriptionUsageRefresh({
    isAppActive,
    isCatalogReady: () => appAtomRegistry.get(environmentCatalog.catalogValueAtom).isReady,
    getRefreshableEnvironments: () => appAtomRegistry.get(refreshableEnvironmentsAtom),
    refreshEnvironment: (environmentId: EnvironmentId) =>
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.refreshProviders,
        { environmentId, input: { limitsOnly: true } },
        { label: serverEnvironment.refreshProviders.label, reportFailure: false },
      ),
    subscribeCatalog: (onChange) =>
      appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, onChange),
    subscribeEnvironments: (onChange) =>
      appAtomRegistry.subscribe(refreshableEnvironmentsAtom, onChange, { immediate: true }),
    subscribeAppState,
    widgetPresence: subscriptionUsageWidgetPresence,
  });
}
