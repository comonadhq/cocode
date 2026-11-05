import type { TrustedDistillQualification } from "@cocode/shared/sharedContext/routine";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export class DistillQualifications extends Context.Service<
  DistillQualifications,
  {
    readonly entries: ReadonlyArray<TrustedDistillQualification>;
    readonly executionContext: "production" | "test";
  }
>()("cocode-relay/sharedContext/DistillQualifications") {}

export const layer = Layer.succeed(
  DistillQualifications,
  DistillQualifications.of({ entries: [], executionContext: "production" }),
);
