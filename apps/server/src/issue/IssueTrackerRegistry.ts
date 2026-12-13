import type { HttpClient } from "effect/http";
import type { IssueTrackerHost } from "@cocode/source-control-core/server/IssueTrackerHost";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { IssueTrackerKind, SourceControlProviderKind } from "@cocode/contracts";
import {
  isStandaloneIssueTracker,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@cocode/source-control-core/server/IssueTracker";

import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as IssueTrackerHostLive from "./IssueTrackerHostLive.ts";

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  {
    /** Null for a kind with no implementation, which the service reports as unsupported. */
    readonly get: (kind: IssueTrackerKind) => Effect.Effect<IssueTrackerApi | null>;
    /** The trackers a user connects with a credential of their own, in registration order. */
    readonly standalone: Effect.Effect<ReadonlyArray<StandaloneIssueTrackerApi>>;
    readonly standaloneKinds: ReadonlyArray<IssueTrackerKind>;
  }
>()("cocode/issue/IssueTrackerRegistry") {}

/** Exported for tests, which stand a registry up from trackers they supply themselves. */
export function fromTrackers(
  trackers: ReadonlyArray<IssueTrackerApi>,
): IssueTrackerRegistry["Service"] {
  const byKind = new Map(trackers.map((tracker) => [tracker.kind, tracker]));
  const standalone = trackers.filter(isStandaloneIssueTracker);
  return {
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    standalone: Effect.succeed(standalone),
    standaloneKinds: standalone.map((tracker) => tracker.kind),
  };
}

/** Trackers that are not a git host's own. Each signs requests with a credential from Settings. */
const STANDALONE_TRACKERS = new Map<
  IssueTrackerKind,
  () => Promise<{
    readonly make: Effect.Effect<
      StandaloneIssueTrackerApi,
      never,
      IssueTrackerHost | HttpClient.HttpClient
    >;
  }>
>([
  [IssueTrackerKind.make("linear"), () => import("@cocode/issue-tracker-linear/server/driver")],
  [IssueTrackerKind.make("jira"), () => import("@cocode/issue-tracker-jira/server/driver")],
]);

const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  const standaloneKinds = [...STANDALONE_TRACKERS.keys()];
  const trackers = yield* Cache.makeWith(
    (kind: IssueTrackerKind) => {
      const load = STANDALONE_TRACKERS.get(kind);
      if (load === undefined) return Effect.die(new Error(`Unregistered tracker ${kind}`));
      return Effect.promise(load).pipe(Effect.flatMap((module) => module.make));
    },
    {
      capacity: Number.POSITIVE_INFINITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  return IssueTrackerRegistry.of({
    get: Effect.fn("IssueTrackerRegistry.get")((kind) =>
      STANDALONE_TRACKERS.has(kind)
        ? Cache.get(trackers, kind)
        : drivers
            .get(SourceControlProviderKind.make(kind))
            .pipe(Effect.map((instance) => instance?.issues ?? null)),
    ),
    standalone: Effect.forEach(standaloneKinds, (kind) => Cache.get(trackers, kind)),
    standaloneKinds,
  });
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(Layer.merge(BuiltInDrivers.layer, IssueTrackerHostLive.layer)),
);
