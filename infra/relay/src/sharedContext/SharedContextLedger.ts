import * as NodeBuffer from "node:buffer";

import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "@cocode/contracts/baseSchemas";
import type { RelayClientPrincipal } from "@cocode/contracts/relay";
import {
  AccountId,
  type AccountQuery,
  type AccountQueryResult,
  type AccountRevision,
  type BindingView,
  type ClaimRequest,
  type ClaimResult,
  type ControlReceipt,
  type DirectAccountControlEnvelope,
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
  type SyncCursor,
  type SyncEpoch,
} from "@cocode/contracts/sharedContext";
import type { SharedContextEnvironmentPrincipal } from "@cocode/contracts/sharedContextRelay";
import * as Sc from "@cocode/contracts/sharedContext";
import { stableStringify } from "@cocode/shared/relaySigning";
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import * as Legacy from "../persistence/schema.ts";
import * as Capture from "@cocode/shared/sharedContext/capture";
import * as Imports from "@cocode/shared/sharedContext/importArtifacts";
import * as Authority from "@cocode/shared/sharedContext/authority";
import * as Routine from "@cocode/shared/sharedContext/routine";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Hex from "effect/encoding/Hex";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as AccountSelections from "./accountSelections.ts";
import * as DayDreamPasses from "./dayDreamPasses.ts";
import * as EvidenceFacts from "./evidenceFacts.ts";
import * as OverviewRead from "./overviewRead.ts";
import * as RecordFacts from "./recordFacts.ts";
import * as Tables from "./schema.ts";
import * as ThreadCapture from "./threadCapture.ts";

const decodeScAccountControlState = Schema.decodeEffect(Sc.AccountControlState);
const decodeScWorkScopeSelection = Schema.decodeEffect(Sc.WorkScopeSelection);
const isAgentProposalCommand = Schema.is(Sc.AgentProposalCommand);

const decodeScAccountRevision = Schema.decodeEffect(Sc.AccountRevision);
const decodeScBindingId = Schema.decodeEffect(Sc.BindingId);
const decodeScChangeEntryArray = Schema.decodeEffect(Schema.Array(Sc.ChangeEntry));
const decodeScChangeId = Schema.decodeEffect(Sc.ChangeId);
const decodeScContentDigest = Schema.decodeEffect(Sc.ContentDigest);
const decodeStoredReceipt = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("control"), receipt: Sc.ControlReceipt }),
    Schema.Struct({ kind: Schema.Literal("publication"), receipt: Sc.PublicationReceipt }),
  ]),
);
const decodeStoredBatchReceipt = Schema.decodeUnknownEffect(Sc.ControlReceipt);
const decodeReadyRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ ready: Schema.Boolean })]),
);
const decodeScControlRequest = Schema.decodeEffect(Sc.ControlRequest);
const decodeScControlRequestId = Schema.decodeEffect(Sc.ControlRequestId);
const decodeScDayDreamRun = Schema.decodeEffect(Sc.DayDreamRun);
const decodeScDayDreamRunId = Schema.decodeEffect(Sc.DayDreamRunId);
const decodeScDeletion = Schema.decodeEffect(Sc.Deletion);
const decodeScDeletionId = Schema.decodeEffect(Sc.DeletionId);
const decodeScImportGeneration = Schema.decodeEffect(Sc.ImportGeneration);
const decodeScImportGrant = Schema.decodeEffect(Sc.ImportGrant);
const decodeScImportGrantArray = Schema.decodeEffect(Schema.Array(Sc.ImportGrant));
const decodeScImportGrantId = Schema.decodeEffect(Sc.ImportGrantId);
const decodeScProjectLinkArray = Schema.decodeEffect(Schema.Array(Sc.ProjectLink));
const decodeScProviderRootId = Schema.decodeEffect(Sc.ProviderRootId);
const decodeScRecordId = Schema.decodeEffect(Sc.RecordId);
const decodeScRecordRevision = Schema.decodeEffect(Sc.RecordRevision);
const decodeScSharedProject = Schema.decodeEffect(Sc.SharedProject);
const decodeScSharedProjectId = Schema.decodeEffect(Sc.SharedProjectId);
const decodeScSourceUnitIdArray = Schema.decodeEffect(Schema.Array(Sc.SourceUnitId));
const decodeScSourceUnitManifest = Schema.decodeEffect(Sc.SourceUnitManifest);
const decodeScSuppression = Schema.decodeEffect(Sc.Suppression);
const decodeScSuppressionId = Schema.decodeEffect(Sc.SuppressionId);
const decodeUnknownScSharedRecord = Schema.decodeUnknownEffect(Sc.SharedRecord);
const decodeUnknownScWorkScope = Schema.decodeUnknownEffect(Sc.WorkScope);
const PersistedRun = Schema.Struct({
  accountId: Sc.AccountId,
  runId: Sc.DayDreamRun.fields.runId,
  purpose: Sc.DayDreamRun.fields.purpose,
  dueKey: Sc.DayDreamRun.fields.dueKey,
  state: Sc.DayDreamRun.fields.state,
  joinedRequests: Sc.DayDreamRun.fields.joinedRequests,
  claimEnvironmentId: Schema.NullOr(EnvironmentId),
  claimCredentialId: Schema.NullOr(TrimmedNonEmptyString),
  claimEpoch: NonNegativeInt,
  claimPlanRefs: Schema.Array(Tables.ClaimPlanRef),
  leaseExpiresAt: Schema.NullOr(IsoDateTime),
  changedAt: Sc.AccountRevision,
  requestedAt: Schema.NullOr(IsoDateTime),
});
const decodePersistedRun = Schema.decodeUnknownEffect(PersistedRun);
const encodeScAccountControlState = Schema.encodeEffect(Sc.AccountControlState);
const encodeScAgentProposer = Schema.encodeEffect(Sc.AgentProposer);
const encodeScDirectAccountControlEnvelope = Schema.encodeEffect(Sc.DirectAccountControlEnvelope);
const encodeScControlReceipt = Schema.encodeEffect(Sc.ControlReceipt);
const encodeScDeletionScope = Schema.encodeEffect(Sc.DeletionScope);
const encodeScImportGrant = Schema.encodeEffect(Sc.ImportGrant);
const encodeScModelCandidates = Schema.encodeEffect(Schema.Array(Sc.ModelCandidate));
const encodeScPublicationEnvelope = Schema.encodeEffect(Sc.PublicationEnvelope);
const encodeScPublicationReceipt = Schema.encodeEffect(Sc.PublicationReceipt);
const encodeScRecordAuthor = Schema.encodeEffect(Sc.RecordAuthor);
const encodeScSharedRecordBody = Schema.encodeEffect(Sc.SharedRecordBody);
const encodeScSourceUnitManifest = Schema.encodeEffect(Sc.SourceUnitManifest);
const encodeScUserControlCommand = Schema.encodeEffect(Sc.UserControlCommand);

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

export class SharedContextBindingRevoked extends Schema.TaggedError<SharedContextBindingRevoked>()(
  "SharedContextBindingRevoked",
  { accountId: AccountId },
) {}
export class SharedContextSnapshotChanged extends Schema.TaggedError<SharedContextSnapshotChanged>()(
  "SharedContextSnapshotChanged",
  { accountId: AccountId },
) {}
export class SharedContextUploadRejected extends Schema.TaggedError<SharedContextUploadRejected>()(
  "SharedContextUploadRejected",
  {
    accountId: AccountId,
    reason: Schema.Literals(["capacity", "integrity", "policy"]),
    rejection: Schema.optionalKey(Sc.PublicationRejection),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export type AccountLedgerError = SharedContextRecoveryHold | SharedContextLedgerPersistenceError;
export type LedgerError =
  | SharedContextNotEnabled
  | SharedContextBindingRevoked
  | SharedContextSnapshotChanged
  | SharedContextUploadRejected
  | AccountLedgerError;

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

export class SharedContextLedger extends Context.Service<
  SharedContextLedger,
  {
    readonly control: (
      actor: ControlActor,
      envelope: DirectAccountControlEnvelope,
    ) => Effect.Effect<ControlReceipt, AccountLedgerError>;
    readonly query: (
      actor: ControlActor,
      query: AccountQuery,
    ) => Effect.Effect<AccountQueryResult, AccountLedgerError>;
    readonly binding: (
      env: BoundEnvironment,
      cursor: SyncCursor | null,
    ) => Effect.Effect<BindingView, LedgerError>;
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
  readonly skipCommit: () => void;
}

type WithAccountWrite = <A, E, R>(
  input: {
    readonly accountId: AccountId;
    readonly idempotency: { readonly key: string; readonly requestDigest: string } | null;
  },
  body: (write: AccountWrite) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | AccountLedgerError, R>;

const RELAY_NOW_ISO = `to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

interface SyncPosition {
  readonly bindingId: string;
  readonly epoch: number;
  readonly revision: number;
}

const advancesSyncPosition = (stored: SyncPosition | undefined, next: SyncPosition) =>
  stored === undefined ||
  stored.bindingId !== next.bindingId ||
  stored.epoch !== next.epoch ||
  stored.revision < next.revision;

const currentPendingReason = (controls: Sc.AccountControlState | null): Sc.RunPendingReason =>
  controls?.routine.enabled === true ? "no-eligible-environment" : "routine-disabled";

const withCurrentPendingReason = (
  run: Sc.DayDreamRun,
  controls: Sc.AccountControlState | null,
): Sc.DayDreamRun =>
  run.state._tag === "pending"
    ? { ...run, state: { _tag: "pending", reason: currentPendingReason(controls) } }
    : run;

const inputOutcomeOf = (
  input: Pick<
    typeof Tables.relayScRunInputs.$inferSelect,
    "sourceUnitId" | "outcome" | "outcomeReason" | "outcomeDetail"
  >,
) =>
  input.outcome === null
    ? []
    : [
        {
          input: { sourceUnitId: input.sourceUnitId },
          outcome: input.outcome,
          ...(input.outcomeReason === null ? {} : { reason: input.outcomeReason }),
          ...(input.outcomeDetail === null ? {} : { detail: input.outcomeDetail }),
        },
      ];

export interface SharedContextLedgerOptions {
  readonly quietClaimRenewals?: boolean;
  readonly threadCaptureExclusion?: boolean;
  readonly batchControl?: boolean;
}

const make = Effect.fn("SharedContextLedger.make")(function* (
  options?: SharedContextLedgerOptions,
) {
  const db = yield* RelayDb.RelayDb;
  const transactions = yield* RelayDb.RelayTransactions;
  const digests = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const relayConfig = yield* Effect.serviceOption(RelayConfiguration.RelayConfiguration);
  const quietClaimRenewals =
    options?.quietClaimRenewals ??
    Option.match(relayConfig, {
      onNone: () => false,
      onSome: (config) => config.sharedContextQuietClaimRenewals ?? false,
    });
  const threadCaptureExclusion =
    options?.threadCaptureExclusion ??
    Option.match(relayConfig, {
      onNone: () => false,
      onSome: (config) => config.sharedContextThreadCaptureExclusion ?? false,
    });
  const failed = (operation: string) => (cause: unknown) =>
    new SharedContextLedgerPersistenceError({ operation, cause });
  const digestText = Effect.fn("relay.shared_context.digest_text")(function* (text: string) {
    return yield* digests.digest(Digest.sha256, new TextEncoder().encode(text)).pipe(
      Effect.map(Hex.encode),
      Effect.flatMap(decodeScContentDigest),
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "digest-value", cause }),
      ),
    );
  });
  const digestValue = Effect.fn("relay.shared_context.digest")(function* (value: unknown) {
    return yield* digestText(stableStringify(value));
  });
  const recordFacts = yield* RecordFacts.make(failed);
  const evidenceFacts = yield* EvidenceFacts.make(failed);
  const passes = yield* DayDreamPasses.make(failed, recordFacts);
  const selections = yield* AccountSelections.make(failed, digestValue);
  const threadCapture = yield* ThreadCapture.make(failed);
  const overviews = yield* OverviewRead.make(failed, {
    threadCaptureExclusion,
    ...(options?.batchControl === undefined ? {} : { batchControl: options.batchControl }),
  });
  const batchReceiptsReady = Effect.fn("relay.shared_context.batch_receipts_ready")(
    function* (): Effect.fn.Return<boolean, SharedContextLedgerPersistenceError> {
      if (options?.batchControl === false) return false;
      const [row] = yield* db.$client
        .unsafe(`SELECT to_regclass('relay_sc_batch_receipts') IS NOT NULL AS ready`)
        .pipe(
          Effect.mapError(failed("check-batch-receipts-table")),
          Effect.flatMap((raw) =>
            decodeReadyRows(raw).pipe(Effect.mapError(failed("parse-batch-receipts-table"))),
          ),
        );
      return row.ready;
    },
  );
  const Head = Schema.Struct({
    accountId: Sc.AccountId,
    revision: Sc.AccountRevision,
    epoch: Sc.SyncEpoch,
    headChangeId: Schema.NullOr(Sc.ChangeId),
    logFloor: Sc.AccountRevision,
    recoveryHold: Schema.NullOr(
      Schema.Literals(["restore-epoch-unverified", "deletion-state-unverified"]),
    ),
    enabledAt: Schema.String,
    updatedAt: Schema.String,
  });
  const decodeHead = Schema.decodeEffect(Head);
  const decodeControls = decodeScAccountControlState;
  const encodeControlReceipt = encodeScControlReceipt;
  const encodeControls = encodeScAccountControlState;
  const clockRows = Schema.decodeUnknownEffect(
    Schema.Tuple([Schema.Struct({ now: Schema.String })]),
  );
  const readClock = (operation: string) =>
    db.$client.unsafe(`SELECT ${RELAY_NOW_ISO} AS now`).pipe(
      Effect.flatMap(clockRows),
      Effect.map(([row]) => row.now),
      Effect.mapError((cause) => new SharedContextLedgerPersistenceError({ operation, cause })),
    );

  const withAccountWrite: WithAccountWrite = (input, body) =>
    transactions
      .withTransaction(
        Effect.gen(function* () {
          const clock = yield* db.$client
            .unsafe(
              `SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS now`,
            )
            .pipe(
              Effect.flatMap(clockRows),
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "read-clock", cause }),
              ),
            );
          const relayNowIso = clock[0].now;
          yield* db
            .insert(Tables.relayScAccountHeads)
            .values({
              accountId: input.accountId,
              enabledAt: relayNowIso,
              updatedAt: relayNowIso,
            })
            .onConflictDoNothing()
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "ensure-head", cause }),
              ),
            );
          const rows = yield* db
            .select()
            .from(Tables.relayScAccountHeads)
            .where(eq(Tables.relayScAccountHeads.accountId, input.accountId))
            .limit(1)
            .for("update")
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "lock-head", cause }),
              ),
            );
          const stored = rows[0];
          if (stored === undefined)
            return yield* new SharedContextLedgerPersistenceError({
              operation: "lock-head",
              cause: "head missing",
            });
          const head = yield* decodeHead(stored).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "parse-head", cause }),
            ),
          );
          const revision = yield* decodeScAccountRevision(head.revision + 1).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "next-revision", cause }),
            ),
          );
          const lockedNow = yield* readClock("read-locked-clock");
          const changed = new Map<string, EntityRef>();
          let skipCommit = false;
          const result = yield* body({
            accountId: input.accountId,
            epoch: head.epoch,
            revision,
            relayNowIso: lockedNow,
            changed: (ref) =>
              Effect.sync(() => {
                changed.set(stableStringify(ref), ref);
              }),
            skipCommit: () => {
              skipCommit = true;
            },
          });
          if (skipCommit) return result;
          const changeId = yield* random.uuidV4().pipe(
            Effect.flatMap(decodeScChangeId),
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "change-identity", cause }),
            ),
          );
          const references: ReadonlyArray<EntityRef> =
            changed.size === 0 ? [{ _tag: "controls" }] : [...changed.values()];
          yield* db
            .insert(Tables.relayScChanges)
            .values(
              references.map((ref, seq) => ({
                accountId: input.accountId,
                revision,
                changeId,
                seq,
                epoch: head.epoch,
                ref,
              })),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "append-changes", cause }),
              ),
            );
          yield* db
            .update(Tables.relayScAccountHeads)
            .set({ revision, headChangeId: changeId, updatedAt: lockedNow })
            .where(eq(Tables.relayScAccountHeads.accountId, input.accountId))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "advance-head", cause }),
              ),
            );
          return result;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          SqlError.isSqlError(cause)
            ? new SharedContextLedgerPersistenceError({ operation: "commit-account", cause })
            : cause,
        ),
      );

  const masked = (text: string) => Capture.maskCredentials(text, { detectors: [], marks: [] }).text;
  const currentControls = Effect.fn("relay.shared_context.current_controls")(function* (
    accountId: AccountId,
  ) {
    const rows = yield* db
      .select()
      .from(Tables.relayScAccountControls)
      .where(eq(Tables.relayScAccountControls.accountId, accountId))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-controls", cause }),
        ),
      );
    const row = rows[0];
    return row === undefined
      ? null
      : yield* decodeControls(row.controls).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-controls", cause }),
          ),
        );
  });
  const saveControls = Effect.fn("relay.shared_context.save_controls")(function* (
    write: AccountWrite,
    controls: Sc.AccountControlState,
    disabled = false,
  ) {
    const encoded = yield* encodeControls(controls).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "encode-controls", cause }),
      ),
    );
    yield* db
      .update(Tables.relayScAccountControls)
      .set({
        controls: encoded,
        changedAt: write.revision,
        ...(disabled ? { lastCaptureDisabledAt: write.revision } : {}),
      })
      .where(eq(Tables.relayScAccountControls.accountId, write.accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "write-controls", cause }),
        ),
      );
    yield* write.changed({ _tag: "controls" });
  });
  const ownedEnvironment = Effect.fn("relay.shared_context.owned_environment")(function* (
    accountId: AccountId,
    environmentId: EnvironmentId,
  ) {
    const rows = yield* db
      .select()
      .from(Legacy.relayEnvironmentLinks)
      .where(
        and(
          eq(Legacy.relayEnvironmentLinks.userId, accountId),
          eq(Legacy.relayEnvironmentLinks.environmentId, environmentId),
          isNull(Legacy.relayEnvironmentLinks.revokedAt),
        ),
      )
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-environment-link", cause }),
        ),
      );
    return rows[0];
  });
  const projectLinks = Effect.fn("relay.shared_context.project_links")(function* (
    accountId: AccountId,
  ) {
    const rows = yield* db
      .select()
      .from(Tables.relayScProjectLinks)
      .where(eq(Tables.relayScProjectLinks.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-project-links", cause }),
        ),
      );
    return yield* decodeScProjectLinkArray(
      rows.map((row) => ({ ...row, captureChangedAt: row.changedAt })),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "parse-project-links", cause }),
      ),
    );
  });
  const readHead = Effect.fn("relay.shared_context.read_head")(function* (accountId: AccountId) {
    const rows = yield* db
      .select()
      .from(Tables.relayScAccountHeads)
      .where(eq(Tables.relayScAccountHeads.accountId, accountId))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-head", cause }),
        ),
      );
    const row = rows[0];
    if (row === undefined) return null;
    return yield* decodeHead(row).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-head", cause }),
      ),
    );
  });
  const liveEnvironment = Effect.fn("relay.shared_context.live_environment")(function* (
    env: BoundEnvironment,
  ) {
    const credentials = yield* db
      .select()
      .from(Legacy.relayEnvironmentCredentials)
      .where(
        and(
          eq(Legacy.relayEnvironmentCredentials.credentialId, env.credentialId),
          eq(Legacy.relayEnvironmentCredentials.userId, env.accountId),
          eq(Legacy.relayEnvironmentCredentials.environmentId, env.environmentId),
          eq(Legacy.relayEnvironmentCredentials.environmentPublicKey, env.environmentPublicKey),
          isNull(Legacy.relayEnvironmentCredentials.revokedAt),
        ),
      )
      .limit(1)
      .for("share")
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-live-credential", cause }),
        ),
      );
    const link = yield* ownedEnvironment(env.accountId, env.environmentId);
    if (
      credentials.length !== 1 ||
      link === undefined ||
      link.environmentPublicKey !== env.environmentPublicKey
    )
      return yield* new SharedContextBindingRevoked({ accountId: env.accountId });
    const controls = yield* currentControls(env.accountId);
    const head = yield* readHead(env.accountId);
    if (controls === null || head === null)
      return yield* new SharedContextNotEnabled({ accountId: env.accountId });
    if (head.recoveryHold !== null)
      return yield* new SharedContextRecoveryHold({
        accountId: env.accountId,
        reason: head.recoveryHold,
      });
    const bindingId = yield* decodeScBindingId(env.credentialId).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "binding-identity", cause }),
      ),
    );
    return { controls, head, bindingId };
  });
  const storeSyncCursor = Effect.fn("relay.shared_context.store_sync_cursor")(function* (
    env: BoundEnvironment,
    bindingId: Sc.BindingId,
    cursor: SyncCursor,
  ) {
    const next = { bindingId, epoch: cursor.epoch, revision: cursor.revision };
    const write = Effect.gen(function* () {
      const [stored] = yield* db
        .select({
          bindingId: Tables.relayScEnvironmentSync.bindingId,
          epoch: Tables.relayScEnvironmentSync.epoch,
          revision: Tables.relayScEnvironmentSync.revision,
        })
        .from(Tables.relayScEnvironmentSync)
        .where(
          and(
            eq(Tables.relayScEnvironmentSync.accountId, env.accountId),
            eq(Tables.relayScEnvironmentSync.environmentId, env.environmentId),
          ),
        )
        .limit(1);
      if (!advancesSyncPosition(stored, next)) return;
      const receivedAt = sql.raw(RELAY_NOW_ISO);
      yield* db.$client.unsafe("SET LOCAL lock_timeout = '100ms'");
      yield* db
        .insert(Tables.relayScEnvironmentSync)
        .values({
          accountId: env.accountId,
          environmentId: env.environmentId,
          ...next,
          receivedAt,
        })
        .onConflictDoUpdate({
          target: [
            Tables.relayScEnvironmentSync.accountId,
            Tables.relayScEnvironmentSync.environmentId,
          ],
          set: { ...next, receivedAt },
        });
      yield* db.$client.unsafe("SET LOCAL lock_timeout TO DEFAULT");
    });
    yield* transactions
      .withTransaction(write)
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("relay shared context sync cursor not stored", cause),
        ),
      );
  });
  const sourceFor = Effect.fn("relay.shared_context.source")(function* (
    accountId: AccountId,
    sourceUnitId: Sc.SourceUnitId,
  ) {
    const rows = yield* db
      .select()
      .from(Tables.relayScSources)
      .where(
        and(
          eq(Tables.relayScSources.accountId, accountId),
          eq(Tables.relayScSources.sourceUnitId, sourceUnitId),
        ),
      )
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-source", cause }),
        ),
      );
    const row = rows[0];
    if (row === undefined) return undefined;
    const manifest = yield* decodeScSourceUnitManifest(row.manifest).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-source", cause }),
      ),
    );
    return { ...row, manifest };
  });
  const usageFor = Effect.fn("relay.shared_context.usage")(function* (accountId: AccountId) {
    const rows = yield* db
      .select()
      .from(Tables.relayScUsage)
      .where(eq(Tables.relayScUsage.accountId, accountId))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-usage", cause }),
        ),
      );
    const usage = rows[0];
    if (usage === undefined)
      return yield* new SharedContextLedgerPersistenceError({
        operation: "read-usage",
        cause: "enabled account has no usage row",
      });
    return usage;
  });
  const decodeCaptureFence = Schema.decodeEffect(
    Schema.Struct({
      account: Schema.NullOr(Sc.AccountRevision),
      link: Schema.NullOr(Sc.AccountRevision),
    }),
  );
  const uploadRejection = Effect.fn("relay.shared_context.upload_rejection")(function* (
    env: BoundEnvironment,
    manifest: Sc.SourceUnitManifest,
  ): Effect.fn.Return<Sc.PublicationRejection | null, LedgerError> {
    const live = yield* liveEnvironment(env);
    const encodedManifest = yield* encodeScSourceUnitManifest(manifest).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({
            operation: "validate-manifest-masking",
            cause,
          }),
      ),
    );
    const metadata = stableStringify(encodedManifest);
    if (masked(metadata) !== metadata) return "integrity-mismatch";
    if (
      manifest.range.first > manifest.range.last ||
      manifest.chunks.some(
        (chunk, index) => chunk.index !== index || chunk.byteLength > Capture.SOURCE_CHUNK_BYTES,
      ) ||
      manifest.chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0) !== manifest.byteLength
    )
      return "integrity-mismatch";
    const existing = yield* sourceFor(env.accountId, manifest.sourceUnitId);
    if (existing?.state === "deleted") return "deleted-source";
    if (existing !== undefined && stableStringify(existing.manifest) !== stableStringify(manifest))
      return "integrity-mismatch";
    for (const copy of manifest.copiedFrom ?? []) {
      const rows = yield* db
        .select({ state: Tables.relayScRecords.state })
        .from(Tables.relayScRecords)
        .where(
          and(
            eq(Tables.relayScRecords.accountId, env.accountId),
            eq(Tables.relayScRecords.recordId, copy.recordId),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-copy-tombstone", cause }),
          ),
        );
      if (rows[0]?.state === "deleted") return "deleted-source";
    }
    for (const copy of manifest.copiedSources ?? []) {
      if ((yield* sourceFor(env.accountId, copy.sourceUnitId))?.state === "deleted")
        return "deleted-source";
    }
    if (yield* selections.uploadDeletionConflict(env.accountId, manifest)) return "deleted-source";
    if (manifest.origin._tag === "capture") {
      const origin = manifest.origin;
      if (origin.environmentId !== env.environmentId || origin.bindingId !== live.bindingId)
        return "grant-mismatch";
      const link = yield* selections.projectLink(
        env.accountId,
        env.environmentId,
        origin.localProjectId,
      );
      if (
        link === null ||
        link.state !== "active" ||
        link.sharedProjectId !== manifest.sharedProjectId
      )
        return "link-inactive";
      if (origin.linkGeneration !== link.generation) return "link-generation-stale";
      const storedControls = yield* db
        .select()
        .from(Tables.relayScAccountControls)
        .where(eq(Tables.relayScAccountControls.accountId, env.accountId))
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-capture-fence", cause }),
          ),
        );
      const storedLinks = yield* db
        .select()
        .from(Tables.relayScProjectLinks)
        .where(
          and(
            eq(Tables.relayScProjectLinks.accountId, env.accountId),
            eq(Tables.relayScProjectLinks.environmentId, env.environmentId),
            eq(Tables.relayScProjectLinks.localProjectId, origin.localProjectId),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-link-fence", cause }),
          ),
        );
      const fence = yield* decodeCaptureFence({
        account: storedControls[0]?.lastCaptureDisabledAt ?? null,
        link: storedLinks[0]?.lastCaptureDisabledAt ?? null,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-capture-fence", cause }),
        ),
      );
      const threadPolicy = yield* threadCapture.policy(env.accountId, {
        environmentId: env.environmentId,
        threadId: origin.threadId,
      });
      if (
        origin.policyRevision > live.head.revision ||
        live.controls.capturePaused ||
        !link.captureEnabled ||
        !Capture.acceptsCapturedUnit({
          policyRevision: origin.policyRevision,
          lastCaptureDisabledAt: fence.account,
        }) ||
        !Capture.acceptsCapturedUnit({
          policyRevision: origin.policyRevision,
          lastCaptureDisabledAt: fence.link,
        }) ||
        ThreadCapture.fenceRejection(threadPolicy, origin) !== null
      )
        return "capture-disabled-after-capture";
    } else {
      const origin = manifest.origin;
      const rows = yield* db
        .select()
        .from(Tables.relayScImportGrants)
        .where(
          and(
            eq(Tables.relayScImportGrants.accountId, env.accountId),
            eq(Tables.relayScImportGrants.importGrantId, origin.importGrantId),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-import-grant", cause }),
          ),
        );
      const row = rows[0];
      if (row === undefined) return "grant-mismatch";
      const grant = yield* decodeScImportGrant({
        ...row,
        grantedBy: env.accountId,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-import-grant", cause }),
        ),
      );
      const hasActiveLink = yield* selections.hasActiveProjectLink(
        env.accountId,
        env.environmentId,
        manifest.sharedProjectId,
      );
      if (
        grant.bindingId !== live.bindingId ||
        grant.environmentId !== env.environmentId ||
        Imports.verifyImportManifest(grant, manifest) !== "matches" ||
        !live.controls.providerRoots.some(
          (root) =>
            root.rootId === grant.rootId &&
            root.environmentId === env.environmentId &&
            root.state === "active",
        ) ||
        !hasActiveLink
      )
        return "grant-mismatch";
    }
    return null;
  });
  const chunksFor = Effect.fn("relay.shared_context.chunks")(function* (
    accountId: AccountId,
    sourceUnitId: Sc.SourceUnitId,
  ) {
    return yield* db
      .select()
      .from(Tables.relayScStagedChunks)
      .where(
        and(
          eq(Tables.relayScStagedChunks.accountId, accountId),
          eq(Tables.relayScStagedChunks.sourceUnitId, sourceUnitId),
        ),
      )
      .orderBy(Tables.relayScStagedChunks.chunkIndex)
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-source-chunks", cause }),
        ),
      );
  });
  const sourceText = Effect.fn("relay.shared_context.source_text")(function* (
    accountId: AccountId,
    manifest: Sc.SourceUnitManifest,
    bytes: Uint8Array,
  ) {
    const digest = yield* digests.digest(Digest.sha256, bytes).pipe(
      Effect.map(Hex.encode),
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "source-integrity", cause }),
      ),
    );
    if (bytes.byteLength !== manifest.byteLength || digest !== manifest.contentDigest)
      return yield* new SharedContextUploadRejected({ accountId, reason: "integrity" });
    return yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      catch: (cause) => new SharedContextUploadRejected({ accountId, reason: "integrity", cause }),
    });
  });
  const requireMaskedUpload = Effect.fn("relay.shared_context.require_masked_upload")(function* (
    accountId: AccountId,
    manifest: Sc.SourceUnitManifest,
    bytes: Uint8Array,
  ) {
    const text = yield* sourceText(accountId, manifest, bytes);
    if (masked(text) !== text)
      return yield* new SharedContextUploadRejected({ accountId, reason: "integrity" });
  });
  const storedBytesFor = Effect.fn("relay.shared_context.stored_bytes")(function* (
    accountId: AccountId,
    manifest: Sc.SourceUnitManifest,
  ) {
    const chunks = yield* chunksFor(accountId, manifest.sourceUnitId);
    if (chunks.length !== manifest.chunks.length) return null;
    const bytes = new Uint8Array(manifest.byteLength);
    let offset = 0;
    for (const chunk of chunks) {
      const expected = manifest.chunks[chunk.chunkIndex];
      if (
        expected === undefined ||
        expected.digest !== chunk.digest ||
        expected.byteLength !== chunk.body.byteLength ||
        offset + chunk.body.byteLength > bytes.byteLength
      )
        return null;
      const digest = yield* digests.digest(Digest.sha256, chunk.body).pipe(
        Effect.map(Hex.encode),
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "chunk-integrity", cause }),
        ),
      );
      if (digest !== expected.digest) return null;
      bytes.set(chunk.body, offset);
      offset += chunk.body.byteLength;
    }
    return offset === manifest.byteLength ? bytes : null;
  });
  const bodyFor = Effect.fn("relay.shared_context.body")(function* (
    accountId: AccountId,
    manifest: Sc.SourceUnitManifest,
  ) {
    const bytes = yield* storedBytesFor(accountId, manifest);
    return bytes === null ? null : masked(yield* sourceText(accountId, manifest, bytes));
  });
  const publishSource = Effect.fn("relay.shared_context.publish_source")(function* (
    env: BoundEnvironment,
    manifest: Sc.SourceUnitManifest,
    write: AccountWrite,
  ): Effect.fn.Return<Sc.ItemResult, LedgerError> {
    const rejected = yield* uploadRejection(env, manifest);
    if (rejected !== null) return { _tag: "rejected", reason: rejected };
    const existing = yield* sourceFor(env.accountId, manifest.sourceUnitId);
    if (existing?.state === "published")
      return { _tag: "duplicate", ref: { _tag: "source", sourceUnitId: manifest.sourceUnitId } };
    const bytes = yield* storedBytesFor(env.accountId, manifest);
    if (bytes === null) return { _tag: "held", reason: "incomplete-upload" };
    yield* requireMaskedUpload(env.accountId, manifest, bytes);
    const usage = yield* usageFor(env.accountId);
    if (usage.limitBytes === null || usage.storedBytes + usage.stagedBytes > usage.limitBytes)
      return { _tag: "held", reason: "capacity" };
    const encoded = yield* encodeScSourceUnitManifest(manifest).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "encode-source", cause }),
      ),
    );
    yield* db
      .insert(Tables.relayScSources)
      .values({
        accountId: env.accountId,
        sourceUnitId: manifest.sourceUnitId,
        sharedProjectId: manifest.sharedProjectId,
        streamKey: manifest.streamKey,
        rangeFirst: manifest.range.first,
        rangeLast: manifest.range.last,
        origin: encoded.origin,
        manifest: encoded,
        state: "published",
        byteLength: manifest.byteLength,
        publishedAt: write.revision,
        publishedTime: write.relayNowIso,
      })
      .onConflictDoUpdate({
        target: [Tables.relayScSources.accountId, Tables.relayScSources.sourceUnitId],
        set: { state: "published", publishedAt: write.revision, publishedTime: write.relayNowIso },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "publish-source", cause }),
        ),
      );
    yield* db
      .update(Tables.relayScUsage)
      .set({
        storedBytes: usage.storedBytes + manifest.byteLength,
        stagedBytes: usage.stagedBytes - manifest.byteLength,
      })
      .where(eq(Tables.relayScUsage.accountId, env.accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "settle-source-capacity", cause }),
        ),
      );
    const ref: Sc.EntityRef = { _tag: "source", sourceUnitId: manifest.sourceUnitId };
    yield* write.changed(ref);
    return { _tag: "published", ref };
  });

  const recordProject = AccountSelections.recordProject;
  const evidenceOf = AccountSelections.evidenceOf;
  const deletionPreview = Effect.fn("relay.shared_context.deletion_preview")(function* (
    accountId: AccountId,
    scope: Sc.DeletionScope,
    capDerived: boolean,
  ): Effect.fn.Return<Sc.DeletionPreview, SharedContextLedgerPersistenceError> {
    const head = yield* readHead(accountId);
    const headRevision =
      head?.revision ??
      (yield* decodeScAccountRevision(0).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "deletion-head-revision", cause }),
        ),
      ));
    const selection = yield* selections.deletion(accountId, scope, headRevision, { capDerived });
    return {
      scope,
      unitCount: selection.unitCount,
      derived: selection.derived,
      ...(selection.omittedDerived > 0 ? { omitted: { derived: selection.omittedDerived } } : {}),
      digest: selection.digest,
    };
  });
  const supersedeContesting = Effect.fn("relay.shared_context.supersede_contesting")(function* (
    write: AccountWrite,
    recordId: Sc.RecordId,
  ) {
    const contesting = yield* db
      .update(Tables.relayScRecords)
      .set({ state: "superseded", changedAt: write.revision })
      .where(
        and(
          eq(Tables.relayScRecords.accountId, write.accountId),
          eq(Tables.relayScRecords.kind, "review-item"),
          eq(Tables.relayScRecords.state, "active"),
          sql`${Tables.relayScRecords.body}->'contests'->>'recordId' = ${recordId}`,
        ),
      )
      .returning({ recordId: Tables.relayScRecords.recordId })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "supersede-contesting", cause }),
        ),
      );
    for (const item of contesting) {
      const contestingId = yield* decodeScRecordId(item.recordId).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-contesting", cause }),
        ),
      );
      yield* write.changed({ _tag: "record", recordId: contestingId });
    }
  });
  const applyDeletion = Effect.fn("relay.shared_context.apply_deletion")(function* (
    write: AccountWrite,
    scope: Sc.DeletionScope,
    previewDigest: Sc.ContentDigest,
  ): Effect.fn.Return<Sc.ControlOutcome, AccountLedgerError> {
    const currentRevision = yield* decodeScAccountRevision(write.revision - 1).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "deletion-head-revision", cause }),
      ),
    );
    const selection = yield* selections.deletion(write.accountId, scope, currentRevision);
    if (selection.digest !== previewDigest) return { _tag: "rejected", reason: "stale-preview" };
    const id = yield* random.uuidV4().pipe(
      Effect.flatMap(decodeScDeletionId),
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "deletion-identity", cause }),
      ),
    );
    const encodedScope = yield* encodeScDeletionScope(scope).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "encode-deletion", cause }),
      ),
    );
    yield* db
      .insert(Tables.relayScDeletions)
      .values({
        accountId: write.accountId,
        deletionId: id,
        scope: encodedScope,
        state: "active-store-removed",
        changedAt: write.revision,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "record-deletion", cause }),
        ),
      );
    const usage = yield* usageFor(write.accountId);
    let removedStored = 0;
    let removedStaged = 0;
    for (const source of selection.sources) {
      if (!selection.units.has(source.manifest.sourceUnitId) || source.state === "deleted")
        continue;
      const chunks = yield* chunksFor(write.accountId, source.manifest.sourceUnitId);
      if (source.state === "published") removedStored += source.byteLength;
      else removedStaged += chunks.reduce((sum, chunk) => sum + chunk.body.byteLength, 0);
      yield* db
        .delete(Tables.relayScStagedChunks)
        .where(
          and(
            eq(Tables.relayScStagedChunks.accountId, write.accountId),
            eq(Tables.relayScStagedChunks.sourceUnitId, source.manifest.sourceUnitId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "purge-source-body", cause }),
          ),
        );
      yield* db
        .update(Tables.relayScSources)
        .set({ state: "deleted", deletedAt: write.revision })
        .where(
          and(
            eq(Tables.relayScSources.accountId, write.accountId),
            eq(Tables.relayScSources.sourceUnitId, source.manifest.sourceUnitId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "tombstone-source", cause }),
          ),
        );
      yield* db
        .insert(Tables.relayScUnitTombstones)
        .values({
          accountId: write.accountId,
          streamKey: source.manifest.streamKey,
          rangeFirst: source.manifest.range.first,
          rangeLast: source.manifest.range.last,
          importGenerationFloor:
            source.manifest.origin._tag === "import" ? source.manifest.origin.importGeneration : 0,
          deletionId: id,
        })
        .onConflictDoNothing()
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "tombstone-range", cause }),
          ),
        );
      yield* write.changed({ _tag: "source", sourceUnitId: source.manifest.sourceUnitId });
      const cancelledInputs = yield* db
        .update(Tables.relayScRunInputs)
        .set({ outcome: "cancelled", outcomeReason: "deleted" })
        .where(
          and(
            eq(Tables.relayScRunInputs.accountId, write.accountId),
            eq(Tables.relayScRunInputs.sourceUnitId, source.manifest.sourceUnitId),
            isNull(Tables.relayScRunInputs.outcome),
          ),
        )
        .returning()
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "cancel-deleted-input", cause }),
          ),
        );
      for (const runId of new Set(cancelledInputs.map((input) => input.runId))) {
        const parsedRunId = yield* decodeScDayDreamRunId(runId).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-deleted-run-id", cause }),
          ),
        );
        const runRow = yield* runById(write.accountId, parsedRunId);
        if (runRow === null)
          return yield* new SharedContextLedgerPersistenceError({
            operation: "cancel-deleted-input",
            cause: "run missing",
          });
        const run = yield* runView(write.accountId, runRow);
        const remaining = (yield* runInputsFor(write.accountId, run.runId)).filter(
          (input) => input.outcome === null,
        );
        yield* db
          .update(Tables.relayScRuns)
          .set({
            changedAt: write.revision,
            ...(remaining.length === 0 &&
            (run.state._tag === "claimed" || run.state._tag === "pending")
              ? {
                  state: { _tag: "cancelled", remainingInputs: 0 } satisfies Sc.RunState,
                  claimEnvironmentId: null,
                  claimCredentialId: null,
                  leaseExpiresAt: null,
                }
              : {}),
          })
          .where(
            and(
              eq(Tables.relayScRuns.accountId, write.accountId),
              eq(Tables.relayScRuns.runId, run.runId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "cancel-deleted-run", cause }),
            ),
          );
        yield* write.changed({ _tag: "run", runId: run.runId });
      }
    }
    for (const { record } of selection.records) {
      if (!selection.recordIds.has(record.recordId)) continue;
      removedStored += new TextEncoder().encode(stableStringify(record.body)).byteLength;
      yield* db
        .update(Tables.relayScRecords)
        .set({ state: "deleted", body: null, changedAt: write.revision })
        .where(
          and(
            eq(Tables.relayScRecords.accountId, write.accountId),
            eq(Tables.relayScRecords.recordId, record.recordId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "purge-record-body", cause }),
          ),
        );
      yield* supersedeContesting(write, record.recordId);
      yield* db
        .delete(Tables.relayScRecordEvidence)
        .where(
          and(
            eq(Tables.relayScRecordEvidence.accountId, write.accountId),
            eq(Tables.relayScRecordEvidence.recordId, record.recordId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "purge-record-evidence",
                cause,
              }),
          ),
        );
      yield* write.changed({ _tag: "record", recordId: record.recordId });
    }
    yield* db
      .update(Tables.relayScUsage)
      .set({
        storedBytes: usage.storedBytes - removedStored,
        stagedBytes: usage.stagedBytes - removedStaged,
      })
      .where(eq(Tables.relayScUsage.accountId, write.accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({
              operation: "release-deleted-capacity",
              cause,
            }),
        ),
      );
    for (const item of selection.records) {
      const { record } = item;
      if (selection.recordIds.has(record.recordId)) continue;
      const surviving = evidenceOf(record.body).filter(
        (ref) => !selection.units.has(ref.sourceUnitId),
      );
      if (surviving.length === evidenceOf(record.body).length) continue;
      let body = record.body;
      switch (body._tag) {
        case "memory":
        case "plan-proposal":
        case "progress":
          body = { ...body, evidence: surviving };
          break;
        case "review-item":
          body = { ...body, sources: surviving };
          break;
        case "accepted-plan":
        case "correction":
        case "working-snapshot":
          continue;
        default: {
          const unhandled: never = body;
          return unhandled;
        }
      }
      const fingerprint =
        item.fingerprint === null
          ? undefined
          : yield* decodeScContentDigest(item.fingerprint).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "parse-retained-fingerprint",
                    cause,
                  }),
              ),
            );
      const ref = yield* storeRecord(write, {
        body,
        author: record.author,
        evidence: surviving,
        previous: record,
        ...(fingerprint === undefined ? {} : { fingerprint }),
      });
      if (ref === null)
        return yield* new SharedContextLedgerPersistenceError({
          operation: "retain-independent-evidence",
          cause: "reduced evidence exceeded capacity",
        });
      if (item.state === "superseded") yield* supersede(write, record.recordId);
    }
    if (scope._tag === "shared-project") {
      yield* db
        .update(Tables.relayScSharedProjects)
        .set({ deletedAt: write.revision, changedAt: write.revision })
        .where(
          and(
            eq(Tables.relayScSharedProjects.accountId, write.accountId),
            eq(Tables.relayScSharedProjects.sharedProjectId, scope.sharedProjectId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "delete-project", cause }),
          ),
        );
      const links = yield* selections.projectLinksBySharedProject(
        write.accountId,
        scope.sharedProjectId,
      );
      for (const link of links) {
        yield* db
          .update(Tables.relayScProjectLinks)
          .set({
            state: "unlinked",
            captureEnabled: false,
            lastCaptureDisabledAt: write.revision,
            changedAt: write.revision,
          })
          .where(
            and(
              eq(Tables.relayScProjectLinks.accountId, write.accountId),
              eq(Tables.relayScProjectLinks.environmentId, link.environmentId),
              eq(Tables.relayScProjectLinks.localProjectId, link.localProjectId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "delete-project-link",
                  cause,
                }),
            ),
          );
        yield* write.changed({
          _tag: "link",
          environmentId: link.environmentId,
          localProjectId: link.localProjectId,
        });
      }
      yield* write.changed({ _tag: "shared-project", sharedProjectId: scope.sharedProjectId });
    }
    if (scope._tag === "account-archive" || scope._tag === "shared-project") {
      const revokedGrants = yield* db
        .update(Tables.relayScImportGrants)
        .set({ state: "revoked", changedAt: write.revision })
        .where(
          scope._tag === "account-archive"
            ? eq(Tables.relayScImportGrants.accountId, write.accountId)
            : and(
                eq(Tables.relayScImportGrants.accountId, write.accountId),
                eq(Tables.relayScImportGrants.sharedProjectId, scope.sharedProjectId),
              ),
        )
        .returning()
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "revoke-deleted-imports",
                cause,
              }),
          ),
        );
      for (const grant of revokedGrants) {
        const importGrantId = yield* decodeScImportGrantId(grant.importGrantId).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-deleted-import", cause }),
          ),
        );
        yield* write.changed({ _tag: "import-grant", importGrantId });
      }
    }
    yield* write.changed({ _tag: "deletion", deletionId: id });
    return { _tag: "deletion-accepted", deletionId: id, state: "active-store-removed" };
  });
  const parseStoredRun = Effect.fn("relay.shared_context.parse_run")(
    (row: unknown) => decodePersistedRun(row),
    Effect.mapError(
      (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-run", cause }),
    ),
  );
  const runView = Effect.fn("relay.shared_context.run_view")(function* (
    accountId: AccountId,
    row: typeof PersistedRun.Type,
  ) {
    const inputs = yield* db
      .select()
      .from(Tables.relayScRunInputs)
      .where(
        and(
          eq(Tables.relayScRunInputs.accountId, accountId),
          eq(Tables.relayScRunInputs.runId, row.runId),
        ),
      )
      .orderBy(Tables.relayScRunInputs.sourceUnitId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-run-inputs", cause }),
        ),
      );
    const { requestedAt, ...stored } = row;
    return yield* decodeScDayDreamRun({
      ...stored,
      ...(requestedAt === null ? {} : { requestedAt }),
      inputCount: inputs.length,
      inputOutcomes: inputs.flatMap(inputOutcomeOf),
    }).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-run", cause }),
      ),
    );
  });
  const parseStoredSuppression = Effect.fn("relay.shared_context.parse_suppression")(
    function* (row: typeof Tables.relayScSuppressions.$inferSelect) {
      const unitIds = yield* decodeScSourceUnitIdArray(row.unitIds);
      return yield* decodeScSuppression({
        ...row,
        record: { recordId: row.recordId, revision: row.recordRevision },
        units: unitIds.map((sourceUnitId) => ({ sourceUnitId })),
      });
    },
    Effect.mapError(
      (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-suppression", cause }),
    ),
  );
  const runById = Effect.fn("relay.shared_context.run")(function* (
    accountId: AccountId,
    runId: Sc.DayDreamRunId,
  ) {
    const [row] = yield* db
      .select()
      .from(Tables.relayScRuns)
      .where(and(eq(Tables.relayScRuns.accountId, accountId), eq(Tables.relayScRuns.runId, runId)))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-run", cause }),
        ),
      );
    return row === undefined ? null : yield* parseStoredRun(row);
  });
  const runInputsFor = Effect.fn("relay.shared_context.run_inputs")(function* (
    accountId: AccountId,
    runId: Sc.DayDreamRunId,
  ) {
    return yield* db
      .select()
      .from(Tables.relayScRunInputs)
      .where(
        and(
          eq(Tables.relayScRunInputs.accountId, accountId),
          eq(Tables.relayScRunInputs.runId, runId),
        ),
      )
      .orderBy(Tables.relayScRunInputs.sourceUnitId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-run-inputs", cause }),
        ),
      );
  });
  const hydrateOne = Effect.fn("relay.shared_context.hydrate_one")(function* (
    accountId: AccountId,
    environmentId: EnvironmentId,
    ref: Sc.EntityRef,
    maxBodyBytes: number,
    revision: Sc.AccountRevision,
    authorizedBodyProjects?: ReadonlySet<Sc.SharedProjectId>,
  ): Effect.fn.Return<Sc.HydratedEntity, AccountLedgerError> {
    const missing = (changedAt = revision): Sc.HydratedEntity => ({
      _tag: "tombstone",
      ref,
      changedAt,
    });
    switch (ref._tag) {
      case "controls": {
        const controls = yield* currentControls(accountId);
        if (controls === null) return missing();
        const threadCapturePolicies = yield* threadCapture.environmentPolicies(
          accountId,
          environmentId,
        );
        return {
          _tag: "controls",
          controls,
          ...(threadCapturePolicies.length > 0 ? { threadCapturePolicies } : {}),
        };
      }
      case "record": {
        const rows = yield* db
          .select()
          .from(Tables.relayScRecords)
          .where(
            and(
              eq(Tables.relayScRecords.accountId, accountId),
              eq(Tables.relayScRecords.recordId, ref.recordId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "hydrate-record", cause }),
            ),
          );
        const row = rows[0];
        if (row === undefined) return missing();
        if (row.state !== "active" || row.body === null)
          return missing(
            yield* decodeScAccountRevision(row.changedAt).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "record-tombstone-revision",
                    cause,
                  }),
              ),
            ),
          );
        return {
          _tag: "record",
          record: yield* decodeUnknownScSharedRecord(row).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "parse-record", cause }),
            ),
          ),
        };
      }
      case "source": {
        const source = yield* sourceFor(accountId, ref.sourceUnitId);
        if (source === undefined || source.state === "staging") return missing();
        if (source.state === "deleted")
          return missing(
            yield* decodeScAccountRevision(source.deletedAt ?? revision).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "source-tombstone-revision",
                    cause,
                  }),
              ),
            ),
          );
        const maskedText =
          source.byteLength <= maxBodyBytes &&
          (authorizedBodyProjects === undefined ||
            authorizedBodyProjects.has(source.manifest.sharedProjectId))
            ? yield* bodyFor(accountId, source.manifest).pipe(
                Effect.catchTags({
                  SharedContextUploadRejected: (cause) =>
                    Effect.fail(
                      new SharedContextLedgerPersistenceError({
                        operation: "hydrate-source-integrity",
                        cause,
                      }),
                    ),
                }),
              )
            : null;
        return { _tag: "source", manifest: source.manifest, maskedText };
      }
      case "shared-project": {
        const rows = yield* db
          .select()
          .from(Tables.relayScSharedProjects)
          .where(
            and(
              eq(Tables.relayScSharedProjects.accountId, accountId),
              eq(Tables.relayScSharedProjects.sharedProjectId, ref.sharedProjectId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "hydrate-project", cause }),
            ),
          );
        const row = rows[0];
        if (row === undefined) return missing();
        if (row.deletedAt !== null)
          return missing(
            yield* decodeScAccountRevision(row.deletedAt).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "project-tombstone-revision",
                    cause,
                  }),
              ),
            ),
          );
        return {
          _tag: "shared-project",
          project: yield* decodeScSharedProject(row).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "parse-project", cause }),
            ),
          ),
        };
      }
      case "link": {
        const link = yield* selections.projectLink(
          accountId,
          ref.environmentId,
          ref.localProjectId,
        );
        return link === null ? missing() : { _tag: "link", link };
      }
      case "deletion": {
        const rows = yield* db
          .select()
          .from(Tables.relayScDeletions)
          .where(
            and(
              eq(Tables.relayScDeletions.accountId, accountId),
              eq(Tables.relayScDeletions.deletionId, ref.deletionId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "hydrate-deletion", cause }),
            ),
          );
        return rows[0] === undefined
          ? missing()
          : {
              _tag: "deletion",
              deletion: yield* decodeScDeletion(rows[0]).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "parse-deletion", cause }),
                ),
              ),
            };
      }
      case "suppression": {
        const rows = yield* db
          .select()
          .from(Tables.relayScSuppressions)
          .where(
            and(
              eq(Tables.relayScSuppressions.accountId, accountId),
              eq(Tables.relayScSuppressions.suppressionId, ref.suppressionId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "hydrate-suppression",
                  cause,
                }),
            ),
          );
        const row = rows[0];
        if (row === undefined) return missing();
        return {
          _tag: "suppression",
          suppression: yield* parseStoredSuppression(row),
        };
      }
      case "import-grant": {
        const rows = yield* db
          .select()
          .from(Tables.relayScImportGrants)
          .where(
            and(
              eq(Tables.relayScImportGrants.accountId, accountId),
              eq(Tables.relayScImportGrants.importGrantId, ref.importGrantId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "hydrate-import", cause }),
            ),
          );
        return rows[0] === undefined
          ? missing()
          : {
              _tag: "import-grant",
              grant: yield* decodeScImportGrant({
                ...rows[0],
                grantedBy: accountId,
              }).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "parse-import", cause }),
                ),
              ),
            };
      }
      case "control-request": {
        const rows = yield* db
          .select()
          .from(Tables.relayScControlRequests)
          .where(
            and(
              eq(Tables.relayScControlRequests.accountId, accountId),
              eq(Tables.relayScControlRequests.requestId, ref.requestId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "hydrate-request", cause }),
            ),
          );
        return rows[0] === undefined
          ? missing()
          : {
              _tag: "control-request",
              request: yield* decodeScControlRequest(rows[0]).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "parse-control-request",
                      cause,
                    }),
                ),
              ),
            };
      }
      case "run": {
        const row = yield* runById(accountId, ref.runId);
        return row === null
          ? missing()
          : {
              _tag: "run",
              run: withCurrentPendingReason(
                yield* runView(accountId, row),
                yield* currentControls(accountId),
              ),
            };
      }
      default: {
        const unhandled: never = ref;
        return unhandled;
      }
    }
  });
  const decodeMutation = Schema.decodeUnknownEffect(
    Schema.Tuple([Schema.Struct({ changedAt: Sc.AccountRevision })]),
  );
  const stampEntity = Effect.fn("relay.shared_context.stamp_entity")(function* (
    accountId: AccountId,
    entity: Sc.HydratedEntity,
  ): Effect.fn.Return<Sc.HydrateResult["entities"][number], AccountLedgerError> {
    switch (entity._tag) {
      case "tombstone":
        return { changedAt: entity.changedAt, entity };
      case "record":
        return { changedAt: entity.record.changedAt, entity };
      case "shared-project":
        return { changedAt: entity.project.changedAt, entity };
      case "link":
        return { changedAt: entity.link.captureChangedAt, entity };
      case "suppression":
        return { changedAt: entity.suppression.changedAt, entity };
      case "deletion":
        return { changedAt: entity.deletion.changedAt, entity };
      case "control-request":
        return { changedAt: entity.request.changedAt, entity };
      case "controls": {
        const rows = yield* db
          .select({ changedAt: Tables.relayScAccountControls.changedAt })
          .from(Tables.relayScAccountControls)
          .where(eq(Tables.relayScAccountControls.accountId, accountId))
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "controls-mutation", cause }),
            ),
          );
        const [mutation] = yield* decodeMutation(rows).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "parse-controls-mutation",
                cause,
              }),
          ),
        );
        return { changedAt: mutation.changedAt, entity };
      }
      case "source": {
        const rows = yield* db
          .select({ changedAt: Tables.relayScSources.publishedAt })
          .from(Tables.relayScSources)
          .where(
            and(
              eq(Tables.relayScSources.accountId, accountId),
              eq(Tables.relayScSources.sourceUnitId, entity.manifest.sourceUnitId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "source-mutation", cause }),
            ),
          );
        const [mutation] = yield* decodeMutation(rows).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "parse-source-mutation",
                cause,
              }),
          ),
        );
        return { changedAt: mutation.changedAt, entity };
      }
      case "run": {
        const rows = yield* db
          .select({ changedAt: Tables.relayScRuns.changedAt })
          .from(Tables.relayScRuns)
          .where(
            and(
              eq(Tables.relayScRuns.accountId, accountId),
              eq(Tables.relayScRuns.runId, entity.run.runId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "run-mutation", cause }),
            ),
          );
        const [mutation] = yield* decodeMutation(rows).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-run-mutation", cause }),
          ),
        );
        return { changedAt: mutation.changedAt, entity };
      }
      case "import-grant": {
        const rows = yield* db
          .select({ changedAt: Tables.relayScImportGrants.changedAt })
          .from(Tables.relayScImportGrants)
          .where(
            and(
              eq(Tables.relayScImportGrants.accountId, accountId),
              eq(Tables.relayScImportGrants.importGrantId, entity.grant.importGrantId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "import-mutation", cause }),
            ),
          );
        const [mutation] = yield* decodeMutation(rows).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "parse-import-mutation",
                cause,
              }),
          ),
        );
        return { changedAt: mutation.changedAt, entity };
      }
      default: {
        const unhandled: never = entity;
        return unhandled;
      }
    }
  });

  const sanitizedBody = (body: Sc.SharedRecordBody): Sc.SharedRecordBody => {
    switch (body._tag) {
      case "memory":
        return { ...body, claim: masked(body.claim) };
      case "correction":
        return { ...body, statement: masked(body.statement) };
      case "progress":
        return body;
      case "accepted-plan":
      case "plan-proposal":
        return { ...body, items: body.items.map((item) => ({ ...item, text: masked(item.text) })) };
      case "working-snapshot":
        return { ...body, summary: masked(body.summary) };
      case "review-item":
        return { ...body, candidate: masked(body.candidate) };
      default: {
        const unhandled: never = body;
        return unhandled;
      }
    }
  };
  const storeRecord = Effect.fn("relay.shared_context.store_record")(function* (
    write: AccountWrite,
    input: {
      readonly body: Sc.SharedRecordBody;
      readonly author: Sc.RecordAuthor;
      readonly evidence: ReadonlyArray<Sc.EvidenceRef>;
      readonly previous?: Sc.SharedRecord;
      readonly fingerprint?: Sc.ContentDigest;
    },
  ) {
    const body = sanitizedBody(input.body);
    const encoded = yield* encodeScSharedRecordBody(body).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "encode-record-body", cause }),
      ),
    );
    const byteLength = new TextEncoder().encode(stableStringify(encoded)).byteLength;
    const previousBytes =
      input.previous === undefined
        ? 0
        : new TextEncoder().encode(stableStringify(input.previous.body)).byteLength;
    const usage = yield* usageFor(write.accountId);
    if (
      byteLength > previousBytes &&
      (usage.limitBytes === null ||
        usage.storedBytes + usage.stagedBytes + byteLength - previousBytes > usage.limitBytes)
    )
      return null;
    const recordId =
      input.previous?.recordId ??
      (yield* random.uuidV4().pipe(
        Effect.flatMap(decodeScRecordId),
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "record-identity", cause }),
        ),
      ));
    const revision = yield* decodeScRecordRevision((input.previous?.revision ?? 0) + 1).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "record-revision", cause }),
      ),
    );
    const author = yield* encodeScRecordAuthor(input.author).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "encode-record-author", cause }),
      ),
    );
    const values = {
      kind: body._tag,
      revision,
      sharedProjectId: recordProject(body),
      body: encoded,
      author,
      state: "active" as const,
      changedAt: write.revision,
      claimFingerprint: input.fingerprint ?? null,
    };
    yield* db
      .insert(Tables.relayScRecords)
      .values({ accountId: write.accountId, recordId, ...values })
      .onConflictDoUpdate({
        target: [Tables.relayScRecords.accountId, Tables.relayScRecords.recordId],
        set: values,
      })
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "write-record", cause }),
        ),
      );
    yield* db
      .delete(Tables.relayScRecordEvidence)
      .where(
        and(
          eq(Tables.relayScRecordEvidence.accountId, write.accountId),
          eq(Tables.relayScRecordEvidence.recordId, recordId),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({
              operation: "replace-record-evidence",
              cause,
            }),
        ),
      );
    const sources = [...new Set(input.evidence.map((ref) => ref.sourceUnitId))];
    if (sources.length > 0)
      yield* db
        .insert(Tables.relayScRecordEvidence)
        .values(
          sources.map((sourceUnitId) => ({ accountId: write.accountId, recordId, sourceUnitId })),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "write-record-evidence",
                cause,
              }),
          ),
        );
    yield* db
      .update(Tables.relayScUsage)
      .set({ storedBytes: usage.storedBytes + byteLength - previousBytes })
      .where(eq(Tables.relayScUsage.accountId, write.accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "record-capacity", cause }),
        ),
      );
    yield* write.changed({ _tag: "record", recordId });
    return { recordId, revision };
  });
  const supersede = Effect.fn("relay.shared_context.supersede")(function* (
    write: AccountWrite,
    recordId: Sc.RecordId,
  ) {
    yield* db
      .update(Tables.relayScRecords)
      .set({ state: "superseded", changedAt: write.revision })
      .where(
        and(
          eq(Tables.relayScRecords.accountId, write.accountId),
          eq(Tables.relayScRecords.recordId, recordId),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "supersede-record", cause }),
        ),
      );
    yield* write.changed({ _tag: "record", recordId });
    yield* supersedeContesting(write, recordId);
  });
  const claimFingerprint = (scope: Sc.RecordScope, claim: string) =>
    digestText(Authority.claimFingerprintText(scope, claim));
  const candidateScope = (candidate: Sc.ModelCandidate): Sc.RecordScope => {
    switch (candidate._tag) {
      case "memory":
        return candidate.scope;
      case "working-snapshot":
        return {
          _tag: "work",
          sharedProjectId: candidate.workScope.sharedProjectId,
          workScopeId: candidate.workScope.workScopeId,
        };
      case "progress":
      case "plan-change":
        return { _tag: "project", sharedProjectId: candidate.sharedProjectId };
      default: {
        const unhandled: never = candidate;
        return unhandled;
      }
    }
  };
  const candidateText = (candidate: Sc.ModelCandidate): string => {
    switch (candidate._tag) {
      case "memory":
        return masked(candidate.claim);
      case "working-snapshot":
        return masked(candidate.summary);
      case "plan-change":
        return (
          candidate.items.map((item) => masked(item.text)).join("\n") || "Proposed plan change"
        );
      case "progress":
        return `${candidate.planItemKey}: ${candidate.state}`;
      default: {
        const unhandled: never = candidate;
        return unhandled;
      }
    }
  };
  const completeFragments = (
    manifests: ReadonlyArray<
      Pick<Sc.SourceUnitManifest, "sharedProjectId" | "streamKey" | "fragment">
    >,
  ) =>
    manifests.every((manifest) => {
      const fragment = manifest.fragment;
      if (fragment === undefined) return true;
      const group = manifests.filter(
        (item) =>
          item.sharedProjectId === manifest.sharedProjectId &&
          item.streamKey === manifest.streamKey &&
          item.fragment?.group === fragment.group,
      );
      return (
        group.length === fragment.count &&
        group.every((item) => item.fragment?.count === fragment.count) &&
        new Set(group.map((item) => item.fragment?.index)).size === fragment.count
      );
    });
  const publishRun = Effect.fn("relay.shared_context.publish_run")(function* (
    write: AccountWrite,
    env: BoundEnvironment,
    batch: Extract<Sc.EnvironmentBatch, { readonly _tag: "run-result" }>,
    previous: Sc.PublicationReceipt | null,
  ): Effect.fn.Return<ReadonlyArray<Sc.PublicationReceipt["items"][number]>, LedgerError> {
    const rejected = (
      reason: Sc.PublicationRejection,
    ): ReadonlyArray<Sc.PublicationReceipt["items"][number]> =>
      Array.from({ length: Math.max(1, batch.candidates.length) }, (_, index) => ({
        index,
        result: { _tag: "rejected", reason },
      }));
    const controls = yield* currentControls(write.accountId);
    const row = yield* runById(write.accountId, batch.runId);
    if (row === null || row.claimCredentialId !== env.credentialId || controls === null)
      return rejected("stale-claim");
    const run = yield* runView(write.accountId, row);
    const fence = Routine.fencePublication(
      {
        state: DayDreamPasses.authoritativeRunState(row),
        routineEnabled: controls.routine.enabled,
      },
      { environmentId: env.environmentId, claimEpoch: batch.claimEpoch },
      Date.parse(write.relayNowIso),
    );
    if (fence.kind === "fenced")
      return rejected(fence.reason === "routine-disabled" ? "routine-disabled" : "stale-claim");
    const candidates = yield* encodeScModelCandidates(batch.candidates).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "encode-run-candidates", cause }),
      ),
    );
    if (
      new TextEncoder().encode(stableStringify(candidates)).byteLength >
      Routine.DAY_DREAM_BOUNDS.maxOutputBytes
    )
      return rejected("integrity-mismatch");
    const inputs = yield* runInputsFor(write.accountId, run.runId);
    const planBaseline = row.claimPlanRefs;
    const known = new Set(inputs.map((input) => input.sourceUnitId));
    const outcomeIds = new Set(batch.outcomes.map((outcome) => outcome.input.sourceUnitId));
    if (
      outcomeIds.size !== batch.outcomes.length ||
      batch.outcomes.some((outcome) => !known.has(outcome.input.sourceUnitId)) ||
      inputs.some(
        (input) =>
          input.outcome === null &&
          !batch.outcomes.some((outcome) => outcome.input.sourceUnitId === input.sourceUnitId),
      )
    )
      return rejected("integrity-mismatch");
    const offers = yield* Effect.forEach(batch.candidates, (offered) => {
      const scope = candidateScope(offered);
      return Effect.map(digestText(Authority.candidateFingerprintText(offered)), (fingerprint) => ({
        offered,
        scope,
        fingerprint,
      }));
    });
    const facts = yield* evidenceFacts.read(write.accountId, {
      sourceUnitIds: new Set([
        ...inputs.flatMap((input) => (input.outcome === null ? [input.sourceUnitId] : [])),
        ...batch.candidates.flatMap((candidate) =>
          candidate._tag === "working-snapshot"
            ? []
            : candidate.evidence.map((ref) => ref.sourceUnitId),
        ),
      ]),
      covers: batch.candidates.flatMap((candidate) =>
        candidate._tag === "working-snapshot" ? candidate.covers : [],
      ),
      environmentId: env.environmentId,
      targetProjects: new Set(
        offers.flatMap((offer) =>
          offer.scope._tag === "personal" ? [] : [offer.scope.sharedProjectId],
        ),
      ),
      claimFingerprints: new Set(offers.map((offer) => offer.fingerprint)),
    });
    const items: Sc.PublicationReceipt["items"][number][] = [];
    for (const [index, { offered, scope, fingerprint }] of offers.entries()) {
      const old = previous?.items.find((item) => item.index === index);
      if (old !== undefined && old.result._tag !== "held") {
        items.push(old);
        continue;
      }
      let candidate = offered;
      const project = scope._tag === "personal" ? null : scope.sharedProjectId;
      const related = yield* recordFacts.forCandidate(write.accountId, {
        kind: candidate._tag,
        scope,
        fingerprint,
        supersedes: candidate._tag === "memory" ? (candidate.supersedes?.recordId ?? null) : null,
      });
      const contestedCorrection: Authority.CorrectionView | null =
        candidate._tag === "memory"
          ? Authority.correctionFor(
              {
                scope,
                claim: candidate.claim,
                claimFingerprint: fingerprint,
                supersedes: candidate.supersedes?.recordId ?? null,
              },
              related.corrections,
            )
          : null;
      const accepted = related.acceptedPlan;
      if (candidate._tag === "progress" || candidate._tag === "working-snapshot") {
        const baseline = planBaseline.find((entry) => entry.sharedProjectId === project);
        const acceptedRef =
          accepted === null ? null : { recordId: accepted.recordId, revision: accepted.revision };
        if (
          baseline === undefined ||
          stableStringify(baseline.accepted) !== stableStringify(acceptedRef)
        ) {
          items.push({ index, result: { _tag: "rejected", reason: "expected-revision-conflict" } });
          continue;
        }
        const planItemKey = candidate._tag === "progress" ? candidate.planItemKey : null;
        if (
          candidate._tag === "progress" &&
          (accepted === null ||
            accepted.body._tag !== "accepted-plan" ||
            !accepted.body.items.some((item) => item.key === planItemKey))
        ) {
          items.push({ index, result: { _tag: "rejected", reason: "out-of-scope" } });
          continue;
        }
      }
      const previousMemory = related.superseded;
      if (candidate._tag === "working-snapshot") {
        const workScope = candidate.workScope;
        const support = facts.sources.filter(
          (source) =>
            source.state === "published" &&
            source.manifest.workScopeId === workScope.workScopeId &&
            source.manifest.sharedProjectId === workScope.sharedProjectId &&
            candidate._tag === "working-snapshot" &&
            candidate.covers.some(
              (cover) =>
                cover.streamKey === source.manifest.streamKey &&
                source.manifest.range.last <= cover.throughUnit,
            ),
        );
        const canonical = (support.find((source) => known.has(source.sourceUnitId)) ?? support[0])
          ?.manifest;
        const expected =
          canonical?.workScope ??
          (canonical?.workScopeId === undefined
            ? undefined
            : {
                workScopeId: canonical.workScopeId,
                sharedProjectId: canonical.sharedProjectId,
                environmentId: canonical.origin.environmentId,
                threadId: canonical.origin._tag === "capture" ? canonical.origin.threadId : null,
                branch: null,
                label: "Historical work",
              });
        if (
          expected === undefined ||
          !Routine.sameWorkScope(expected, workScope) ||
          support.some(
            (source) =>
              source.manifest.workScope !== undefined &&
              !Routine.sameWorkScope(source.manifest.workScope, expected),
          ) ||
          !completeFragments(support.map((source) => source.manifest)) ||
          !candidate.gaps.every((gap) =>
            facts.sources.some((source) =>
              source.manifest.gaps.some(
                (actual) => stableStringify(actual) === stableStringify(gap),
              ),
            ),
          )
        ) {
          items.push({ index, result: { _tag: "rejected", reason: "out-of-scope" } });
          continue;
        }
        const canonicalScope = yield* decodeUnknownScWorkScope(expected).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-work-scope", cause }),
          ),
        );
        candidate = { ...candidate, workScope: canonicalScope };
      }
      const checked = Authority.assemble(
        { facts: facts.facts, writableProjects: facts.writableProjects },
        { candidate, claimFingerprint: fingerprint },
        {
          contestedCorrection,
          supersededCurrent:
            previousMemory === null
              ? null
              : {
                  ref: { recordId: previousMemory.recordId, revision: previousMemory.revision },
                  current: previousMemory.revision,
                },
          suppressedFingerprints: facts.suppressedFingerprints,
          acceptedPlan:
            accepted === null ? null : { recordId: accepted.recordId, revision: accepted.revision },
        },
      );
      if (!checked.support.some((fact) => known.has(fact.sourceUnitId))) {
        items.push({ index, result: { _tag: "rejected", reason: "out-of-scope" } });
        continue;
      }
      const decision = Authority.decide(checked);
      let body: Sc.SharedRecordBody;
      let resultTag: "published" | "review" | "proposal";
      switch (decision.kind) {
        case "reject": {
          const reason: Sc.PublicationRejection =
            decision.reason === "suppressed-claim"
              ? "suppressed-evidence"
              : decision.reason === "ineligible-evidence"
                ? checked.dropped.some((item) => item.why === "deleted")
                  ? "deleted-source"
                  : checked.dropped.some((item) => item.why === "suppressed")
                    ? "suppressed-evidence"
                    : "out-of-scope"
                : decision.reason;
          items.push({ index, result: { _tag: "rejected", reason } });
          continue;
        }
        case "preserve-correction":
          items.push({
            index,
            result: { _tag: "preserved-correction", correction: decision.correction },
          });
          continue;
        case "review":
          body = {
            _tag: "review-item",
            reason: decision.reason,
            scope,
            candidate: candidateText(candidate),
            sources: decision.sources,
            contests: decision.contests,
          };
          resultTag = "review";
          break;
        case "review-preserve-correction":
          body = {
            _tag: "review-item",
            reason: "correction-dispute",
            scope,
            candidate: candidateText(candidate),
            sources: decision.sources,
            contests: decision.correction,
          };
          resultTag = "review";
          break;
        case "proposal":
          body = { _tag: "plan-proposal", ...decision.proposal };
          resultTag = "proposal";
          break;
        case "publish": {
          resultTag = "published";
          const value = decision.write;
          switch (value.kind) {
            case "memory": {
              if (related.duplicate !== null) {
                items.push({
                  index,
                  result: {
                    _tag: "duplicate",
                    ref: { _tag: "record", recordId: related.duplicate.recordId },
                  },
                });
                continue;
              }
              body = {
                _tag: "memory",
                scope: value.scope,
                claim: value.claim,
                basis: value.basis,
                evidence: value.evidence,
              };
              break;
            }
            case "progress":
              body = { ...value, _tag: "progress" };
              break;
            case "working-snapshot":
              body = { ...value, _tag: "working-snapshot" };
              break;
            default: {
              const unhandled: never = value;
              return unhandled;
            }
          }
          break;
        }
        default: {
          const unhandled: never = decision;
          return unhandled;
        }
      }
      const evidence = checked.support.map((fact) => ({ sourceUnitId: fact.sourceUnitId }));
      const ref = yield* storeRecord(write, {
        body,
        author: { _tag: "routine", runId: run.runId, claimEpoch: batch.claimEpoch },
        evidence,
        fingerprint,
      });
      if (ref === null) {
        items.push({ index, result: { _tag: "held", reason: "capacity" } });
        continue;
      }
      if (
        decision.kind === "publish" &&
        decision.write.kind === "memory" &&
        decision.write.supersedes !== null
      )
        yield* supersede(write, decision.write.supersedes.recordId);
      items.push({
        index,
        result: { _tag: resultTag, ref: { _tag: "record", recordId: ref.recordId } },
      });
    }
    if (items.some((item) => item.result._tag === "held")) return items;
    const invalidInputs = new Set<Sc.SourceUnitId>();
    for (const item of items) {
      if (item.result._tag !== "rejected") continue;
      const candidate = batch.candidates[item.index];
      if (candidate === undefined) continue;
      const refs =
        candidate._tag === "working-snapshot"
          ? [...facts.facts.values()]
              .filter((fact) =>
                candidate.covers.some(
                  (cover) =>
                    fact.streamKey === cover.streamKey &&
                    fact.range !== undefined &&
                    fact.range.last <= cover.throughUnit,
                ),
              )
              .map((fact) => ({ sourceUnitId: fact.sourceUnitId }))
          : candidate.evidence;
      for (const ref of refs) invalidInputs.add(ref.sourceUnitId);
    }
    const committedOutcomes = { processed: 0, failed: 0, ineligible: 0, cancelled: 0 };
    for (const input of inputs) {
      if (input.outcome !== null) continue;
      const offered = batch.outcomes.find(
        (outcome) => outcome.input.sourceUnitId === input.sourceUnitId,
      );
      if (offered === undefined)
        return yield* new SharedContextLedgerPersistenceError({
          operation: "record-run-outcome",
          cause: "outcome missing",
        });
      const fact = facts.facts.get(offered.input.sourceUnitId);
      const outcome: Sc.InputOutcome =
        fact?.eligibility === "deleted"
          ? { ...offered, outcome: "cancelled", reason: "deleted" }
          : fact?.eligibility === "suppressed"
            ? { ...offered, outcome: "ineligible", reason: "suppressed" }
            : fact !== undefined && !facts.writableProjects.has(fact.sharedProjectId)
              ? { ...offered, outcome: "cancelled", reason: "link-revoked" }
              : fact?.eligibility !== "eligible"
                ? { ...offered, outcome: "failed", reason: "unavailable" }
                : invalidInputs.has(offered.input.sourceUnitId) && offered.outcome === "processed"
                  ? { ...offered, outcome: "failed", reason: "invalid-output" }
                  : offered.outcome === "cancelled" && offered.reason === "deleted"
                    ? { input: offered.input, outcome: "failed", reason: "invalid-output" }
                    : offered;
      committedOutcomes[outcome.outcome] += 1;
      yield* db
        .update(Tables.relayScRunInputs)
        .set({ outcome: outcome.outcome, outcomeReason: outcome.reason ?? null })
        .where(
          and(
            eq(Tables.relayScRunInputs.accountId, write.accountId),
            eq(Tables.relayScRunInputs.runId, run.runId),
            eq(Tables.relayScRunInputs.sourceUnitId, input.sourceUnitId),
            isNull(Tables.relayScRunInputs.outcome),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "record-run-outcome", cause }),
          ),
        );
    }
    yield* db
      .update(Tables.relayScRuns)
      .set({
        state: { _tag: "published", publishedAt: write.revision },
        claimEnvironmentId: null,
        claimCredentialId: null,
        leaseExpiresAt: null,
        changedAt: write.revision,
      })
      .where(
        and(
          eq(Tables.relayScRuns.accountId, write.accountId),
          eq(Tables.relayScRuns.runId, run.runId),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "publish-run", cause }),
        ),
      );
    yield* write.changed({ _tag: "run", runId: run.runId });
    yield* passes.settle(write, run.runId, committedOutcomes);
    return items;
  });

  const sanitizedCommand = (command: Sc.ProposableControlCommand): Sc.ProposableControlCommand => {
    switch (command._tag) {
      case "create-shared-project":
        return { ...command, name: masked(command.name) };
      case "correct-memory":
        return { ...command, statement: masked(command.statement) };
      case "set-provider-root":
        return { ...command, originLabel: masked(command.originLabel) };
      case "enable-shared-context":
      case "set-storage-limit":
      case "confirm-project-link":
      case "set-work-scope":
      case "unlink-project":
      case "set-capture":
      case "forget-memory":
      case "reverse-suppression":
      case "resolve-review":
      case "decide-proposal":
      case "delete-scope":
      case "set-routine":
      case "request-run-now":
      case "set-exposure":
      case "authorize-import":
      case "decide-control-request":
        return command;
      default: {
        const unhandled: never = command;
        return unhandled;
      }
    }
  };

  const applyControl = Effect.fn("relay.shared_context.apply_control")(function* (
    actor: ControlActor,
    command: Sc.DirectAccountControlCommand,
    write: AccountWrite,
    reviewedPreviewDigest?: Sc.ContentDigest,
  ): Effect.fn.Return<Sc.ControlOutcome, AccountLedgerError> {
    const existing = yield* currentControls(actor.accountId);
    if (command._tag !== "enable-shared-context" && existing === null)
      return { _tag: "rejected", reason: "not-enabled" };
    switch (command._tag) {
      case "enable-shared-context": {
        const initial = yield* decodeControls({
          capturePaused: false,
          captureChangedAt: write.revision,
          routine: {
            enabled: false,
            schedule: { localTime: "02:00", timeZone: "UTC" },
            profile: null,
            changedAt: write.revision,
          },
          exposures: [],
          providerRoots: [],
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "initial-controls", cause }),
          ),
        );
        const controls = yield* encodeControls(initial).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "encode-controls", cause }),
          ),
        );
        yield* db
          .insert(Tables.relayScAccountControls)
          .values({ accountId: actor.accountId, controls, changedAt: write.revision })
          .onConflictDoNothing()
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "enable-controls", cause }),
            ),
          );
        yield* db
          .insert(Tables.relayScUsage)
          .values({ accountId: actor.accountId, limitBytes: command.limitBytes })
          .onConflictDoNothing()
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "enable-capacity", cause }),
            ),
          );
        yield* write.changed({ _tag: "controls" });
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      }
      case "correct-memory": {
        const current =
          command.supersedes === null
            ? undefined
            : (yield* selections.records(write.accountId, [command.supersedes.recordId])).get(
                command.supersedes.recordId,
              );
        if (
          command.supersedes !== null &&
          (current === undefined ||
            current.state !== "active" ||
            current.record.revision !== command.supersedes.revision)
        )
          return { _tag: "rejected", reason: "stale-revision" };
        let fingerprint: Sc.ContentDigest | null = null;
        let target = current;
        for (let depth = 0; depth < 8 && target !== undefined && fingerprint === null; depth += 1) {
          if (target.fingerprint !== null) {
            fingerprint = target.fingerprint;
            break;
          }
          if (target.record.body._tag === "memory") {
            fingerprint = yield* claimFingerprint(
              target.record.body.scope,
              target.record.body.claim,
            );
            break;
          }
          if (target.record.body._tag === "correction" && target.record.body.supersedes !== null) {
            const nextId = target.record.body.supersedes;
            target = (yield* selections.records(write.accountId, [nextId])).get(nextId);
          } else {
            break;
          }
        }
        const resolvedFingerprint =
          fingerprint ?? (yield* claimFingerprint(command.scope, command.statement));
        const ref = yield* storeRecord(write, {
          body: {
            _tag: "correction",
            scope: command.scope,
            statement: command.statement,
            supersedes: command.supersedes?.recordId ?? null,
          },
          author: { _tag: "user", accountId: actor.accountId },
          evidence: [],
          fingerprint: resolvedFingerprint,
        });
        if (ref === null) return { _tag: "rejected", reason: "capacity" };
        if (current !== undefined) yield* supersede(write, current.record.recordId);
        return { _tag: "applied", refs: [{ _tag: "record", recordId: ref.recordId }] };
      }
      case "set-routine": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        yield* saveControls(write, {
          ...existing,
          routine: {
            enabled: command.enabled,
            schedule: command.schedule,
            profile: null,
            changedAt: write.revision,
          },
        });
        yield* passes.setRoutine(write, existing.routine, command);
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      }
      case "request-run-now": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        const requested = yield* passes.request(write, {
          schedule: existing.routine.schedule,
          linkedProjects: new Set(
            (yield* projectLinks(write.accountId))
              .filter((link) => link.state === "active")
              .map((link) => link.sharedProjectId),
          ),
          pendingReason: existing.routine.enabled ? "no-eligible-environment" : "routine-disabled",
        });
        const storedRun = yield* parseStoredRun(requested.row);
        const run = withCurrentPendingReason(
          {
            ...(yield* runView(write.accountId, storedRun)),
            state: DayDreamPasses.authoritativeRunState(storedRun),
          },
          existing,
        );
        return {
          _tag: "run-joined",
          runId: run.runId,
          state: run.state,
          passId: requested.passId,
        };
      }
      case "forget-memory": {
        const currentRevision = yield* decodeScAccountRevision(write.revision - 1).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "forget-head-revision", cause }),
          ),
        );
        const selected = yield* selections.forget(write.accountId, command.record, currentRevision);
        if (
          selected === null ||
          (yield* selections.activeSuppressionForRecord(write.accountId, command.record))
        )
          return { _tag: "rejected", reason: "stale-revision" };
        if (selected.digest !== command.previewDigest)
          return { _tag: "rejected", reason: "stale-preview" };
        if (selected.target.record.body._tag !== "memory")
          return { _tag: "rejected", reason: "not-found" };
        const fingerprint = yield* claimFingerprint(
          selected.target.record.body.scope,
          selected.target.record.body.claim,
        );
        const suppressionId = yield* random.uuidV4().pipe(
          Effect.flatMap(decodeScSuppressionId),
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "suppression-identity", cause }),
          ),
        );
        yield* db
          .insert(Tables.relayScSuppressions)
          .values({
            accountId: write.accountId,
            suppressionId,
            recordId: command.record.recordId,
            recordRevision: command.record.revision,
            unitIds: selected.plan.units.map((ref) => ref.sourceUnitId),
            claimFingerprint: fingerprint,
            state: "active",
            changedAt: write.revision,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "suppress-memory", cause }),
            ),
          );
        yield* write.changed({ _tag: "suppression", suppressionId });
        return { _tag: "applied", refs: [{ _tag: "suppression", suppressionId }] };
      }
      case "reverse-suppression": {
        const suppression = yield* selections.suppressionById(
          write.accountId,
          command.suppressionId,
        );
        if (
          suppression === null ||
          suppression.state !== "active" ||
          suppression.changedAt !== command.expectedChangedAt
        )
          return { _tag: "rejected", reason: "stale-revision" };
        yield* db
          .update(Tables.relayScSuppressions)
          .set({ state: "reversed", changedAt: write.revision })
          .where(
            and(
              eq(Tables.relayScSuppressions.accountId, write.accountId),
              eq(Tables.relayScSuppressions.suppressionId, command.suppressionId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "reverse-suppression",
                  cause,
                }),
            ),
          );
        yield* write.changed({ _tag: "suppression", suppressionId: command.suppressionId });
        return {
          _tag: "applied",
          refs: [{ _tag: "suppression", suppressionId: command.suppressionId }],
        };
      }
      case "decide-proposal": {
        const target = (yield* selections.records(write.accountId, [
          command.proposal.recordId,
        ])).get(command.proposal.recordId);
        if (
          target === undefined ||
          target.state !== "active" ||
          target.record.revision !== command.proposal.revision ||
          target.record.body._tag !== "plan-proposal" ||
          target.record.body.sharedProjectId !== command.sharedProjectId
        )
          return { _tag: "rejected", reason: "stale-revision" };
        if (command.decision === "reject") {
          yield* supersede(write, target.record.recordId);
          return { _tag: "applied", refs: [{ _tag: "record", recordId: target.record.recordId }] };
        }
        const [accepted] = yield* selections.projectRecords(write.accountId, {
          sharedProjectId: command.sharedProjectId,
          kind: "accepted-plan",
        });
        if (
          target.record.body.baseAccepted?.recordId !== accepted?.record.recordId ||
          target.record.body.baseAccepted?.revision !== accepted?.record.revision
        )
          return { _tag: "rejected", reason: "proposal-superseded" };
        const proposals = yield* selections.projectRecords(write.accountId, {
          sharedProjectId: command.sharedProjectId,
          kind: "plan-proposal",
        });
        const ref = yield* storeRecord(write, {
          body: {
            _tag: "accepted-plan",
            sharedProjectId: command.sharedProjectId,
            items: target.record.body.items,
            fromProposal: command.proposal,
          },
          author: { _tag: "user", accountId: actor.accountId },
          evidence: [],
        });
        if (ref === null) return { _tag: "rejected", reason: "capacity" };
        if (accepted !== undefined) yield* supersede(write, accepted.record.recordId);
        for (const item of proposals) yield* supersede(write, item.record.recordId);
        return { _tag: "applied", refs: [{ _tag: "record", recordId: ref.recordId }] };
      }
      case "resolve-review": {
        const target = (yield* selections.records(write.accountId, [
          command.reviewItem.recordId,
        ])).get(command.reviewItem.recordId);
        if (
          target === undefined ||
          target.state !== "active" ||
          target.record.revision !== command.reviewItem.revision ||
          target.record.body._tag !== "review-item"
        )
          return { _tag: "rejected", reason: "stale-revision" };
        const body = target.record.body;
        const contested =
          body.contests === null
            ? undefined
            : (yield* selections.records(write.accountId, [body.contests.recordId])).get(
                body.contests.recordId,
              );
        const validContested =
          contested !== undefined &&
          contested.state === "active" &&
          contested.record.revision === body.contests?.revision
            ? contested
            : undefined;
        if (
          command.resolution === "accept-candidate" &&
          body.contests !== null &&
          validContested === undefined
        )
          return { _tag: "rejected", reason: "stale-revision" };
        const refs: Sc.EntityRef[] = [{ _tag: "record", recordId: target.record.recordId }];
        if (command.resolution === "accept-candidate") {
          const facts = yield* selections.evidenceFacts(
            write.accountId,
            new Set(body.sources.map((source) => source.sourceUnitId)),
          );
          if (
            body.sources.some(
              (source) => facts.get(source.sourceUnitId)?.eligibility !== "eligible",
            )
          )
            return { _tag: "rejected", reason: "stale-revision" };
          const ref = yield* storeRecord(write, {
            body: {
              _tag: "memory",
              scope: body.scope,
              claim: body.candidate,
              basis: "review-resolved",
              evidence: body.sources,
            },
            author: { _tag: "user", accountId: actor.accountId },
            evidence: body.sources,
            fingerprint: yield* claimFingerprint(body.scope, body.candidate),
          });
          if (ref === null) return { _tag: "rejected", reason: "capacity" };
          if (validContested !== undefined) yield* supersede(write, validContested.record.recordId);
          refs.push({ _tag: "record", recordId: ref.recordId });
        }
        yield* supersede(write, target.record.recordId);
        return { _tag: "applied", refs };
      }
      case "set-work-scope": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        if ((yield* ownedEnvironment(actor.accountId, command.environmentId)) === undefined)
          return { _tag: "rejected", reason: "unknown-environment" };
        const link = yield* selections.projectLink(
          actor.accountId,
          command.environmentId,
          command.localProjectId,
        );
        if (
          link === null ||
          link.state !== "active" ||
          link.generation !== command.expectedGeneration
        )
          return { _tag: "rejected", reason: "link-conflict" };
        const chosen =
          command.workScopeId === null
            ? null
            : (yield* selections.workScope(actor.accountId, {
                sharedProjectId: link.sharedProjectId,
                id: command.workScopeId,
              }))?.scope;
        if (chosen === undefined) return { _tag: "rejected", reason: "not-found" };
        const selection = yield* decodeScWorkScopeSelection({
          environmentId: command.environmentId,
          localProjectId: command.localProjectId,
          sharedProjectId: link.sharedProjectId,
          linkGeneration: link.generation,
          workScopeId: command.workScopeId,
          ...(chosen === null ? {} : { label: chosen.label }),
          changedAt: write.revision,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "parse-work-scope-selection",
                cause,
              }),
          ),
        );
        yield* saveControls(write, {
          ...existing,
          workScopeSelections: [
            ...(existing.workScopeSelections ?? []).filter(
              (item) =>
                item.environmentId !== command.environmentId ||
                item.localProjectId !== command.localProjectId,
            ),
            selection,
          ],
        });
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      }
      case "set-exposure": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        if ((yield* ownedEnvironment(actor.accountId, command.target.environmentId)) === undefined)
          return { _tag: "rejected", reason: "unknown-environment" };
        const exposures = [
          ...existing.exposures.filter(
            (grant) => stableStringify(grant.target) !== stableStringify(command.target),
          ),
          { target: command.target, enabled: command.enabled, changedAt: write.revision },
        ];
        yield* saveControls(write, { ...existing, exposures });
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      }
      case "set-provider-root": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        if ((yield* ownedEnvironment(actor.accountId, command.environmentId)) === undefined)
          return { _tag: "rejected", reason: "unknown-environment" };
        const previous = existing.providerRoots.find(
          (root) =>
            root.environmentId === command.environmentId &&
            root.canonicalPath === command.canonicalPath &&
            root.kind === command.kind,
        );
        const rootId =
          previous?.rootId ??
          (yield* random.uuidV4().pipe(
            Effect.flatMap(decodeScProviderRootId),
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "root-identity", cause }),
            ),
          ));
        const root: Sc.ProviderRootGrant = {
          rootId,
          environmentId: command.environmentId,
          kind: command.kind,
          canonicalPath: command.canonicalPath,
          originLabel: masked(command.originLabel),
          ...(command.layout === undefined ? {} : { layout: command.layout }),
          ...(command.markdownKind === undefined ? {} : { markdownKind: command.markdownKind }),
          state: command.enabled ? "active" : "revoked",
        };
        yield* saveControls(write, {
          ...existing,
          providerRoots: [...existing.providerRoots.filter((item) => item.rootId !== rootId), root],
        });
        if (!command.enabled) {
          const grants = yield* db
            .select()
            .from(Tables.relayScImportGrants)
            .where(
              and(
                eq(Tables.relayScImportGrants.accountId, actor.accountId),
                eq(Tables.relayScImportGrants.rootId, rootId),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "read-root-imports",
                    cause,
                  }),
              ),
            );
          for (const grant of grants) {
            yield* db
              .update(Tables.relayScImportGrants)
              .set({ state: "revoked", changedAt: write.revision })
              .where(
                and(
                  eq(Tables.relayScImportGrants.accountId, actor.accountId),
                  eq(Tables.relayScImportGrants.importGrantId, grant.importGrantId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "revoke-root-import",
                      cause,
                    }),
                ),
              );
            yield* write.changed({
              _tag: "import-grant",
              importGrantId: yield* decodeScImportGrantId(grant.importGrantId).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "parse-import-identity",
                      cause,
                    }),
                ),
              ),
            });
          }
        }
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      }
      case "authorize-import": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        const owned = yield* ownedEnvironment(write.accountId, command.environmentId);
        if (owned === undefined) return { _tag: "rejected", reason: "unknown-environment" };
        if (
          !existing.providerRoots.some(
            (root) =>
              root.rootId === command.rootId &&
              root.environmentId === command.environmentId &&
              root.state === "active",
          )
        )
          return { _tag: "rejected", reason: "root-not-granted" };
        if (
          !(yield* selections.hasActiveProjectLink(
            write.accountId,
            command.environmentId,
            command.sharedProjectId,
          ))
        )
          return { _tag: "rejected", reason: "link-conflict" };
        const credentials = yield* db
          .select()
          .from(Legacy.relayEnvironmentCredentials)
          .where(
            and(
              eq(Legacy.relayEnvironmentCredentials.userId, write.accountId),
              eq(Legacy.relayEnvironmentCredentials.environmentId, command.environmentId),
              eq(
                Legacy.relayEnvironmentCredentials.environmentPublicKey,
                owned.environmentPublicKey,
              ),
              isNull(Legacy.relayEnvironmentCredentials.revokedAt),
            ),
          )
          .for("share")
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "read-import-binding",
                  cause,
                }),
            ),
          );
        const credential = credentials[0];
        if (credentials.length !== 1 || credential === undefined)
          return { _tag: "rejected", reason: "unknown-environment" };
        if (
          command.selections.length === 0 ||
          command.selections.some((selection) => selection.ranges.length === 0)
        )
          return { _tag: "rejected", reason: "stale-preview" };
        const existingGrants = yield* db
          .select()
          .from(Tables.relayScImportGrants)
          .where(eq(Tables.relayScImportGrants.accountId, write.accountId))
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "read-import-generations",
                  cause,
                }),
            ),
          );
        const generation = yield* decodeScImportGeneration(
          Math.max(0, ...existingGrants.map((grant) => grant.generation)) + 1,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "next-import-generation",
                cause,
              }),
          ),
        );
        const importGrantId = yield* random.uuidV4().pipe(
          Effect.flatMap(decodeScImportGrantId),
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "import-identity", cause }),
          ),
        );
        const bindingId = yield* decodeScBindingId(credential.credentialId).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "import-binding", cause }),
          ),
        );
        const encoded = yield* encodeScImportGrant({
          importGrantId,
          bindingId,
          environmentId: command.environmentId,
          previewId: command.previewId,
          rootId: command.rootId,
          sharedProjectId: command.sharedProjectId,
          selections: command.selections,
          generation,
          state: "authorized",
          grantedBy: actor.accountId,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "encode-import-grant", cause }),
          ),
        );
        yield* db
          .insert(Tables.relayScImportGrants)
          .values({ accountId: write.accountId, ...encoded, changedAt: write.revision })
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "authorize-import", cause }),
            ),
          );
        const ref: Sc.EntityRef = { _tag: "import-grant", importGrantId };
        yield* write.changed(ref);
        return { _tag: "applied", refs: [ref] };
      }
      case "decide-control-request": {
        const rows = yield* db
          .select()
          .from(Tables.relayScControlRequests)
          .where(
            and(
              eq(Tables.relayScControlRequests.accountId, actor.accountId),
              eq(Tables.relayScControlRequests.requestId, command.requestId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "read-control-request",
                  cause,
                }),
            ),
          );
        const row = rows[0];
        if (row === undefined || row.state !== "pending")
          return { _tag: "rejected", reason: "stale-revision" };
        const request = yield* decodeScControlRequest(row).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "parse-control-request",
                cause,
              }),
          ),
        );
        const resolveRequest = (
          state: "pending" | "accepted" | "rejected",
          changedAt: number = write.revision,
        ) =>
          db
            .update(Tables.relayScControlRequests)
            .set({ state, changedAt })
            .where(
              and(
                eq(Tables.relayScControlRequests.accountId, actor.accountId),
                eq(Tables.relayScControlRequests.requestId, command.requestId),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "resolve-control-request",
                    cause,
                  }),
              ),
            );
        yield* resolveRequest(command.decision === "accept" ? "accepted" : "rejected");
        if (command.decision === "reject") {
          yield* write.changed({ _tag: "control-request", requestId: command.requestId });
          return {
            _tag: "applied",
            refs: [{ _tag: "control-request", requestId: command.requestId }],
          };
        }
        const delegatedCommand =
          reviewedPreviewDigest !== undefined &&
          (request.command._tag === "delete-scope" || request.command._tag === "forget-memory")
            ? { ...request.command, previewDigest: reviewedPreviewDigest }
            : request.command;
        const outcome = yield* applyControl(actor, delegatedCommand, write);
        if (outcome._tag === "rejected") {
          yield* resolveRequest("pending", row.changedAt);
          return outcome;
        }
        yield* write.changed({ _tag: "control-request", requestId: command.requestId });
        return outcome;
      }
      case "delete-scope":
        return yield* applyDeletion(write, command.scope, command.previewDigest);
      case "set-storage-limit":
        yield* db
          .update(Tables.relayScUsage)
          .set({ limitBytes: command.limitBytes })
          .where(eq(Tables.relayScUsage.accountId, actor.accountId))
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "set-capacity", cause }),
            ),
          );
        yield* write.changed({ _tag: "controls" });
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      case "create-shared-project": {
        const id = yield* random.uuidV4().pipe(
          Effect.flatMap(decodeScSharedProjectId),
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "project-identity", cause }),
          ),
        );
        yield* db
          .insert(Tables.relayScSharedProjects)
          .values({
            accountId: actor.accountId,
            sharedProjectId: id,
            name: masked(command.name),
            changedAt: write.revision,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "create-project", cause }),
            ),
          );
        const ref: Sc.EntityRef = { _tag: "shared-project", sharedProjectId: id };
        yield* write.changed(ref);
        return { _tag: "applied", refs: [ref] };
      }
      case "confirm-project-link": {
        if ((yield* ownedEnvironment(actor.accountId, command.environmentId)) === undefined)
          return { _tag: "rejected", reason: "unknown-environment" };
        const projects = yield* db
          .select()
          .from(Tables.relayScSharedProjects)
          .where(
            and(
              eq(Tables.relayScSharedProjects.accountId, actor.accountId),
              eq(Tables.relayScSharedProjects.sharedProjectId, command.sharedProjectId),
              isNull(Tables.relayScSharedProjects.deletedAt),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "read-project", cause }),
            ),
          );
        if (projects.length === 0) return { _tag: "rejected", reason: "not-found" };
        const previous = yield* selections.projectLink(
          actor.accountId,
          command.environmentId,
          command.localProjectId,
        );
        if ((previous?.generation ?? null) !== command.expectedGeneration)
          return { _tag: "rejected", reason: "link-conflict" };
        const generation =
          previous?.state === "active" && previous.sharedProjectId === command.sharedProjectId
            ? previous.generation
            : (previous?.generation ?? 0) + 1;
        const next = {
          sharedProjectId: command.sharedProjectId,
          generation,
          state: "active" as const,
          captureEnabled:
            previous?.state === "active" && previous.sharedProjectId === command.sharedProjectId
              ? previous.captureEnabled
              : false,
          changedAt: write.revision,
        };
        yield* db
          .insert(Tables.relayScProjectLinks)
          .values({
            accountId: actor.accountId,
            environmentId: command.environmentId,
            localProjectId: command.localProjectId,
            ...next,
          })
          .onConflictDoUpdate({
            target: [
              Tables.relayScProjectLinks.accountId,
              Tables.relayScProjectLinks.environmentId,
              Tables.relayScProjectLinks.localProjectId,
            ],
            set: next,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "confirm-project-link",
                  cause,
                }),
            ),
          );
        const ref: Sc.EntityRef = {
          _tag: "link",
          environmentId: command.environmentId,
          localProjectId: command.localProjectId,
        };
        yield* write.changed(ref);
        return { _tag: "applied", refs: [ref] };
      }
      case "unlink-project": {
        const previous = yield* selections.projectLink(
          actor.accountId,
          command.environmentId,
          command.localProjectId,
        );
        if (previous === null || previous.generation !== command.expectedGeneration)
          return { _tag: "rejected", reason: "link-conflict" };
        yield* db
          .update(Tables.relayScProjectLinks)
          .set({
            state: "unlinked",
            captureEnabled: false,
            lastCaptureDisabledAt: write.revision,
            changedAt: write.revision,
          })
          .where(
            and(
              eq(Tables.relayScProjectLinks.accountId, actor.accountId),
              eq(Tables.relayScProjectLinks.environmentId, command.environmentId),
              eq(Tables.relayScProjectLinks.localProjectId, command.localProjectId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "unlink-project", cause }),
            ),
          );
        yield* db
          .update(Tables.relayScImportGrants)
          .set({ state: "revoked", changedAt: write.revision })
          .where(
            and(
              eq(Tables.relayScImportGrants.accountId, actor.accountId),
              eq(Tables.relayScImportGrants.environmentId, command.environmentId),
              eq(Tables.relayScImportGrants.sharedProjectId, previous.sharedProjectId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "revoke-project-imports",
                  cause,
                }),
            ),
          );
        const ref: Sc.EntityRef = {
          _tag: "link",
          environmentId: command.environmentId,
          localProjectId: command.localProjectId,
        };
        yield* write.changed(ref);
        return { _tag: "applied", refs: [ref] };
      }
      case "set-capture": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        if (command.target._tag === "account") {
          yield* saveControls(
            write,
            { ...existing, capturePaused: !command.enabled, captureChangedAt: write.revision },
            !command.enabled,
          );
          return { _tag: "applied", refs: [{ _tag: "controls" }] };
        }
        const target = command.target;
        const link = yield* selections.projectLink(
          actor.accountId,
          target.environmentId,
          target.localProjectId,
        );
        if (link === null || link.state !== "active")
          return { _tag: "rejected", reason: "not-found" };
        yield* db
          .update(Tables.relayScProjectLinks)
          .set({
            captureEnabled: command.enabled,
            changedAt: write.revision,
            ...(!command.enabled ? { lastCaptureDisabledAt: write.revision } : {}),
          })
          .where(
            and(
              eq(Tables.relayScProjectLinks.accountId, actor.accountId),
              eq(Tables.relayScProjectLinks.environmentId, target.environmentId),
              eq(Tables.relayScProjectLinks.localProjectId, target.localProjectId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "set-link-capture", cause }),
            ),
          );
        const ref: Sc.EntityRef = {
          _tag: "link",
          environmentId: target.environmentId,
          localProjectId: target.localProjectId,
        };
        yield* write.changed(ref);
        return { _tag: "applied", refs: [ref] };
      }
      case "rename-shared-project": {
        const rows = yield* db
          .select()
          .from(Tables.relayScSharedProjects)
          .where(
            and(
              eq(Tables.relayScSharedProjects.accountId, actor.accountId),
              eq(Tables.relayScSharedProjects.sharedProjectId, command.sharedProjectId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "read-project", cause }),
            ),
          );
        const project = rows[0];
        if (project === undefined || project.deletedAt !== null) {
          return { _tag: "rejected", reason: "not-found" };
        }
        if (project.changedAt !== command.expectedChangedAt) {
          return { _tag: "rejected", reason: "stale-revision" };
        }
        yield* db
          .update(Tables.relayScSharedProjects)
          .set({ name: masked(command.name), changedAt: write.revision })
          .where(
            and(
              eq(Tables.relayScSharedProjects.accountId, actor.accountId),
              eq(Tables.relayScSharedProjects.sharedProjectId, command.sharedProjectId),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "rename-project", cause }),
            ),
          );
        const ref: Sc.EntityRef = {
          _tag: "shared-project",
          sharedProjectId: command.sharedProjectId,
        };
        yield* write.changed(ref);
        return { _tag: "applied", refs: [ref] };
      }
      case "set-thread-capture": {
        if (!threadCaptureExclusion) return { _tag: "rejected", reason: "not-enabled" };
        if ((yield* ownedEnvironment(actor.accountId, command.environmentId)) === undefined) {
          if (!command.enabled) return { _tag: "rejected", reason: "unknown-environment" };
          // Allow releasing an existing active exclusion on a revoked environment while preserving its historical fence.
          const existing = yield* threadCapture.policy(actor.accountId, {
            environmentId: command.environmentId,
            threadId: command.threadId,
          });
          if (existing === null || !existing.excluded) {
            return { _tag: "rejected", reason: "unknown-environment" };
          }
        }
        return yield* threadCapture.set(write, command);
      }
      case "batch-control": {
        const items: Sc.SingleControlOutcome[] = [];
        for (const item of command.items) {
          switch (item._tag) {
            case "forget-memories": {
              const currentRevision = yield* decodeScAccountRevision(write.revision - 1).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "forget-batch-head-revision",
                      cause,
                    }),
                ),
              );
              const selected = yield* selections.forgetBatch(
                write.accountId,
                item.records,
                currentRevision,
              );
              if (
                selected === null ||
                (yield* selections.activeSuppressionsForRecords(
                  write.accountId,
                  selected.targets.map((entry) => entry.ref),
                ))
              ) {
                items.push({ _tag: "rejected", reason: "stale-revision" });
                break;
              }
              if (selected.digest !== item.previewDigest) {
                items.push({ _tag: "rejected", reason: "stale-preview" });
                break;
              }
              const refs: Sc.EntityRef[] = [];
              for (const entry of selected.targets) {
                const fingerprint = yield* claimFingerprint(entry.memory.scope, entry.memory.claim);
                const suppressionId = yield* random.uuidV4().pipe(
                  Effect.flatMap(decodeScSuppressionId),
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "batch-suppression-identity",
                        cause,
                      }),
                  ),
                );
                yield* db
                  .insert(Tables.relayScSuppressions)
                  .values({
                    accountId: write.accountId,
                    suppressionId,
                    recordId: entry.ref.recordId,
                    recordRevision: entry.ref.revision,
                    unitIds: [...entry.units],
                    claimFingerprint: fingerprint,
                    state: "active",
                    changedAt: write.revision,
                  })
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new SharedContextLedgerPersistenceError({
                          operation: "suppress-memory-batch",
                          cause,
                        }),
                    ),
                  );
                const ref: Sc.EntityRef = { _tag: "suppression", suppressionId };
                yield* write.changed(ref);
                refs.push(ref);
              }
              items.push({ _tag: "applied", refs });
              break;
            }
            case "decide-control-request": {
              if (item.decision === "accept") {
                const rows = yield* db
                  .select()
                  .from(Tables.relayScControlRequests)
                  .where(
                    and(
                      eq(Tables.relayScControlRequests.accountId, actor.accountId),
                      eq(Tables.relayScControlRequests.requestId, item.requestId),
                    ),
                  )
                  .limit(1)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new SharedContextLedgerPersistenceError({
                          operation: "read-batch-control-request",
                          cause,
                        }),
                    ),
                  );
                const row = rows[0];
                if (row === undefined || row.state !== "pending") {
                  items.push({ _tag: "rejected", reason: "stale-revision" });
                  break;
                }
                const request = yield* decodeScControlRequest(row).pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "parse-batch-control-request",
                        cause,
                      }),
                  ),
                );
                if (
                  request.command._tag === "delete-scope" ||
                  request.command._tag === "forget-memory"
                ) {
                  items.push({ _tag: "rejected", reason: "requires-reviewed-digest" });
                  break;
                }
              }
              const outcome = yield* applyControl(actor, item, write);
              if (outcome._tag === "batch") {
                return yield* new SharedContextLedgerPersistenceError({
                  operation: "nested-batch-outcome",
                  cause: outcome,
                });
              }
              items.push(outcome);
              break;
            }
            case "correct-memory":
            case "resolve-review":
            case "decide-proposal": {
              const outcome = yield* applyControl(actor, item, write);
              if (outcome._tag === "batch") {
                return yield* new SharedContextLedgerPersistenceError({
                  operation: "nested-batch-outcome",
                  cause: outcome,
                });
              }
              items.push(outcome);
              break;
            }
            default: {
              const unhandled: never = item;
              return unhandled;
            }
          }
        }
        return { _tag: "batch", items };
      }
      default: {
        const unhandled: never = command;
        return unhandled;
      }
    }
  });

  return SharedContextLedger.of({
    control: Effect.fn("relay.shared_context.control")(function* (actor, envelope) {
      const encoded = yield* encodeScDirectAccountControlEnvelope(envelope).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "encode-control", cause }),
        ),
      );
      const requestDigest = yield* digests
        .digest(Digest.sha256, new TextEncoder().encode(stableStringify(encoded)))
        .pipe(
          Effect.map(Hex.encode),
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "digest-control", cause }),
          ),
        );
      return yield* withAccountWrite({ accountId: actor.accountId, idempotency: null }, (write) =>
        Effect.gen(function* () {
          const head = yield* readHead(actor.accountId);
          if (head?.recoveryHold !== null && head?.recoveryHold !== undefined)
            return yield* new SharedContextRecoveryHold({
              accountId: actor.accountId,
              reason: head.recoveryHold,
            });
          const isBatch = envelope.command._tag === "batch-control";
          const batchReady = yield* batchReceiptsReady();
          const currentRevision = () =>
            decodeScAccountRevision(write.revision - 1).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "receipt-revision",
                    cause,
                  }),
              ),
            );
          if (isBatch && !batchReady) {
            write.skipCommit();
            return {
              actor: actor.accountId,
              accountRevision: yield* currentRevision(),
              outcome: { _tag: "rejected", reason: "not-enabled" },
            } satisfies Sc.ControlReceipt;
          }
          const receipts = yield* db
            .select()
            .from(Tables.relayScReceipts)
            .where(
              and(
                eq(Tables.relayScReceipts.accountId, actor.accountId),
                eq(Tables.relayScReceipts.idempotencyKey, envelope.idempotencyKey),
              ),
            )
            .limit(1)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "read-control-receipt",
                    cause,
                  }),
              ),
            );
          const saved = receipts[0];
          if (saved !== undefined) {
            write.skipCommit();
            const storedReceipt = yield* decodeStoredReceipt(saved.receipt).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "parse-control-receipt",
                    cause,
                  }),
              ),
            );
            if (
              isBatch ||
              saved.requestDigest !== requestDigest ||
              storedReceipt.kind !== "control"
            ) {
              return {
                actor: actor.accountId,
                accountRevision: yield* currentRevision(),
                outcome: { _tag: "rejected", reason: "idempotency-conflict" },
              } satisfies Sc.ControlReceipt;
            }
            return storedReceipt.receipt;
          }
          if (batchReady) {
            const batchReceipts = yield* db
              .select()
              .from(Tables.relayScBatchReceipts)
              .where(
                and(
                  eq(Tables.relayScBatchReceipts.accountId, actor.accountId),
                  eq(Tables.relayScBatchReceipts.idempotencyKey, envelope.idempotencyKey),
                ),
              )
              .limit(1)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "read-batch-control-receipt",
                      cause,
                    }),
                ),
              );
            const savedBatch = batchReceipts[0];
            if (savedBatch !== undefined) {
              write.skipCommit();
              const storedBatchReceipt = yield* decodeStoredBatchReceipt(savedBatch.receipt).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "parse-batch-control-receipt",
                      cause,
                    }),
                ),
              );
              if (!isBatch || savedBatch.requestDigest !== requestDigest) {
                return {
                  actor: actor.accountId,
                  accountRevision: yield* currentRevision(),
                  outcome: { _tag: "rejected", reason: "idempotency-conflict" },
                } satisfies Sc.ControlReceipt;
              }
              return storedBatchReceipt;
            }
          }
          const outcome = yield* applyControl(
            actor,
            envelope.command,
            write,
            envelope.reviewedPreviewDigest,
          );
          const receipt: Sc.ControlReceipt = {
            actor: actor.accountId,
            accountRevision: write.revision,
            outcome,
          };
          const wireReceipt = yield* encodeControlReceipt(receipt).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "encode-control-receipt",
                  cause,
                }),
            ),
          );
          if (isBatch) {
            yield* db
              .insert(Tables.relayScBatchReceipts)
              .values({
                accountId: actor.accountId,
                idempotencyKey: envelope.idempotencyKey,
                requestDigest,
                receipt: wireReceipt,
                accountRevision: write.revision,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "write-batch-control-receipt",
                      cause,
                    }),
                ),
              );
          } else {
            yield* db
              .insert(Tables.relayScReceipts)
              .values({
                accountId: actor.accountId,
                idempotencyKey: envelope.idempotencyKey,
                requestDigest,
                receipt: { kind: "control", receipt: wireReceipt },
                accountRevision: write.revision,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "write-control-receipt",
                      cause,
                    }),
                ),
              );
          }
          return receipt;
        }),
      );
    }),
    query: Effect.fn("relay.shared_context.query")(function* (actor, query) {
      if (query._tag === "overview") {
        return yield* overviews.read(actor.accountId, OverviewRead.overviewMode(query));
      }
      if (query._tag === "suppressions") {
        return yield* overviews.suppressions(actor.accountId, query);
      }
      if (query._tag === "records") {
        const pageSize = Math.min(query.limit, 500);
        return yield* transactions
          .withTransaction(
            Effect.gen(function* (): Effect.fn.Return<
              Extract<Sc.AccountQueryResult, { readonly _tag: "records" | "not-enabled" }>,
              AccountLedgerError | SqlError.SqlError
            > {
              yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
              const head = yield* readHead(actor.accountId);
              if (head?.recoveryHold !== null && head?.recoveryHold !== undefined)
                return yield* new SharedContextRecoveryHold({
                  accountId: actor.accountId,
                  reason: head.recoveryHold,
                });
              if (head === null || (yield* currentControls(actor.accountId)) === null)
                return { _tag: "not-enabled" };
              const rows = yield* db
                .select()
                .from(Tables.relayScRecords)
                .where(
                  and(
                    eq(Tables.relayScRecords.accountId, actor.accountId),
                    eq(Tables.relayScRecords.state, "active"),
                    query.sharedProjectId === null
                      ? undefined
                      : or(
                          isNull(Tables.relayScRecords.sharedProjectId),
                          eq(Tables.relayScRecords.sharedProjectId, query.sharedProjectId),
                        ),
                    query.kinds.length === 0
                      ? undefined
                      : inArray(Tables.relayScRecords.kind, [...query.kinds]),
                    query.after === null
                      ? undefined
                      : gt(Tables.relayScRecords.recordId, query.after),
                  ),
                )
                .orderBy(Tables.relayScRecords.recordId)
                .limit(pageSize + 1)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "query-records",
                        cause,
                      }),
                  ),
                );
              const records = yield* Effect.forEach(rows.slice(0, pageSize), (row) =>
                decodeUnknownScSharedRecord(row).pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({ operation: "parse-record", cause }),
                  ),
                ),
              );
              const memoryRevisions = new Map<string, number>(
                records.flatMap((record) =>
                  record.body._tag === "memory"
                    ? [[record.recordId, record.revision] as const]
                    : [],
                ),
              );
              const memoryRecordIds = [...memoryRevisions.keys()];
              const suppressionRows =
                memoryRecordIds.length === 0
                  ? []
                  : yield* db
                      .select()
                      .from(Tables.relayScSuppressions)
                      .where(
                        and(
                          eq(Tables.relayScSuppressions.accountId, actor.accountId),
                          eq(Tables.relayScSuppressions.state, "active"),
                          inArray(Tables.relayScSuppressions.recordId, memoryRecordIds),
                        ),
                      )
                      .pipe(
                        Effect.mapError(
                          (cause) =>
                            new SharedContextLedgerPersistenceError({
                              operation: "query-record-suppressions",
                              cause,
                            }),
                        ),
                      );
              const suppressions = yield* Effect.forEach(
                suppressionRows.filter(
                  (row) => memoryRevisions.get(row.recordId) === row.recordRevision,
                ),
                parseStoredSuppression,
              );
              return {
                _tag: "records",
                records,
                next: rows.length > pageSize ? (records.at(-1)?.recordId ?? null) : null,
                accountRevision: head.revision,
                suppressions,
              };
            }),
          )
          .pipe(
            Effect.catchTags({
              SqlError: (cause) =>
                Effect.fail(
                  new SharedContextLedgerPersistenceError({
                    operation: "query-records-transaction",
                    cause,
                  }),
                ),
            }),
          );
      }
      const currentHead = yield* readHead(actor.accountId);
      if (currentHead?.recoveryHold !== null && currentHead?.recoveryHold !== undefined)
        return yield* new SharedContextRecoveryHold({
          accountId: actor.accountId,
          reason: currentHead.recoveryHold,
        });
      if (query._tag === "record") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        const rows = yield* db
          .select()
          .from(Tables.relayScRecords)
          .where(
            and(
              eq(Tables.relayScRecords.accountId, actor.accountId),
              eq(Tables.relayScRecords.recordId, query.recordId),
              eq(Tables.relayScRecords.state, "active"),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "query-record", cause }),
            ),
          );
        const row = rows[0];
        if (row === undefined || row.body === null) return { _tag: "not-found" };
        return {
          _tag: "record",
          record: yield* decodeUnknownScSharedRecord(row).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "parse-queried-record",
                  cause,
                }),
            ),
          ),
        };
      }
      if (query._tag === "run") {
        const controls = yield* currentControls(actor.accountId);
        if (controls === null) return { _tag: "not-enabled" };
        const rows = yield* db
          .select()
          .from(Tables.relayScRuns)
          .where(
            and(
              eq(Tables.relayScRuns.accountId, actor.accountId),
              eq(Tables.relayScRuns.runId, query.runId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) => new SharedContextLedgerPersistenceError({ operation: "query-run", cause }),
            ),
            Effect.flatMap((rows) => Effect.forEach(rows, parseStoredRun)),
          );
        if (rows[0] === undefined) return { _tag: "not-found" };
        const view = yield* runView(actor.accountId, rows[0]);
        return {
          _tag: "run",
          run: withCurrentPendingReason(
            { ...view, state: DayDreamPasses.authoritativeRunState(rows[0]) },
            controls,
          ),
        };
      }
      if (query._tag === "import-grants") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        const limit = Math.min(query.limit, 100);
        const rows = yield* db
          .select()
          .from(Tables.relayScImportGrants)
          .where(
            and(
              eq(Tables.relayScImportGrants.accountId, actor.accountId),
              query.environmentId === null
                ? undefined
                : eq(Tables.relayScImportGrants.environmentId, query.environmentId),
              query.previewId === undefined
                ? undefined
                : eq(Tables.relayScImportGrants.previewId, query.previewId),
              query.after === null
                ? undefined
                : gt(Tables.relayScImportGrants.importGrantId, query.after),
            ),
          )
          .orderBy(Tables.relayScImportGrants.importGrantId)
          .limit(limit + 1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "query-import-grants",
                  cause,
                }),
            ),
          );
        const grants = yield* decodeScImportGrantArray(
          rows.slice(0, limit).map((row) => ({ ...row, grantedBy: actor.accountId })),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-import-grants", cause }),
          ),
        );
        return {
          _tag: "import-grants",
          grants,
          next: rows.length > limit ? (grants.at(-1)?.importGrantId ?? null) : null,
        };
      }
      if (query._tag === "work-scopes") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        if ((yield* ownedEnvironment(actor.accountId, query.environmentId)) === undefined)
          return { _tag: "not-found" };
        const link = yield* selections.projectLink(
          actor.accountId,
          query.environmentId,
          query.localProjectId,
        );
        if (
          link === null ||
          link.generation !== query.expectedGeneration ||
          link.state !== "active"
        )
          return { _tag: "not-found" };
        const page = yield* selections.workScopes(actor.accountId, {
          sharedProjectId: link.sharedProjectId,
          after: query.after,
          limit: Math.min(query.limit, 50),
        });
        return {
          _tag: "work-scopes",
          link,
          scopes: page.scopes,
          next: page.next,
        };
      }
      if (query._tag === "record-ids") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        const rows = yield* db
          .select()
          .from(Tables.relayScRecords)
          .where(
            and(
              eq(Tables.relayScRecords.accountId, actor.accountId),
              eq(Tables.relayScRecords.state, "active"),
              inArray(Tables.relayScRecords.recordId, [...query.recordIds]),
            ),
          )
          .orderBy(Tables.relayScRecords.recordId)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "query-record-ids", cause }),
            ),
          );
        const records = yield* Effect.forEach(rows, (row) =>
          decodeUnknownScSharedRecord(row).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "parse-record", cause }),
            ),
          ),
        );
        return { _tag: "records", records, next: null };
      }
      if (query._tag === "deletion-preview") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        return {
          _tag: "deletion-preview",
          preview: yield* deletionPreview(actor.accountId, query.scope, query.summary === true),
        };
      }
      if (query._tag === "source") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        const source = yield* sourceFor(actor.accountId, query.sourceUnitId);
        if (source === undefined || source.state !== "published") return { _tag: "not-found" };
        const text = yield* bodyFor(actor.accountId, source.manifest).pipe(
          Effect.catchTags({
            SharedContextUploadRejected: (cause) =>
              Effect.fail(
                new SharedContextLedgerPersistenceError({ operation: "read-source-body", cause }),
              ),
          }),
        );
        return text === null
          ? { _tag: "not-found" }
          : { _tag: "source", source: { manifest: source.manifest, maskedText: text } };
      }
      if (query._tag === "forget-preview") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        const headRevision =
          currentHead?.revision ??
          (yield* decodeScAccountRevision(0).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "forget-head-revision",
                  cause,
                }),
            ),
          ));
        const selected = yield* selections.forget(actor.accountId, query.record, headRevision);
        return selected === null
          ? { _tag: "not-found" }
          : {
              _tag: "forget-preview",
              preview: {
                record: query.record,
                units: selected.plan.units,
                collateral: selected.plan.collateral,
                digest: selected.digest,
              },
            };
      }
      if (query._tag === "forget-batch-preview") {
        if (!(yield* batchReceiptsReady()) || (yield* currentControls(actor.accountId)) === null) {
          return { _tag: "not-enabled" };
        }
        const headRevision =
          currentHead?.revision ??
          (yield* decodeScAccountRevision(0).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "forget-batch-head-revision",
                  cause,
                }),
            ),
          ));
        const selected = yield* selections.forgetBatch(
          actor.accountId,
          query.records,
          headRevision,
        );
        return selected === null
          ? { _tag: "not-found" }
          : {
              _tag: "forget-batch-preview",
              preview: {
                records: selected.targets.map((entry) => entry.ref),
                units: selected.plan.units,
                collateral: selected.plan.collateral,
                digest: selected.digest,
              },
            };
      }
      if (query._tag === "pass") {
        const controls = yield* currentControls(actor.accountId);
        if (controls === null) return { _tag: "not-enabled" };
        const detail = yield* passes.detail(
          actor.accountId,
          query.passId,
          currentPendingReason(controls),
        );
        return detail === null ? { _tag: "not-found" } : { _tag: "pass", ...detail };
      }
      const unhandled: never = query;
      return unhandled;
    }),
    binding: Effect.fn("relay.shared_context.binding")(function* (env, cursor) {
      return yield* transactions
        .withTransaction(
          Effect.gen(function* () {
            yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
            const { head, bindingId } = yield* liveEnvironment(env);
            if (
              cursor !== null &&
              cursor.epoch === head.epoch &&
              cursor.revision === head.revision &&
              cursor.changeId === head.headChangeId
            )
              yield* storeSyncCursor(env, bindingId, cursor);
            return {
              accountId: env.accountId,
              environmentId: env.environmentId,
              bindingId,
              enabled: true,
              epoch: head.epoch,
              head: head.revision,
              headChangeId: head.headChangeId,
            };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(
                new SharedContextLedgerPersistenceError({ operation: "read-binding", cause }),
              ),
          }),
        );
    }),
    stageChunk: Effect.fn("relay.shared_context.stage_chunk")(function* (env, chunk) {
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, (write) =>
        Effect.gen(function* () {
          const manifest = chunk.manifest;
          const rejection = yield* uploadRejection(env, manifest);
          if (rejection !== null)
            return yield* new SharedContextUploadRejected({
              accountId: env.accountId,
              reason: rejection === "integrity-mismatch" ? "integrity" : "policy",
              ...(rejection === "capture-disabled-after-capture" ? { rejection } : {}),
            });
          const decoded = Base64.decode(chunk.base64);
          const expected = manifest.chunks[chunk.index];
          if (
            Result.isFailure(decoded) ||
            expected === undefined ||
            expected.digest !== chunk.digest ||
            expected.byteLength !== decoded.success.byteLength
          )
            return yield* new SharedContextUploadRejected({
              accountId: env.accountId,
              reason: "integrity",
            });
          const bytes = decoded.success;
          const digest = yield* digests.digest(Digest.sha256, bytes).pipe(
            Effect.map(Hex.encode),
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "stage-integrity", cause }),
            ),
          );
          const partial = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
          if (digest !== chunk.digest || masked(partial) !== partial)
            return yield* new SharedContextUploadRejected({
              accountId: env.accountId,
              reason: "integrity",
            });
          const chunks = yield* chunksFor(env.accountId, manifest.sourceUnitId);
          const existing = chunks.find((item) => item.chunkIndex === chunk.index);
          if (existing !== undefined) {
            if (
              existing.digest !== chunk.digest ||
              existing.credentialId !== env.credentialId ||
              stableStringify([...existing.body]) !== stableStringify([...bytes])
            )
              return yield* new SharedContextUploadRejected({
                accountId: env.accountId,
                reason: "integrity",
              });
            write.skipCommit();
            return true;
          }
          const usage = yield* usageFor(env.accountId);
          if (
            usage.limitBytes === null ||
            usage.storedBytes + usage.stagedBytes + bytes.byteLength > usage.limitBytes
          )
            return yield* new SharedContextUploadRejected({
              accountId: env.accountId,
              reason: "capacity",
            });
          if (chunks.length + 1 === manifest.chunks.length) {
            const complete = new Map(chunks.map((stored) => [stored.chunkIndex, stored.body]));
            complete.set(chunk.index, NodeBuffer.Buffer.from(bytes));
            const whole = new Uint8Array(manifest.byteLength);
            let offset = 0;
            for (const part of manifest.chunks) {
              const body = complete.get(part.index);
              if (
                body === undefined ||
                body.byteLength !== part.byteLength ||
                offset + body.byteLength > whole.byteLength
              )
                return yield* new SharedContextUploadRejected({
                  accountId: env.accountId,
                  reason: "integrity",
                });
              whole.set(body, offset);
              offset += body.byteLength;
            }
            yield* requireMaskedUpload(env.accountId, manifest, whole);
          }
          const encoded = yield* encodeScSourceUnitManifest(manifest).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "encode-source", cause }),
            ),
          );
          yield* db
            .insert(Tables.relayScSources)
            .values({
              accountId: env.accountId,
              sourceUnitId: manifest.sourceUnitId,
              sharedProjectId: manifest.sharedProjectId,
              streamKey: manifest.streamKey,
              rangeFirst: manifest.range.first,
              rangeLast: manifest.range.last,
              origin: encoded.origin,
              manifest: encoded,
              state: "staging",
              byteLength: manifest.byteLength,
              publishedAt: null,
            })
            .onConflictDoNothing()
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "stage-source-header",
                    cause,
                  }),
              ),
            );
          yield* db
            .insert(Tables.relayScStagedChunks)
            .values({
              accountId: env.accountId,
              sourceUnitId: manifest.sourceUnitId,
              chunkIndex: chunk.index,
              digest: chunk.digest,
              body: NodeBuffer.Buffer.from(bytes),
              environmentId: env.environmentId,
              credentialId: env.credentialId,
              stagedAt: write.relayNowIso,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "stage-source-chunk",
                    cause,
                  }),
              ),
            );
          yield* db
            .update(Tables.relayScUsage)
            .set({ stagedBytes: usage.stagedBytes + bytes.byteLength })
            .where(eq(Tables.relayScUsage.accountId, env.accountId))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "stage-capacity", cause }),
              ),
            );
          write.skipCommit();
          return true;
        }),
      );
    }),
    publish: Effect.fn("relay.shared_context.publish")(function* (env, envelope) {
      const wire = yield* encodeScPublicationEnvelope(envelope).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "encode-publication", cause }),
        ),
      );
      const requestDigest = yield* digests
        .digest(Digest.sha256, new TextEncoder().encode(stableStringify(wire)))
        .pipe(
          Effect.map(Hex.encode),
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "digest-publication", cause }),
          ),
        );
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, (write) =>
        Effect.gen(function* () {
          yield* liveEnvironment(env);
          const rows = yield* db
            .select()
            .from(Tables.relayScReceipts)
            .where(
              and(
                eq(Tables.relayScReceipts.accountId, env.accountId),
                eq(Tables.relayScReceipts.idempotencyKey, envelope.idempotencyKey),
              ),
            )
            .limit(1)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "read-publication-receipt",
                    cause,
                  }),
              ),
            );
          const saved = rows[0];
          if (saved === undefined && (yield* batchReceiptsReady())) {
            const batchRows = yield* db
              .select({ idempotencyKey: Tables.relayScBatchReceipts.idempotencyKey })
              .from(Tables.relayScBatchReceipts)
              .where(
                and(
                  eq(Tables.relayScBatchReceipts.accountId, env.accountId),
                  eq(Tables.relayScBatchReceipts.idempotencyKey, envelope.idempotencyKey),
                ),
              )
              .limit(1)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "read-publication-batch-receipt",
                      cause,
                    }),
                ),
              );
            if (batchRows.length > 0) {
              write.skipCommit();
              return {
                accountRevision: yield* decodeScAccountRevision(write.revision - 1).pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "receipt-revision",
                        cause,
                      }),
                  ),
                ),
                replayed: true,
                items: [{ index: 0, result: { _tag: "rejected", reason: "integrity-mismatch" } }],
              } satisfies Sc.PublicationReceipt;
            }
          }
          let previous: Sc.PublicationReceipt | null = null;
          if (saved !== undefined) {
            const storedReceipt = yield* decodeStoredReceipt(saved.receipt).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "parse-publication-receipt",
                    cause,
                  }),
              ),
            );
            if (saved.requestDigest !== requestDigest || storedReceipt.kind !== "publication") {
              write.skipCommit();
              return {
                accountRevision: yield* decodeScAccountRevision(write.revision - 1).pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "receipt-revision",
                        cause,
                      }),
                  ),
                ),
                replayed: true,
                items: [{ index: 0, result: { _tag: "rejected", reason: "integrity-mismatch" } }],
              } satisfies Sc.PublicationReceipt;
            }
            previous = storedReceipt.receipt;
            if (!previous.items.some((item) => item.result._tag === "held")) {
              write.skipCommit();
              return { ...previous, replayed: true };
            }
          }
          const items: Sc.PublicationReceipt["items"][number][] = [];
          switch (envelope.batch._tag) {
            case "run-result":
              items.push(...(yield* publishRun(write, env, envelope.batch, previous)));
              break;
            case "propose-control": {
              if (!isAgentProposalCommand(envelope.batch.command)) {
                items.push({ index: 0, result: { _tag: "rejected", reason: "out-of-scope" } });
                break;
              }
              if (envelope.batch.localProjectId !== undefined) {
                const link = yield* selections.projectLink(
                  env.accountId,
                  env.environmentId,
                  envelope.batch.localProjectId,
                );
                if (link === null || link.state !== "active") {
                  items.push({ index: 0, result: { _tag: "rejected", reason: "link-inactive" } });
                  break;
                }
                const proposed = envelope.batch.command;
                let rejectReason: Sc.PublicationRejection | null = null;
                switch (proposed._tag) {
                  case "correct-memory":
                    if (
                      proposed.scope._tag !== "personal" &&
                      proposed.scope.sharedProjectId !== link.sharedProjectId
                    ) {
                      rejectReason = "out-of-scope";
                    }
                    break;
                  case "set-work-scope":
                    if (
                      proposed.environmentId !== env.environmentId ||
                      proposed.localProjectId !== envelope.batch.localProjectId
                    ) {
                      rejectReason = "out-of-scope";
                    } else if (proposed.expectedGeneration !== link.generation) {
                      rejectReason = "link-generation-stale";
                    }
                    break;
                  case "delete-scope": {
                    switch (proposed.scope._tag) {
                      case "shared-project":
                        if (proposed.scope.sharedProjectId !== link.sharedProjectId) {
                          rejectReason = "out-of-scope";
                        }
                        break;
                      case "thread-history":
                        if (proposed.scope.environmentId !== env.environmentId) {
                          rejectReason = "out-of-scope";
                        }
                        break;
                      case "record": {
                        const target = (yield* selections.records(env.accountId, [
                          proposed.scope.recordId,
                        ])).get(proposed.scope.recordId);
                        if (target !== undefined) {
                          const projectId = recordProject(target.record.body);
                          if (projectId !== null && projectId !== link.sharedProjectId) {
                            rejectReason = "out-of-scope";
                          }
                        }
                        break;
                      }
                      case "source-units": {
                        if (proposed.scope.sourceUnitIds.length > 0) {
                          const sourceRows = yield* db
                            .select({ sharedProjectId: Tables.relayScSources.sharedProjectId })
                            .from(Tables.relayScSources)
                            .where(
                              and(
                                eq(Tables.relayScSources.accountId, env.accountId),
                                inArray(Tables.relayScSources.sourceUnitId, [
                                  ...proposed.scope.sourceUnitIds,
                                ]),
                              ),
                            )
                            .pipe(
                              Effect.mapError(
                                (cause) =>
                                  new SharedContextLedgerPersistenceError({
                                    operation: "propose-control-sources",
                                    cause,
                                  }),
                              ),
                            );
                          if (
                            sourceRows.some((row) => row.sharedProjectId !== link.sharedProjectId)
                          ) {
                            rejectReason = "out-of-scope";
                          }
                        }
                        break;
                      }
                      default: {
                        const unhandled: never = proposed.scope;
                        rejectReason = unhandled;
                      }
                    }
                    break;
                  }
                  case "forget-memory":
                  case "resolve-review":
                  case "decide-proposal": {
                    if (
                      proposed._tag === "decide-proposal" &&
                      proposed.sharedProjectId !== link.sharedProjectId
                    ) {
                      rejectReason = "out-of-scope";
                      break;
                    }
                    const targetId =
                      proposed._tag === "forget-memory"
                        ? proposed.record.recordId
                        : proposed._tag === "resolve-review"
                          ? proposed.reviewItem.recordId
                          : proposed.proposal.recordId;
                    const target = (yield* selections.records(env.accountId, [targetId])).get(
                      targetId,
                    );
                    if (target !== undefined) {
                      const projectId = recordProject(target.record.body);
                      if (projectId !== null && projectId !== link.sharedProjectId) {
                        rejectReason = "out-of-scope";
                      }
                    }
                    break;
                  }
                  default: {
                    const unhandled: never = proposed;
                    rejectReason = unhandled;
                  }
                }
                if (rejectReason !== null) {
                  items.push({ index: 0, result: { _tag: "rejected", reason: rejectReason } });
                  break;
                }
              }
              const requestId = yield* random.uuidV4().pipe(
                Effect.flatMap(decodeScControlRequestId),
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "request-identity",
                      cause,
                    }),
                ),
              );
              const command = yield* encodeScUserControlCommand(
                sanitizedCommand(envelope.batch.command),
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "encode-proposed-control",
                      cause,
                    }),
                ),
              );
              const proposer = yield* encodeScAgentProposer(envelope.batch.proposer).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "encode-proposer",
                      cause,
                    }),
                ),
              );
              yield* db
                .insert(Tables.relayScControlRequests)
                .values({
                  accountId: env.accountId,
                  requestId,
                  environmentId: env.environmentId,
                  proposer,
                  command,
                  state: "pending",
                  changedAt: write.revision,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "propose-control",
                        cause,
                      }),
                  ),
                );
              const ref: Sc.EntityRef = { _tag: "control-request", requestId };
              yield* write.changed(ref);
              items.push({ index: 0, result: { _tag: "proposal", ref } });
              break;
            }
            case "captured":
            case "imported":
              for (const [index, manifest] of envelope.batch.items.entries()) {
                const old = previous?.items.find((item) => item.index === index);
                const result =
                  old !== undefined && old.result._tag !== "held"
                    ? old.result
                    : (envelope.batch._tag === "imported" &&
                          (manifest.origin._tag !== "import" ||
                            manifest.origin.importGrantId !== envelope.batch.importGrantId)) ||
                        (envelope.batch._tag === "captured" && manifest.origin._tag !== "capture")
                      ? ({ _tag: "rejected", reason: "grant-mismatch" } satisfies Sc.ItemResult)
                      : yield* publishSource(env, manifest, write);
                items.push({ index, result });
              }
              if (envelope.batch._tag === "imported") {
                const rows = yield* db
                  .select()
                  .from(Tables.relayScImportGrants)
                  .where(
                    and(
                      eq(Tables.relayScImportGrants.accountId, env.accountId),
                      eq(Tables.relayScImportGrants.importGrantId, envelope.batch.importGrantId),
                    ),
                  )
                  .limit(1)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new SharedContextLedgerPersistenceError({
                          operation: "read-import-completion",
                          cause,
                        }),
                    ),
                  );
                const row = rows[0];
                if (row !== undefined && row.state === "authorized") {
                  const grant = yield* decodeScImportGrant({
                    ...row,
                    grantedBy: env.accountId,
                  }).pipe(
                    Effect.mapError(
                      (cause) =>
                        new SharedContextLedgerPersistenceError({
                          operation: "parse-import-completion",
                          cause,
                        }),
                    ),
                  );
                  const sources = (yield* selections.sourcesByImportGrant(
                    env.accountId,
                    grant.importGrantId,
                  )).filter(
                    (source) => Imports.verifyImportManifest(grant, source.manifest) === "matches",
                  );
                  if (
                    grant.selections.every((selection) =>
                      selection.ranges.every((range) =>
                        sources.some(
                          (source) =>
                            source.manifest.origin._tag === "import" &&
                            source.manifest.origin.artifactKey === selection.artifactKey &&
                            source.manifest.range.first === range.first &&
                            source.manifest.range.last === range.last,
                        ),
                      ),
                    )
                  ) {
                    yield* db
                      .update(Tables.relayScImportGrants)
                      .set({ state: "uploaded", changedAt: write.revision })
                      .where(
                        and(
                          eq(Tables.relayScImportGrants.accountId, env.accountId),
                          eq(Tables.relayScImportGrants.importGrantId, grant.importGrantId),
                        ),
                      )
                      .pipe(
                        Effect.mapError(
                          (cause) =>
                            new SharedContextLedgerPersistenceError({
                              operation: "complete-import-grant",
                              cause,
                            }),
                        ),
                      );
                    yield* write.changed({
                      _tag: "import-grant",
                      importGrantId: grant.importGrantId,
                    });
                  }
                }
              }
              break;
            default: {
              const unhandled: never = envelope.batch;
              return unhandled;
            }
          }
          const receipt: Sc.PublicationReceipt = {
            accountRevision: write.revision,
            replayed: false,
            items,
          };
          const encoded = yield* encodeScPublicationReceipt(receipt).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({
                  operation: "encode-publication-receipt",
                  cause,
                }),
            ),
          );
          yield* db
            .insert(Tables.relayScReceipts)
            .values({
              accountId: env.accountId,
              idempotencyKey: envelope.idempotencyKey,
              requestDigest,
              receipt: { kind: "publication", receipt: encoded },
              accountRevision: write.revision,
            })
            .onConflictDoUpdate({
              target: [Tables.relayScReceipts.accountId, Tables.relayScReceipts.idempotencyKey],
              set: {
                receipt: { kind: "publication", receipt: encoded },
                accountRevision: write.revision,
              },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "write-publication-receipt",
                    cause,
                  }),
              ),
            );
          return receipt;
        }),
      );
    }),
    pull: Effect.fn("relay.shared_context.pull")(function* (env, request) {
      return yield* transactions
        .withTransaction(
          Effect.gen(function* (): Effect.fn.Return<
            Sc.PullResult,
            LedgerError | import("effect/sql/SqlError").SqlError
          > {
            yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
            const { head, bindingId } = yield* liveEnvironment(env);
            const cursor = request.cursor;
            if (cursor === null || (cursor.revision > 0 && cursor.changeId === null))
              return { _tag: "snapshot-required", epoch: head.epoch, reason: "no-cursor" };
            if (cursor.epoch !== head.epoch)
              return { _tag: "snapshot-required", epoch: head.epoch, reason: "epoch-changed" };
            if (cursor.revision < head.logFloor)
              return { _tag: "snapshot-required", epoch: head.epoch, reason: "below-log-floor" };
            const witness =
              cursor.revision === 0
                ? null
                : (yield* db
                    .select({ changeId: Tables.relayScChanges.changeId })
                    .from(Tables.relayScChanges)
                    .where(
                      and(
                        eq(Tables.relayScChanges.accountId, env.accountId),
                        eq(Tables.relayScChanges.revision, cursor.revision),
                      ),
                    )
                    .limit(1)
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new SharedContextLedgerPersistenceError({
                            operation: "pull-witness",
                            cause,
                          }),
                      ),
                    ))[0]?.changeId;
            if (cursor.revision > head.revision || witness !== cursor.changeId)
              return yield* new SharedContextRecoveryHold({
                accountId: env.accountId,
                reason: "restore-epoch-unverified",
              });
            yield* storeSyncCursor(env, bindingId, cursor);
            const limit = Math.min(request.limit, 500);
            const later = yield* db
              .select()
              .from(Tables.relayScChanges)
              .where(
                and(
                  eq(Tables.relayScChanges.accountId, env.accountId),
                  gt(Tables.relayScChanges.revision, cursor.revision),
                  lte(Tables.relayScChanges.revision, head.revision),
                ),
              )
              .orderBy(Tables.relayScChanges.revision, Tables.relayScChanges.seq)
              .limit(limit + 1)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "pull-changes", cause }),
                ),
              );
            const selected: typeof later = [];
            for (const revision of new Set(later.map((row) => row.revision))) {
              const group = later.filter((row) => row.revision === revision);
              if (selected.length + group.length > limit) break;
              selected.push(...group);
            }
            if (selected.length === 0 && later.length > 0)
              return { _tag: "snapshot-required", epoch: head.epoch, reason: "revision-too-large" };
            const last = selected.at(-1);
            const entries = yield* decodeScChangeEntryArray(selected).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "parse-change-entries",
                    cause,
                  }),
              ),
            );
            const through = yield* decodeScAccountRevision(last?.revision ?? cursor.revision).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "parse-through", cause }),
              ),
            );
            const throughChangeId =
              last === undefined
                ? cursor.changeId
                : yield* decodeScChangeId(last.changeId).pipe(
                    Effect.mapError(
                      (cause) =>
                        new SharedContextLedgerPersistenceError({
                          operation: "parse-through-identity",
                          cause,
                        }),
                    ),
                  );
            return {
              _tag: "changes",
              epoch: head.epoch,
              entries,
              through,
              throughChangeId,
              head: head.revision,
              headChangeId: head.headChangeId,
            };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(
                new SharedContextLedgerPersistenceError({ operation: "pull-transaction", cause }),
              ),
          }),
        );
    }),
    snapshot: Effect.fn("relay.shared_context.snapshot")(function* (env, request) {
      return yield* transactions
        .withTransaction(
          Effect.gen(function* (): Effect.fn.Return<
            Sc.SnapshotPage,
            LedgerError | import("effect/sql/SqlError").SqlError
          > {
            yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
            const { head } = yield* liveEnvironment(env);
            const position = request.position;
            if (
              position !== undefined &&
              (position.epoch !== head.epoch ||
                position.revision !== head.revision ||
                position.changeId !== head.headChangeId)
            )
              return yield* new SharedContextSnapshotChanged({ accountId: env.accountId });
            const page = yield* selections.snapshotPage(env.accountId, {
              after: request.after,
              limit: Math.min(request.limit, 500),
            });
            return {
              epoch: head.epoch,
              revision: head.revision,
              changeId: head.headChangeId,
              refs: page.refs,
              nextAfter: page.nextAfter,
            };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(
                new SharedContextLedgerPersistenceError({
                  operation: "snapshot-transaction",
                  cause,
                }),
              ),
          }),
        );
    }),
    hydrate: Effect.fn("relay.shared_context.hydrate")(function* (env, request) {
      return yield* transactions
        .withTransaction(
          Effect.gen(function* () {
            yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "hydrate-isolation",
                    cause,
                  }),
              ),
            );
            const { head } = yield* liveEnvironment(env);
            const entities: Sc.HydrateResult["entities"][number][] = [];
            let remainingBytes =
              request.sourceBodies === "bounded" ? Capture.SOURCE_CHUNK_BYTES : -1;
            const refs = [
              ...new Map(request.refs.map((ref) => [stableStringify(ref), ref])).values(),
            ];
            const authorizedBodyProjects =
              remainingBytes >= 0 && refs.some((ref) => ref._tag === "source")
                ? new Set(
                    (yield* projectLinks(env.accountId))
                      .filter(
                        (link) =>
                          link.environmentId === env.environmentId && link.state === "active",
                      )
                      .map((link) => link.sharedProjectId),
                  )
                : undefined;
            for (const ref of refs) {
              const entity = yield* hydrateOne(
                env.accountId,
                env.environmentId,
                ref,
                remainingBytes,
                head.revision,
                authorizedBodyProjects,
              );
              if (entity._tag === "source" && entity.maskedText !== null)
                remainingBytes -= entity.manifest.byteLength;
              entities.push(yield* stampEntity(env.accountId, entity));
            }
            return {
              revision: head.revision,
              epoch: head.epoch,
              changeId: head.headChangeId,
              entities,
            };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(
                new SharedContextLedgerPersistenceError({
                  operation: "hydrate-transaction",
                  cause,
                }),
              ),
          }),
        );
    }),
    claim: Effect.fn("relay.shared_context.claim")(function* (env, request) {
      if (request.claimGate === undefined) {
        yield* Effect.logInfo("relay shared context claim without claim gate");
        const relayNow = DateTime.makeUnsafe(yield* readClock("read-ungated-claim-clock"));
        return {
          _tag: "nothing-due",
          nextDueAt: DateTime.formatIso(DateTime.add(relayNow, { days: 1 })),
        } satisfies Sc.ClaimResult;
      }
      const pace = yield* passes.pace(env.accountId);
      if (pace.kind === "wait")
        return {
          _tag: "nothing-due",
          nextDueAt: DateTime.formatIso(DateTime.makeUnsafe(pace.untilEpochMs)),
        } satisfies Sc.ClaimResult;
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, (write) =>
        Effect.gen(function* (): Effect.fn.Return<Sc.ClaimResult, LedgerError> {
          const live = yield* liveEnvironment(env);
          if (!live.controls.routine.enabled) {
            write.skipCommit();
            return { _tag: "ineligible", reason: "routine-disabled" };
          }
          const links = (yield* projectLinks(env.accountId)).filter(
            (link) => link.state === "active",
          );
          const projects = new Set(
            links
              .filter((link) => link.environmentId === env.environmentId)
              .map((link) => link.sharedProjectId),
          );
          if (projects.size === 0) {
            write.skipCommit();
            return { _tag: "ineligible", reason: "no-active-link" };
          }
          const claim = yield* passes.claim(write, {
            environmentId: env.environmentId,
            credentialId: env.credentialId,
            projects,
            linkedProjects: new Set(links.map((link) => link.sharedProjectId)),
            schedule: live.controls.routine.schedule,
          });
          if (claim._tag !== "claimed") return claim;
          const { row, ...claimed } = claim;
          const storedRun = yield* parseStoredRun(row);
          const view = yield* runView(env.accountId, storedRun);
          return {
            ...claimed,
            relayNow: write.relayNowIso,
            run: { ...view, state: DayDreamPasses.authoritativeRunState(storedRun) },
          };
        }),
      );
    }),
    renewClaim: Effect.fn("relay.shared_context.renew_claim")(function* (env, request) {
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, (write) =>
        Effect.gen(function* (): Effect.fn.Return<Sc.RenewClaimResult, LedgerError> {
          const live = yield* liveEnvironment(env);
          const row = yield* runById(env.accountId, request.runId);
          if (row === null || row.claimCredentialId !== env.credentialId) {
            write.skipCommit();
            return { _tag: "fenced", reason: "reassigned" };
          }
          const fence = Routine.fencePublication(
            {
              state: DayDreamPasses.authoritativeRunState(row),
              routineEnabled: live.controls.routine.enabled,
            },
            { environmentId: env.environmentId, claimEpoch: request.claimEpoch },
            Date.parse(write.relayNowIso),
          );
          if (fence.kind === "fenced") {
            write.skipCommit();
            return {
              _tag: "fenced",
              reason:
                fence.reason === "not-claimed" || fence.reason === "invalid-clock"
                  ? "reassigned"
                  : fence.reason,
            };
          }
          const leaseExpiresAt = DateTime.formatIso(
            DateTime.makeUnsafe(Date.parse(write.relayNowIso) + Routine.DAY_DREAM_BOUNDS.timeoutMs),
          );
          if (quietClaimRenewals) {
            yield* db
              .update(Tables.relayScRuns)
              .set({ leaseExpiresAt })
              .where(
                and(
                  eq(Tables.relayScRuns.accountId, env.accountId),
                  eq(Tables.relayScRuns.runId, row.runId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "renew-claim", cause }),
                ),
              );
            write.skipCommit();
            return { _tag: "renewed", leaseExpiresAt, relayNow: write.relayNowIso };
          }
          const nextState: Sc.RunState =
            row.state._tag === "claimed"
              ? {
                  ...row.state,
                  leaseExpiresAt: leaseExpiresAt as typeof row.state.leaseExpiresAt,
                }
              : row.state;
          yield* db
            .update(Tables.relayScRuns)
            .set({ state: nextState, leaseExpiresAt, changedAt: write.revision })
            .where(
              and(
                eq(Tables.relayScRuns.accountId, env.accountId),
                eq(Tables.relayScRuns.runId, row.runId),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "renew-claim", cause }),
              ),
            );
          yield* write.changed({ _tag: "run", runId: row.runId });
          return { _tag: "renewed", leaseExpiresAt, relayNow: write.relayNowIso };
        }),
      );
    }),
    revokeEnvironment: Effect.fn("relay.shared_context.revoke_environment")(function* (input) {
      yield* withAccountWrite({ accountId: input.accountId, idempotency: null }, (write) =>
        Effect.gen(function* () {
          if ((yield* currentControls(input.accountId)) === null) {
            write.skipCommit();
            return;
          }
          const links = yield* selections.projectLinksByEnvironment(
            input.accountId,
            input.environmentId,
          );
          for (const link of links) {
            yield* db
              .update(Tables.relayScProjectLinks)
              .set({
                state: "unlinked",
                captureEnabled: false,
                lastCaptureDisabledAt: write.revision,
                changedAt: write.revision,
              })
              .where(
                and(
                  eq(Tables.relayScProjectLinks.accountId, input.accountId),
                  eq(Tables.relayScProjectLinks.environmentId, input.environmentId),
                  eq(Tables.relayScProjectLinks.localProjectId, link.localProjectId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "revoke-shared-link",
                      cause,
                    }),
                ),
              );
            yield* write.changed({
              _tag: "link",
              environmentId: input.environmentId,
              localProjectId: link.localProjectId,
            });
          }
          const grants = yield* db
            .select()
            .from(Tables.relayScImportGrants)
            .where(
              and(
                eq(Tables.relayScImportGrants.accountId, input.accountId),
                eq(Tables.relayScImportGrants.environmentId, input.environmentId),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "read-revoked-imports",
                    cause,
                  }),
              ),
            );
          for (const grant of grants) {
            yield* db
              .update(Tables.relayScImportGrants)
              .set({ state: "revoked", changedAt: write.revision })
              .where(
                and(
                  eq(Tables.relayScImportGrants.accountId, input.accountId),
                  eq(Tables.relayScImportGrants.importGrantId, grant.importGrantId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "revoke-shared-import",
                      cause,
                    }),
                ),
              );
            yield* write.changed({
              _tag: "import-grant",
              importGrantId: yield* decodeScImportGrantId(grant.importGrantId).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "parse-revoked-import",
                      cause,
                    }),
                ),
              ),
            });
          }
          const sources = yield* selections.stagingSourcesByEnvironment(
            input.accountId,
            input.environmentId,
          );
          let removedBytes = 0;
          for (const source of sources) {
            const chunks = yield* chunksFor(input.accountId, source.manifest.sourceUnitId);
            removedBytes += chunks.reduce((sum, chunk) => sum + chunk.body.byteLength, 0);
            yield* db
              .delete(Tables.relayScStagedChunks)
              .where(
                and(
                  eq(Tables.relayScStagedChunks.accountId, input.accountId),
                  eq(Tables.relayScStagedChunks.sourceUnitId, source.manifest.sourceUnitId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "purge-revoked-upload",
                      cause,
                    }),
                ),
              );
            yield* db
              .update(Tables.relayScSources)
              .set({ state: "deleted", deletedAt: write.revision })
              .where(
                and(
                  eq(Tables.relayScSources.accountId, input.accountId),
                  eq(Tables.relayScSources.sourceUnitId, source.manifest.sourceUnitId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "revoke-upload-header",
                      cause,
                    }),
                ),
              );
            yield* write.changed({ _tag: "source", sourceUnitId: source.manifest.sourceUnitId });
          }
          if (removedBytes > 0) {
            const usage = yield* usageFor(input.accountId);
            yield* db
              .update(Tables.relayScUsage)
              .set({ stagedBytes: usage.stagedBytes - removedBytes })
              .where(eq(Tables.relayScUsage.accountId, input.accountId))
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "release-revoked-capacity",
                      cause,
                    }),
                ),
              );
          }
          const runs = yield* db
            .select()
            .from(Tables.relayScRuns)
            .where(
              and(
                eq(Tables.relayScRuns.accountId, input.accountId),
                eq(Tables.relayScRuns.claimEnvironmentId, input.environmentId),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "read-revoked-claims",
                    cause,
                  }),
              ),
            );
          const parsedRuns = yield* Effect.forEach(runs, parseStoredRun);
          for (const run of parsedRuns.filter((run) => run.state._tag === "claimed")) {
            const pending = yield* db
              .select()
              .from(Tables.relayScRunInputs)
              .where(
                and(
                  eq(Tables.relayScRunInputs.accountId, input.accountId),
                  eq(Tables.relayScRunInputs.runId, run.runId),
                  isNull(Tables.relayScRunInputs.outcome),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "read-revoked-inputs",
                      cause,
                    }),
                ),
              );
            yield* db
              .update(Tables.relayScRunInputs)
              .set({ outcome: "cancelled", outcomeReason: "link-revoked" })
              .where(
                and(
                  eq(Tables.relayScRunInputs.accountId, input.accountId),
                  eq(Tables.relayScRunInputs.runId, run.runId),
                  isNull(Tables.relayScRunInputs.outcome),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "cancel-revoked-inputs",
                      cause,
                    }),
                ),
              );
            yield* db
              .update(Tables.relayScRuns)
              .set({
                state: { _tag: "cancelled", remainingInputs: pending.length },
                claimEnvironmentId: null,
                claimCredentialId: null,
                leaseExpiresAt: null,
                claimEpoch: run.claimEpoch + 1,
                changedAt: write.revision,
              })
              .where(
                and(
                  eq(Tables.relayScRuns.accountId, input.accountId),
                  eq(Tables.relayScRuns.runId, run.runId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "fence-revoked-claim",
                      cause,
                    }),
                ),
              );
            yield* write.changed({
              _tag: "run",
              runId: yield* decodeScDayDreamRunId(run.runId).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "parse-revoked-run",
                      cause,
                    }),
                ),
              ),
            });
          }
        }),
      );
    }),
  });
});

export const layerWith = (options: SharedContextLedgerOptions) =>
  Layer.effect(SharedContextLedger, make(options));

export const layer = Layer.effect(SharedContextLedger, make());
