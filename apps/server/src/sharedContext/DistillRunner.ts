import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type {
  DistillOffer,
  DistillProfile,
  InputOutcome,
  SourceClass,
  SourceUnitId,
} from "@cocode/contracts/sharedContext";
import type { DistillUnavailableError } from "@cocode/provider-core/server/distill";
import type { ParsedCandidate } from "@cocode/shared/sharedContext/authority";
import type { ProfileCheck } from "@cocode/shared/sharedContext/routine";

export interface DistillInput {
  readonly sourceUnitId: SourceUnitId;
  readonly sourceClass: SourceClass;
  readonly maskedText: string;
}

export interface DistillOutput {
  readonly candidates: ReadonlyArray<ParsedCandidate>;
  readonly outcomes: ReadonlyArray<InputOutcome>;
}

/**
 * Runs day dream generation on one exact profile. `offerFor` compares the profile with the
 * local provider drivers and returns no offer when any required restriction is unproven.
 * `distill` never selects another provider or model.
 */
export class DistillRunner extends Context.Service<
  DistillRunner,
  {
    readonly offerFor: (profile: DistillProfile | null) => Effect.Effect<{
      readonly check: ProfileCheck;
      readonly offer: DistillOffer | null;
    }>;
    readonly distill: (input: {
      readonly profile: DistillProfile;
      readonly inputs: ReadonlyArray<DistillInput>;
    }) => Effect.Effect<DistillOutput, DistillUnavailableError>;
  }
>()("cocode/sharedContext/DistillRunner") {}

const todo = (operation: string) =>
  Effect.die(new Error(`DistillRunner.${operation} is not implemented`));

const make = Effect.sync(() =>
  DistillRunner.of({
    offerFor: Effect.fn("DistillRunner.offerFor")(function* (_profile) {
      return yield* todo("offerFor");
    }),
    distill: Effect.fn("DistillRunner.distill")(function* (_input) {
      return yield* todo("distill");
    }),
  }),
);

export const layer = Layer.effect(DistillRunner, make);
