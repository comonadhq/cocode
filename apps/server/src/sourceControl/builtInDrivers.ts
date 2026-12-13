import type { SourceControlProviderKind } from "@cocode/contracts";
import type {
  SourceControlDriver,
  SourceControlDriverInstance,
} from "@cocode/source-control-core/server/driver";
import * as SourceControlRateLimit from "@cocode/source-control-core/server/SourceControlRateLimit";
import * as FeatureFlags from "@cocode/shared/FeatureFlags";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerSourceControlHost from "./ServerSourceControlHost.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

export class SourceControlDrivers extends Context.Service<
  SourceControlDrivers,
  {
    readonly kinds: ReadonlyArray<SourceControlProviderKind>;
    readonly get: (
      kind: SourceControlProviderKind,
    ) => Effect.Effect<SourceControlDriverInstance | null>;
    readonly loaded: () => ReadonlyArray<SourceControlDriverInstance>;
  }
>()("cocode/sourceControl/builtInDrivers/SourceControlDrivers") {}

export function fromInstances(
  instances: ReadonlyArray<SourceControlDriverInstance>,
): SourceControlDrivers["Service"] {
  const byKind = new Map(instances.map((instance) => [instance.sourceControl.kind, instance]));
  return {
    kinds: [...byKind.keys()],
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    loaded: () => instances,
  };
}

type DriverImport = () => Promise<{ readonly driver: SourceControlDriver }>;

const DRIVERS: Readonly<Record<string, DriverImport>> = {
  github: () => import("@cocode/source-control-github/server/driver"),
  "cursor-origin": () => import("@cocode/source-control-cursor-origin/server/driver"),
  gitlab: () => import("@cocode/source-control-gitlab/server/driver"),
  gitcafe: () => import("@cocode/source-control-gitcafe/server/driver"),
  "tanstack-source": () => import("@cocode/source-control-tanstack-source/server/driver"),
  forgejo: () => import("@cocode/source-control-forgejo/server/driver"),
  bitbucket: () => import("@cocode/source-control-bitbucket/server/driver"),
  "azure-devops": () => import("@cocode/source-control-azure-devops/server/driver"),
};

/** Drivers offered only while their feature flag is on. */
const FLAGGED_DRIVERS: Readonly<Record<string, "tanstackSource">> = {
  "tanstack-source": "tanstackSource",
};

export const make = Effect.gen(function* () {
  const flags = yield* FeatureFlags.FeatureFlags;
  const serverScope = yield* Effect.scope;
  const loaded = new Map<SourceControlProviderKind, SourceControlDriverInstance>();

  const build = Effect.fn("SourceControlDrivers.build")(function* (
    kind: SourceControlProviderKind,
    load: DriverImport,
  ) {
    const { driver } = yield* Effect.promise(load);
    const scope = yield* Scope.fork(serverScope);
    const instance = yield* driver.make.pipe(
      Scope.provide(scope),
      Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, exit))),
    );
    loaded.set(kind, instance);
    return instance;
  });
  const builds = yield* Cache.makeWith(
    (driver: { readonly kind: SourceControlProviderKind; readonly load: DriverImport }) =>
      build(driver.kind, driver.load),
    {
      capacity: Number.POSITIVE_INFINITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  const drivers = new Map<
    SourceControlProviderKind,
    { readonly kind: SourceControlProviderKind; readonly load: DriverImport }
  >();
  for (const { kind } of sourceControlDefinitions.definitions) {
    const load = DRIVERS[kind];
    const flag = FLAGGED_DRIVERS[kind];
    if (load !== undefined && (flag === undefined || flags[flag]))
      drivers.set(kind, { kind, load });
  }
  const kinds = [...drivers.keys()];

  return SourceControlDrivers.of({
    kinds,
    get: Effect.fn("SourceControlDrivers.get")(function* (kind) {
      const driver = drivers.get(kind);
      return driver === undefined ? null : yield* Cache.get(builds, driver);
    }),
    loaded: () => kinds.flatMap((kind) => loaded.get(kind) ?? []),
  });
});

export const layer = Layer.effect(SourceControlDrivers, make).pipe(
  Layer.provideMerge(ServerSourceControlHost.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);
