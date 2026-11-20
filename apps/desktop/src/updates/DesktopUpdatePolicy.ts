import { managedUpdatesMessage } from "@cocode/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";

export interface UpdatePolicy {
  readonly offReason: string | null;
}

export class DesktopUpdatePolicy extends Context.Service<DesktopUpdatePolicy, UpdatePolicy>()(
  "@cocode/desktop/updates/DesktopUpdatePolicy",
) {}

const unmanagedUpdatePolicy: UpdatePolicy = { offReason: null };

const { logInfo, logError } = DesktopObservability.makeComponentLogger("desktop-update-policy");

const make = Effect.gen(function* () {
  return yield* (yield* DesktopManagedPolicy.DesktopManagedPolicy).read.pipe(
    Effect.flatMap((found) =>
      found === undefined || found.document.limits?.updates?.mode !== "off"
        ? Effect.succeed(unmanagedUpdatePolicy)
        : logInfo("managed policy turns updates off", { source: found.source }).pipe(
            Effect.as({ offReason: managedUpdatesMessage(found.document.organization) }),
          ),
    ),
    Effect.catchTags({
      ManagedPolicyFileError: (error) =>
        logError("updates are off because the managed policy cannot be used", {
          path: error.path,
          reason: error.reason,
        }).pipe(
          Effect.as({
            offReason: `Updates are off because CoCode cannot use the managed policy at ${error.path}. Contact your administrator.`,
          }),
        ),
    }),
  );
});

export const layer = Layer.effect(DesktopUpdatePolicy, make);

export const layerTest = (policy: UpdatePolicy = unmanagedUpdatePolicy) =>
  Layer.succeed(DesktopUpdatePolicy, policy);
