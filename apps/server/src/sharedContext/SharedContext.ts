import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { ProjectId, ProviderDriverKind, ThreadId } from "@cocode/contracts";
import type {
  AccountId,
  AccountRevision,
  ControlRequestId,
  ImportPreviewId,
  ProviderRootId,
  SharedProjectId,
  UserControlCommand,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import type {
  BriefAudience,
  DeliveredRef,
  EnvelopeSpec,
  RetrievalQuery,
  RetrievalResult,
  SelectedBrief,
} from "@cocode/shared/sharedContext/brief";
import type { DiscoveryOutcome, PreviewEntry } from "@cocode/shared/sharedContext/importArtifacts";
import type { PartitionHoldReason, PartitionMode } from "@cocode/shared/sharedContext/sync";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

export class SharedContextStoreError extends Schema.TaggedError<SharedContextStoreError>()(
  "SharedContextStoreError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Shared-context local state failed during '${this.operation}'.`;
  }
}

export type SharedContextAvailability =
  | { readonly kind: "signed-out" }
  | { readonly kind: "relink-required" }
  | { readonly kind: "held"; readonly accountId: AccountId; readonly reason: PartitionHoldReason }
  | {
      readonly kind: "active";
      readonly accountId: AccountId;
      readonly mode: PartitionMode;
      readonly lastSyncedRevision: AccountRevision | null;
    };

export interface ProjectSharedContextStatus {
  readonly projectId: ProjectId;
  readonly availability: SharedContextAvailability;
  readonly link:
    | { readonly kind: "unlinked" }
    | {
        readonly kind: "linked";
        readonly sharedProjectId: SharedProjectId;
        readonly captureEnabled: boolean;
      };
  readonly uploads: {
    readonly pending: number;
    readonly held: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
    readonly rejected: number;
  };
}

export const DeliveryId = Schema.String.pipe(Schema.brand("SharedContextDeliveryId"));
export type DeliveryId = typeof DeliveryId.Type;

export interface TurnContextRequest {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly driver: ProviderDriverKind;
  readonly turnKind: "ordinary" | "native-command";
  readonly audience: BriefAudience;
  readonly branch: string | null;
  readonly explicitWorkScope: WorkScopeId | null;
  readonly envelope: EnvelopeSpec;
  readonly maxBytes: number;
}

/** What turn start does with shared context. Only `deliver` puts text into the provider payload. */
export type TurnContextDecision =
  | {
      readonly kind: "deliver";
      readonly deliveryId: DeliveryId;
      readonly text: string;
      readonly delivered: ReadonlyArray<DeliveredRef>;
    }
  | { readonly kind: "defer"; readonly deliveryId: DeliveryId; readonly reason: "native-command" }
  | {
      readonly kind: "none";
      readonly reason: "already-delivered" | "not-linked" | "exposure-off" | "signed-out";
    }
  | {
      readonly kind: "unavailable";
      readonly deliveryId: DeliveryId;
      readonly reason:
        | Extract<SelectedBrief, { kind: "unavailable" }>["reason"]
        | "no-cache"
        | "partition-held";
    };

export type DeliveryEvent =
  | { readonly kind: "sent"; readonly deliveryId: DeliveryId }
  | { readonly kind: "send-refused"; readonly deliveryId: DeliveryId }
  | { readonly kind: "provider-reset"; readonly threadId: ThreadId };

export type RetrievalOutcome =
  | RetrievalResult
  | {
      readonly kind: "unavailable-for-caller";
      readonly reason: "external-client" | "peer-link" | "no-thread";
    }
  | {
      readonly kind: "context-unavailable";
      readonly reason: "not-linked" | "exposure-off" | "partition-held" | "no-cache";
    };

export type ProposalOutcome =
  | { readonly kind: "pending-user-decision"; readonly requestId: ControlRequestId }
  | { readonly kind: "queued-until-online" }
  | {
      readonly kind: "unavailable-for-caller";
      readonly reason: "external-client" | "peer-link" | "no-thread";
    };

export interface ImportPreviewView {
  readonly previewId: ImportPreviewId;
  readonly rootId: ProviderRootId;
  readonly entries: ReadonlyArray<PreviewEntry>;
  readonly outcomes: ReadonlyArray<DiscoveryOutcome>;
}

export type LocalDeletionDisclosure =
  | { readonly kind: "no-shared-history" }
  | {
      readonly kind: "shared-history-retained";
      readonly sharedProjectId: SharedProjectId;
      readonly sourceUnits: number;
      readonly deletionControl: "account-controls";
    };

/**
 * Environment-side shared context. It captures committed work, synchronizes the account cache,
 * prepares turn briefs, serves thread retrieval and imports reviewed previews.
 * It never applies a protected control: agents can only open a user request.
 */
export class SharedContext extends Context.Service<
  SharedContext,
  {
    readonly status: (input: {
      readonly projectId: ProjectId;
    }) => Effect.Effect<ProjectSharedContextStatus, SharedContextStoreError>;
    readonly prepareTurnContext: (
      request: TurnContextRequest,
    ) => Effect.Effect<TurnContextDecision, SharedContextStoreError>;
    readonly recordDelivery: (event: DeliveryEvent) => Effect.Effect<void, SharedContextStoreError>;
    readonly retrieve: (
      scope: McpInvocationScope,
      query: RetrievalQuery,
    ) => Effect.Effect<RetrievalOutcome, SharedContextStoreError>;
    readonly propose: (
      scope: McpInvocationScope,
      command: UserControlCommand,
    ) => Effect.Effect<ProposalOutcome, SharedContextStoreError>;
    readonly previewImport: (input: {
      readonly rootId: ProviderRootId;
    }) => Effect.Effect<ImportPreviewView, SharedContextStoreError>;
    readonly localDeletionEffect: (
      target:
        | { readonly kind: "thread"; readonly threadId: ThreadId }
        | { readonly kind: "project"; readonly projectId: ProjectId },
    ) => Effect.Effect<LocalDeletionDisclosure, SharedContextStoreError>;
    readonly removeHeldPartition: (input: {
      readonly accountId: AccountId;
    }) => Effect.Effect<void, SharedContextStoreError>;
  }
>()("cocode/sharedContext/SharedContext") {}

const todo = (operation: string) =>
  Effect.die(new Error(`SharedContext.${operation} is not implemented`));

const make = Effect.sync(() =>
  SharedContext.of({
    status: Effect.fn("SharedContext.status")(function* (_input) {
      return yield* todo("status");
    }),
    prepareTurnContext: Effect.fn("SharedContext.prepareTurnContext")(function* (_request) {
      return yield* todo("prepareTurnContext");
    }),
    recordDelivery: Effect.fn("SharedContext.recordDelivery")(function* (_event) {
      return yield* todo("recordDelivery");
    }),
    retrieve: Effect.fn("SharedContext.retrieve")(function* (_scope, _query) {
      return yield* todo("retrieve");
    }),
    propose: Effect.fn("SharedContext.propose")(function* (_scope, _command) {
      return yield* todo("propose");
    }),
    previewImport: Effect.fn("SharedContext.previewImport")(function* (_input) {
      return yield* todo("previewImport");
    }),
    localDeletionEffect: Effect.fn("SharedContext.localDeletionEffect")(function* (_target) {
      return yield* todo("localDeletionEffect");
    }),
    removeHeldPartition: Effect.fn("SharedContext.removeHeldPartition")(function* (_input) {
      return yield* todo("removeHeldPartition");
    }),
  }),
);

export const layer = Layer.effect(SharedContext, make);
