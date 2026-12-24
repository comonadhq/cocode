import type { ThreadId, TurnItemId } from "@cocode/contracts/baseSchemas";
import type { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import type {
  EvidenceRef,
  RecordRef,
  SourceClass,
  SourceUnitManifest,
} from "@cocode/contracts/sharedContext";
import type { DispatchSegment } from "@cocode/shared/sharedContext/capture";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface SourceObservation {
  readonly threadId: ThreadId;
  readonly driver: ProviderDriverKind;
  readonly sourceKey: string;
  readonly ordinal: number;
  readonly text: string;
  readonly sourceClass: SourceClass;
  readonly turnItemId?: TurnItemId;
  readonly segments?: ReadonlyArray<DispatchSegment>;
  readonly copiedFrom?: ReadonlyArray<RecordRef>;
  readonly copiedSources?: ReadonlyArray<EvidenceRef>;
  readonly observation?: SourceUnitManifest["observation"];
  readonly droppedBytes?: number;
  readonly gapReason?:
    | "cocode-truncated"
    | "truncated-upstream"
    | "unavailable-source"
    | "unsupported-format";
}

export type SourceCaptureResult =
  | { readonly kind: "captured"; readonly units: number }
  | { readonly kind: "gap"; readonly reason: "capture-paused" | "not-captured" }
  | { readonly kind: "inactive" };

export class SourceCaptureError extends Schema.TaggedError<SourceCaptureError>()(
  "SourceCaptureError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export class SourceCapture extends Context.Service<
  SourceCapture,
  {
    readonly record: (
      observation: SourceObservation,
    ) => Effect.Effect<SourceCaptureResult, SourceCaptureError>;
  }
>()("@cocode/provider-core/server/SourceCapture") {}
