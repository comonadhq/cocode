import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { DistillRestriction } from "@cocode/contracts/sharedContext";

export class DistillUnavailableError extends Schema.TaggedError<DistillUnavailableError>()(
  "DistillUnavailableError",
  {
    reason: Schema.Literals([
      "model-unavailable",
      "restriction-unverifiable",
      "input-too-large",
      "timeout",
      "output-too-large",
      "process-failed",
    ]),
    detail: Schema.String,
  },
) {}

export interface DistillRequest {
  readonly model: string;
  readonly prompt: string;
  readonly maxOutputBytes: number;
  readonly timeoutMs: number;
}

/**
 * A provider driver's text-only distillation runner. `enforced` lists the restrictions that
 * the driver proves on every run. A missing restriction makes the routine profile ineligible.
 * `run` uses `model` exactly and fails with `model-unavailable` instead of falling back.
 */
export interface DistillDriver {
  readonly enforced: ReadonlySet<DistillRestriction>;
  readonly maxInputBytes: number;
  readonly availableModels: Effect.Effect<ReadonlySet<string>, DistillUnavailableError>;
  readonly run: (request: DistillRequest) => Effect.Effect<string, DistillUnavailableError>;
}
