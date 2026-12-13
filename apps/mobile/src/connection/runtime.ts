import { Connection } from "@cocode/client-runtime/connection";
import { ShellSnapshotLoader } from "@cocode/client-runtime/state/shell";
import { PullRequestDiffLoader } from "@cocode/client-runtime/state/pull-requests";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@cocode/client-runtime/state/threads";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import type { FoundationHotModule } from "../lib/foundation-fast-refresh";
import * as Runtime from "../lib/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import * as BackgroundActivity from "./background-activity";
import * as ConnectionPlatform from "./platform";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

const layerProvidedConnectionPlatform = ConnectionPlatform.layer.pipe(Layer.provide(Runtime.layer));

const layerSnapshotLoader = Layer.mergeAll(
  PullRequestDiffLoader.layer,
  BoundedThreadSnapshotLoader.layer,
  ShellSnapshotLoader.layer,
  ThreadHistoryController.layer,
);

type ConnectionLayerSource =
  | typeof Connection.layer
  | typeof layerSnapshotLoader
  | typeof Runtime.layer
  | typeof ConnectionPlatform.layer
  | typeof BackgroundActivity.layerObserver
  | typeof BackgroundActivity.layerReporter;

const layerProvidedClientConnection = layerSnapshotLoader.pipe(
  Layer.provideMerge(
    Connection.layerWithOptions({
      omitKeybindings: true,
      sparseSettings: true,
      usageLimitSources: true,
      hostPressure: true,
      usageLimitsCommand: true,
      providerCatalogsOnDemand: true,
      providerCatalogDigests: true,
      providerStatusDeltas: true,
      modelCapabilityProfiles: true,
      discoveryDeltas: true,
      checkStampDeltas: true,
      // Halves idle pings. The timeout is checked on ping ticks, after an unanswered ping
      // and 15 s with no frame: within 25 s of the last frame (20 s at the 5 s default),
      // and a host stalled for 10 s can lose the socket (15 s at the default).
      pingInterval: "10 seconds",
    }),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      Runtime.layer,
      layerProvidedConnectionPlatform,
      BackgroundActivity.layerObserver,
    ),
  ),
);

const layerConnection = BackgroundActivity.layerReporter.pipe(
  Layer.provideMerge(layerProvidedClientConnection),
);

type RetainedConnectionRuntime = {
  readonly layerAtom: Atom.Writable<typeof layerConnection>;
  readonly runtime: Atom.AtomRuntime<
    Layer.Success<typeof layerConnection>,
    Layer.Error<typeof layerConnection>
  >;
};

declare global {
  var __cocodeMobileConnectionRuntime: RetainedConnectionRuntime | undefined;
}

const hotModule =
  typeof __DEV__ !== "undefined" && __DEV__ && typeof module !== "undefined"
    ? module.hot
    : undefined;
const retained =
  hotModule === undefined
    ? undefined
    : (globalThis.__cocodeMobileConnectionRuntime ??= (() => {
        const layerAtom = Atom.make(layerConnection);
        return { layerAtom, runtime: Atom.runtime((get) => get(layerAtom)) };
      })());

if (retained) appAtomRegistry.set(retained.layerAtom, layerConnection);
hotModule?.accept();

export const connectionAtomRuntime: Atom.AtomRuntime<
  Layer.Success<ConnectionLayerSource>,
  Layer.Error<ConnectionLayerSource>
> = retained?.runtime ?? Atom.runtime(layerConnection);
