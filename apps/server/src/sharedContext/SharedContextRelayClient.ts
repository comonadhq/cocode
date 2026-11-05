import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type {
  BindingView,
  ClaimRequest,
  ClaimResult,
  HydrateRequest,
  HydrateResult,
  PublicationEnvelope,
  PublicationReceipt,
  PullRequest,
  PullResult,
  RenewClaimRequest,
  RenewClaimResult,
  SnapshotPage,
  SnapshotRequest,
  StagedChunk,
} from "@cocode/contracts/sharedContext";

export const RelayCallFailure = Schema.Literals([
  "relay-unreachable",
  "authority-revoked",
  "relink-required",
  "not-enabled",
  "recovery-hold",
  "protocol-error",
]);
export type RelayCallFailure = typeof RelayCallFailure.Type;

export class SharedContextRelayCallError extends Schema.TaggedError<SharedContextRelayCallError>()(
  "SharedContextRelayCallError",
  {
    operation: Schema.String,
    failure: RelayCallFailure,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Shared-context relay call '${this.operation}' failed: ${this.failure}.`;
  }
}

/**
 * Environment calls to the relay. The production adapter authenticates with the relay
 * environment credential only. It classifies failures so that an unreachable relay
 * stays distinct from a lost account binding.
 */
export class SharedContextRelayClient extends Context.Service<
  SharedContextRelayClient,
  {
    readonly binding: Effect.Effect<BindingView, SharedContextRelayCallError>;
    readonly stageChunk: (
      chunk: StagedChunk,
    ) => Effect.Effect<boolean, SharedContextRelayCallError>;
    readonly publish: (
      envelope: PublicationEnvelope,
    ) => Effect.Effect<PublicationReceipt, SharedContextRelayCallError>;
    readonly pull: (request: PullRequest) => Effect.Effect<PullResult, SharedContextRelayCallError>;
    readonly snapshot: (
      request: SnapshotRequest,
    ) => Effect.Effect<SnapshotPage, SharedContextRelayCallError>;
    readonly hydrate: (
      request: HydrateRequest,
    ) => Effect.Effect<HydrateResult, SharedContextRelayCallError>;
    readonly claim: (
      request: ClaimRequest,
    ) => Effect.Effect<ClaimResult, SharedContextRelayCallError>;
    readonly renewClaim: (
      request: RenewClaimRequest,
    ) => Effect.Effect<RenewClaimResult, SharedContextRelayCallError>;
  }
>()("cocode/sharedContext/SharedContextRelayClient") {}
