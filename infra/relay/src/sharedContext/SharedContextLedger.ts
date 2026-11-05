import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { EnvironmentId } from "@cocode/contracts";
import type { RelayClientPrincipal } from "@cocode/contracts/relay";
import {
  AccountId,
  type AccountQuery,
  type AccountQueryResult,
  type AccountRevision,
  type BindingView,
  type ClaimRequest,
  type ClaimResult,
  type ControlEnvelope,
  type ControlReceipt,
  type EntityRef,
  type HydrateRequest,
  type HydrateResult,
  type PublicationEnvelope,
  type PublicationReceipt,
  type PullRequest,
  type PullResult,
  type RenewClaimRequest,
  type RenewClaimResult,
  type SnapshotPage,
  type SnapshotRequest,
  type StagedChunk,
  type SyncEpoch,
} from "@cocode/contracts/sharedContext";
import type { SharedContextEnvironmentPrincipal } from "@cocode/contracts/sharedContextRelay";

export class SharedContextNotEnabled extends Schema.TaggedError<SharedContextNotEnabled>()(
  "SharedContextNotEnabled",
  { accountId: AccountId },
) {}

export class SharedContextRecoveryHold extends Schema.TaggedError<SharedContextRecoveryHold>()(
  "SharedContextRecoveryHold",
  {
    accountId: AccountId,
    reason: Schema.Literals(["restore-epoch-unverified", "deletion-state-unverified"]),
  },
) {}

export class SharedContextLedgerPersistenceError extends Schema.TaggedError<SharedContextLedgerPersistenceError>()(
  "SharedContextLedgerPersistenceError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Shared-context ledger persistence failed during '${this.operation}'`;
  }
}

export type AccountLedgerError = SharedContextRecoveryHold | SharedContextLedgerPersistenceError;
export type LedgerError = SharedContextNotEnabled | AccountLedgerError;

/** A signed-in user. Only `controlActorFrom` builds one, from a verified relay client principal. */
export interface ControlActor {
  readonly kind: "account-user";
  readonly accountId: AccountId;
}

const decodeAccountId = Schema.decodeEffect(AccountId);

export const controlActorFrom = (principal: RelayClientPrincipal["Service"]) =>
  decodeAccountId(principal.userId).pipe(
    Effect.map((accountId): ControlActor => ({ kind: "account-user", accountId })),
  );

export type BoundEnvironment = SharedContextEnvironmentPrincipal["Service"];

/**
 * The per-account shared-context aggregate. Every write locks the account head row first,
 * assigns the next account revision, writes rows, reference-only change entries and the
 * idempotency receipt, then commits. User controls take a `ControlActor`.
 * Environment writes take a `BoundEnvironment`. Neither type converts into the other.
 */
export class SharedContextLedger extends Context.Service<
  SharedContextLedger,
  {
    readonly control: (
      actor: ControlActor,
      envelope: ControlEnvelope,
    ) => Effect.Effect<ControlReceipt, AccountLedgerError>;
    readonly query: (
      actor: ControlActor,
      query: AccountQuery,
    ) => Effect.Effect<AccountQueryResult, AccountLedgerError>;
    readonly binding: (env: BoundEnvironment) => Effect.Effect<BindingView, LedgerError>;
    readonly stageChunk: (
      env: BoundEnvironment,
      chunk: StagedChunk,
    ) => Effect.Effect<boolean, LedgerError>;
    readonly publish: (
      env: BoundEnvironment,
      envelope: PublicationEnvelope,
    ) => Effect.Effect<PublicationReceipt, LedgerError>;
    readonly pull: (
      env: BoundEnvironment,
      request: PullRequest,
    ) => Effect.Effect<PullResult, LedgerError>;
    readonly snapshot: (
      env: BoundEnvironment,
      request: SnapshotRequest,
    ) => Effect.Effect<SnapshotPage, LedgerError>;
    readonly hydrate: (
      env: BoundEnvironment,
      request: HydrateRequest,
    ) => Effect.Effect<HydrateResult, LedgerError>;
    readonly claim: (
      env: BoundEnvironment,
      request: ClaimRequest,
    ) => Effect.Effect<ClaimResult, LedgerError>;
    readonly renewClaim: (
      env: BoundEnvironment,
      request: RenewClaimRequest,
    ) => Effect.Effect<RenewClaimResult, LedgerError>;
    readonly revokeEnvironment: (input: {
      readonly accountId: AccountId;
      readonly environmentId: EnvironmentId;
    }) => Effect.Effect<void, LedgerError>;
  }
>()("cocode-relay/sharedContext/SharedContextLedger") {}

interface AccountWrite {
  readonly accountId: AccountId;
  readonly epoch: SyncEpoch;
  readonly revision: AccountRevision;
  readonly relayNowIso: string;
  readonly changed: (ref: EntityRef) => Effect.Effect<void, SharedContextLedgerPersistenceError>;
}

type WithAccountWrite = <A, E, R>(
  input: {
    readonly accountId: AccountId;
    readonly idempotency: { readonly key: string; readonly requestDigest: string } | null;
  },
  body: (write: AccountWrite) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | AccountLedgerError, R>;

const todo = (operation: string) =>
  Effect.die(new Error(`SharedContextLedger.${operation} is not implemented`));

const make = Effect.sync(() => {
  const withAccountWrite: WithAccountWrite = () => todo("withAccountWrite");

  return SharedContextLedger.of({
    control: Effect.fn("relay.shared_context.control")(function* (actor, envelope) {
      return yield* withAccountWrite({ accountId: actor.accountId, idempotency: null }, () =>
        todo(`control:${envelope.command._tag}`),
      );
    }),
    query: Effect.fn("relay.shared_context.query")(function* (_actor, query) {
      return yield* todo(`query:${query._tag}`);
    }),
    binding: Effect.fn("relay.shared_context.binding")(function* (_env) {
      return yield* todo("binding");
    }),
    stageChunk: Effect.fn("relay.shared_context.stage_chunk")(function* (_env, _chunk) {
      return yield* todo("stageChunk");
    }),
    publish: Effect.fn("relay.shared_context.publish")(function* (env, envelope) {
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, () =>
        todo(`publish:${envelope.batch._tag}`),
      );
    }),
    pull: Effect.fn("relay.shared_context.pull")(function* (_env, _request) {
      return yield* todo("pull");
    }),
    snapshot: Effect.fn("relay.shared_context.snapshot")(function* (_env, _request) {
      return yield* todo("snapshot");
    }),
    hydrate: Effect.fn("relay.shared_context.hydrate")(function* (_env, _request) {
      return yield* todo("hydrate");
    }),
    claim: Effect.fn("relay.shared_context.claim")(function* (env, _request) {
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, () =>
        todo("claim"),
      );
    }),
    renewClaim: Effect.fn("relay.shared_context.renew_claim")(function* (env, _request) {
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, () =>
        todo("renewClaim"),
      );
    }),
    revokeEnvironment: Effect.fn("relay.shared_context.revoke_environment")(function* (input) {
      return yield* withAccountWrite({ accountId: input.accountId, idempotency: null }, () =>
        todo("revokeEnvironment"),
      );
    }),
  });
});

export const layer = Layer.effect(SharedContextLedger, make);
