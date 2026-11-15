import * as NodeBuffer from "node:buffer";

import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "@cocode/contracts";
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
  type SyncCursor,
  type SyncEpoch,
} from "@cocode/contracts/sharedContext";
import type { SharedContextEnvironmentPrincipal } from "@cocode/contracts/sharedContextRelay";
import * as Sc from "@cocode/contracts/sharedContext";
import { stableStringify } from "@cocode/shared/relaySigning";
import {
  and,
  count,
  desc,
  eq,
  getColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import * as Legacy from "../persistence/schema.ts";
import * as Capture from "@cocode/shared/sharedContext/capture";
import * as Imports from "@cocode/shared/sharedContext/importArtifacts";
import * as Authority from "@cocode/shared/sharedContext/authority";
import * as Routine from "@cocode/shared/sharedContext/routine";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Hex from "effect/encoding/Hex";
import * as RelayDb from "../db.ts";
import * as Tables from "./schema.ts";

const decodeAuthorityEvidenceFact = Schema.decodeEffect(Authority.EvidenceFact);
const decodeScAccountControlState = Schema.decodeEffect(Sc.AccountControlState);
const decodeScWorkScopeSelection = Schema.decodeEffect(Sc.WorkScopeSelection);
const decodeScAccountOverview = Schema.decodeEffect(Sc.AccountOverview);
const decodeScAccountRevision = Schema.decodeEffect(Sc.AccountRevision);
const decodeScBindingId = Schema.decodeEffect(Sc.BindingId);
const decodeScChangeEntryArray = Schema.decodeEffect(Schema.Array(Sc.ChangeEntry));
const decodeScChangeId = Schema.decodeEffect(Sc.ChangeId);
const decodeScClaimEpoch = Schema.decodeEffect(Sc.ClaimEpoch);
const decodeScContentDigest = Schema.decodeEffect(Sc.ContentDigest);
const decodeStoredReceipt = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("control"), receipt: Sc.ControlReceipt }),
    Schema.Struct({ kind: Schema.Literal("publication"), receipt: Sc.PublicationReceipt }),
  ]),
);
const decodeScControlRequest = Schema.decodeEffect(Sc.ControlRequest);
const decodeScControlRequestArray = Schema.decodeEffect(Schema.Array(Sc.ControlRequest));
const decodeScControlRequestId = Schema.decodeEffect(Sc.ControlRequestId);
const decodeScDayDreamRun = Schema.decodeEffect(Sc.DayDreamRun);
const decodeScDayDreamRunId = Schema.decodeEffect(Sc.DayDreamRunId);
const decodeScDeletion = Schema.decodeEffect(Sc.Deletion);
const decodeScDeletionArray = Schema.decodeEffect(Schema.Array(Sc.Deletion));
const decodeScDeletionId = Schema.decodeEffect(Sc.DeletionId);
const decodeScEvidenceRefArray = Schema.decodeEffect(Schema.Array(Sc.EvidenceRef));
const decodeScImportGeneration = Schema.decodeEffect(Sc.ImportGeneration);
const decodeScImportGrant = Schema.decodeEffect(Sc.ImportGrant);
const decodeScImportGrantArray = Schema.decodeEffect(Schema.Array(Sc.ImportGrant));
const decodeScImportGrantId = Schema.decodeEffect(Sc.ImportGrantId);
const decodeScProjectLinkArray = Schema.decodeEffect(Schema.Array(Sc.ProjectLink));
const decodeScProviderRootId = Schema.decodeEffect(Sc.ProviderRootId);
const decodeScRecordId = Schema.decodeEffect(Sc.RecordId);
const decodeScRecordRevision = Schema.decodeEffect(Sc.RecordRevision);
const decodeScSharedProject = Schema.decodeEffect(Sc.SharedProject);
const decodeScSharedProjectArray = Schema.decodeEffect(Schema.Array(Sc.SharedProject));
const decodeScSharedProjectId = Schema.decodeEffect(Sc.SharedProjectId);
const decodeScSourceUnitId = Schema.decodeEffect(Sc.SourceUnitId);
const decodeScSourceUnitIdArray = Schema.decodeEffect(Schema.Array(Sc.SourceUnitId));
const decodeScSourceUnitManifest = Schema.decodeEffect(Sc.SourceUnitManifest);
const decodeScSuppression = Schema.decodeEffect(Sc.Suppression);
const decodeScSuppressionId = Schema.decodeEffect(Sc.SuppressionId);
const decodeUnknownScEntityRefArray = Schema.decodeUnknownEffect(Schema.Array(Sc.EntityRef));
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
const decodeUnknownScEnvironmentBindingViewArray = Schema.decodeUnknownEffect(
  Schema.Array(Sc.EnvironmentBindingView),
);
const encodeScAccountControlState = Schema.encodeEffect(Sc.AccountControlState);
const encodeScAgentProposer = Schema.encodeEffect(Sc.AgentProposer);
const encodeScControlEnvelope = Schema.encodeEffect(Sc.ControlEnvelope);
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
      envelope: ControlEnvelope,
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

const OVERVIEW_RUN_LIMIT = 20;
const OVERVIEW_DELETION_LIMIT = 50;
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

const STATEMENT_BATCH_SIZE = 1000;
const statementBatches = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(items.length / STATEMENT_BATCH_SIZE) }, (_, index) =>
    items.slice(index * STATEMENT_BATCH_SIZE, (index + 1) * STATEMENT_BATCH_SIZE),
  );
const fragmentGroupKey = (manifest: Sc.SourceUnitManifest) =>
  stableStringify([manifest.sharedProjectId, manifest.streamKey, manifest.fragment?.group ?? null]);

const withCurrentPendingReason = (
  run: Sc.DayDreamRun,
  controls: Sc.AccountControlState | null,
): Sc.DayDreamRun =>
  run.state._tag === "pending"
    ? {
        ...run,
        state: {
          _tag: "pending",
          reason:
            controls?.routine.enabled === true ? "no-eligible-environment" : "routine-disabled",
        },
      }
    : run;

const sourceCopyClosure = (
  manifests: ReadonlyArray<Sc.SourceUnitManifest>,
  seeds: ReadonlySet<Sc.SourceUnitId>,
  records: ReadonlySet<Sc.RecordId>,
) => {
  const units = new Set(seeds);
  let previous = -1;
  while (previous !== units.size) {
    previous = units.size;
    for (const manifest of manifests) {
      if (
        manifest.copiedSources?.some((ref) => units.has(ref.sourceUnitId)) ||
        manifest.copiedFrom?.some((ref) => records.has(ref.recordId))
      )
        units.add(manifest.sourceUnitId);
    }
  }
  return units;
};

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const transactions = yield* RelayDb.RelayTransactions;
  const digests = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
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
  const allSources = Effect.fn("relay.shared_context.sources")(function* (accountId: AccountId) {
    const rows = yield* db
      .select()
      .from(Tables.relayScSources)
      .where(eq(Tables.relayScSources.accountId, accountId))
      .orderBy(Tables.relayScSources.sourceUnitId)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-sources", cause }),
        ),
      );
    return yield* Effect.forEach(rows, (row) =>
      decodeScSourceUnitManifest(row.manifest).pipe(
        Effect.map((manifest) => ({ ...row, manifest })),
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-source", cause }),
        ),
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
    const deletions = yield* db
      .select()
      .from(Tables.relayScDeletions)
      .where(eq(Tables.relayScDeletions.accountId, env.accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-upload-deletions", cause }),
        ),
      );
    for (const row of deletions) {
      const deletion = yield* decodeScDeletion(row).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-upload-deletion", cause }),
        ),
      );
      const scope = deletion.scope;
      if (scope._tag === "source-units" && scope.sourceUnitIds.includes(manifest.sourceUnitId))
        return "deleted-source";
      if (
        scope._tag === "source-units" &&
        manifest.copiedSources?.some((copy) => scope.sourceUnitIds.includes(copy.sourceUnitId))
      )
        return "deleted-source";
      if (
        scope._tag === "record" &&
        manifest.copiedFrom?.some((copy) => copy.recordId === scope.recordId)
      )
        return "deleted-source";
      if (
        manifest.origin._tag !== "capture" ||
        manifest.origin.policyRevision >= deletion.changedAt
      )
        continue;
      if (
        scope._tag === "account-archive" ||
        (scope._tag === "thread-history" &&
          scope.environmentId === manifest.origin.environmentId &&
          scope.threadId === manifest.origin.threadId &&
          (scope.throughUnit === null || manifest.range.first <= scope.throughUnit))
      )
        return "deleted-source";
    }
    const tombstones = yield* db
      .select()
      .from(Tables.relayScUnitTombstones)
      .where(eq(Tables.relayScUnitTombstones.accountId, env.accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-source-tombstones", cause }),
        ),
      );
    const generation = manifest.origin._tag === "import" ? manifest.origin.importGeneration : 0;
    if (
      tombstones.some(
        (row) =>
          row.streamKey === manifest.streamKey &&
          row.rangeFirst <= manifest.range.last &&
          row.rangeLast >= manifest.range.first &&
          generation <= row.importGenerationFloor,
      )
    )
      return "deleted-source";
    const links = yield* projectLinks(env.accountId);
    if (manifest.origin._tag === "capture") {
      const origin = manifest.origin;
      if (origin.environmentId !== env.environmentId || origin.bindingId !== live.bindingId)
        return "grant-mismatch";
      const link = links.find(
        (item) =>
          item.environmentId === env.environmentId && item.localProjectId === origin.localProjectId,
      );
      if (
        link === undefined ||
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
        })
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
        !links.some(
          (link) =>
            link.environmentId === env.environmentId &&
            link.sharedProjectId === manifest.sharedProjectId &&
            link.state === "active",
        )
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
  const checkedSourceText = Effect.fn("relay.shared_context.checked_source_text")(function* (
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
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      catch: (cause) => new SharedContextUploadRejected({ accountId, reason: "integrity", cause }),
    });
    if (masked(text) !== text)
      return yield* new SharedContextUploadRejected({ accountId, reason: "integrity" });
    return text;
  });
  const bodyFor = Effect.fn("relay.shared_context.body")(function* (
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
    if (offset !== manifest.byteLength) return null;
    return yield* checkedSourceText(accountId, manifest, bytes);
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
    const body = yield* bodyFor(env.accountId, manifest);
    if (body === null) return { _tag: "held", reason: "incomplete-upload" };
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

  const allRecords = Effect.fn("relay.shared_context.records")(function* (accountId: AccountId) {
    const rows = yield* db
      .select()
      .from(Tables.relayScRecords)
      .where(eq(Tables.relayScRecords.accountId, accountId))
      .orderBy(Tables.relayScRecords.recordId)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-records", cause }),
        ),
      );
    return yield* Effect.forEach(
      rows.filter((row) => row.body !== null),
      (row) =>
        decodeUnknownScSharedRecord(row).pipe(
          Effect.map((record) => ({ record, state: row.state, fingerprint: row.claimFingerprint })),
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-record", cause }),
          ),
        ),
    );
  });
  const recordProject = (body: Sc.SharedRecordBody): Sc.SharedProjectId | null => {
    switch (body._tag) {
      case "memory":
      case "correction":
      case "review-item":
        return body.scope._tag === "personal" ? null : body.scope.sharedProjectId;
      case "working-snapshot":
        return body.workScope.sharedProjectId;
      case "accepted-plan":
      case "plan-proposal":
      case "progress":
        return body.sharedProjectId;
      default: {
        const unhandled: never = body;
        return unhandled;
      }
    }
  };
  const evidenceOf = (body: Sc.SharedRecordBody): ReadonlyArray<Sc.EvidenceRef> => {
    switch (body._tag) {
      case "memory":
      case "progress":
      case "plan-proposal":
        return body.evidence;
      case "review-item":
        return body.sources;
      case "correction":
      case "accepted-plan":
      case "working-snapshot":
        return [];
      default: {
        const unhandled: never = body;
        return unhandled;
      }
    }
  };
  const digestValue = Effect.fn("relay.shared_context.digest")(function* (value: unknown) {
    return yield* digests
      .digest(Digest.sha256, new TextEncoder().encode(stableStringify(value)))
      .pipe(
        Effect.map(Hex.encode),
        Effect.flatMap(decodeScContentDigest),
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "digest-value", cause }),
        ),
      );
  });
  const deletionSelection = Effect.fn("relay.shared_context.deletion_selection")(function* (
    accountId: AccountId,
    scope: Sc.DeletionScope,
  ) {
    const sources = yield* allSources(accountId);
    const records = yield* allRecords(accountId);
    const units = new Set<Sc.SourceUnitId>();
    const recordIds = new Set<Sc.RecordId>();
    for (const source of sources) {
      if (source.state === "deleted") continue;
      const manifest = source.manifest;
      switch (scope._tag) {
        case "account-archive":
          units.add(manifest.sourceUnitId);
          break;
        case "shared-project":
          if (manifest.sharedProjectId === scope.sharedProjectId) units.add(manifest.sourceUnitId);
          break;
        case "source-units":
          if (scope.sourceUnitIds.includes(manifest.sourceUnitId)) units.add(manifest.sourceUnitId);
          break;
        case "thread-history": {
          const origin = manifest.origin;
          if (
            origin._tag === "capture" &&
            origin.environmentId === scope.environmentId &&
            origin.threadId === scope.threadId &&
            (scope.throughUnit === null || manifest.range.first <= scope.throughUnit)
          )
            units.add(manifest.sourceUnitId);
          break;
        }
        case "record":
          break;
        default: {
          const unhandled: never = scope;
          return unhandled;
        }
      }
    }
    for (const { record } of records) {
      if (
        scope._tag === "account-archive" ||
        (scope._tag === "record" && scope.recordId === record.recordId) ||
        (scope._tag === "shared-project" && recordProject(record.body) === scope.sharedProjectId)
      )
        recordIds.add(record.recordId);
    }
    let previousSize = -1;
    while (previousSize !== units.size + recordIds.size) {
      previousSize = units.size + recordIds.size;
      for (const id of sourceCopyClosure(
        sources.map((source) => source.manifest),
        units,
        recordIds,
      ))
        units.add(id);
      for (const { record } of records) {
        const body = record.body;
        const evidence = evidenceOf(body);
        if (
          evidence.length > 0 &&
          evidence.every(
            (ref) =>
              units.has(ref.sourceUnitId) ||
              sources.some(
                (source) =>
                  source.manifest.sourceUnitId === ref.sourceUnitId && source.state === "deleted",
              ),
          )
        )
          recordIds.add(record.recordId);
        if (
          body._tag === "working-snapshot" &&
          (body.covers.some((cover) =>
            sources.some(
              (source) =>
                units.has(source.manifest.sourceUnitId) &&
                source.manifest.streamKey === cover.streamKey &&
                source.manifest.range.first <= cover.throughUnit,
            ),
          ) ||
            (body.acceptedPlan !== null && recordIds.has(body.acceptedPlan.recordId)))
        )
          recordIds.add(record.recordId);
      }
    }
    const derived = records
      .filter(
        ({ record }) =>
          recordIds.has(record.recordId) ||
          evidenceOf(record.body).some((ref) => units.has(ref.sourceUnitId)),
      )
      .map(({ record }) => ({
        record: { recordId: record.recordId, revision: record.revision },
        outcome: recordIds.has(record.recordId)
          ? ("invalidated" as const)
          : ("keeps-other-support" as const),
      }));
    return { sources, records, units, recordIds, derived };
  });
  const deletionPreview = Effect.fn("relay.shared_context.deletion_preview")(function* (
    accountId: AccountId,
    scope: Sc.DeletionScope,
  ) {
    const selection = yield* deletionSelection(accountId, scope);
    const head = yield* readHead(accountId);
    const view = { scope, unitCount: selection.units.size, derived: selection.derived };
    const digest = yield* digestValue({ accountId, revision: head?.revision, ...view });
    return { ...view, digest };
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
    const preview = yield* deletionPreview(write.accountId, scope);
    if (preview.digest !== previewDigest) return { _tag: "rejected", reason: "stale-preview" };
    const selection = yield* deletionSelection(write.accountId, scope);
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
        const runRow = (yield* runsFor(write.accountId)).find((run) => run.runId === runId);
        if (runRow === undefined)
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
      const links = yield* projectLinks(write.accountId);
      for (const link of links.filter((link) => link.sharedProjectId === scope.sharedProjectId)) {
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
      inputOutcomes: inputs.flatMap((input) =>
        input.outcome === null
          ? []
          : [
              {
                input: { sourceUnitId: input.sourceUnitId },
                outcome: input.outcome,
                ...(input.outcomeReason === null ? {} : { reason: input.outcomeReason }),
              },
            ],
      ),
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
  const suppressionsFor = Effect.fn("relay.shared_context.suppressions")(function* (
    accountId: AccountId,
  ) {
    const rows = yield* db
      .select()
      .from(Tables.relayScSuppressions)
      .where(eq(Tables.relayScSuppressions.accountId, accountId))
      .orderBy(Tables.relayScSuppressions.suppressionId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-suppressions", cause }),
        ),
      );
    return yield* Effect.forEach(rows, parseStoredSuppression);
  });
  const runsFor = Effect.fn("relay.shared_context.runs")(function* (accountId: AccountId) {
    const rows = yield* db
      .select()
      .from(Tables.relayScRuns)
      .where(eq(Tables.relayScRuns.accountId, accountId))
      .orderBy(Tables.relayScRuns.runId)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-runs", cause }),
        ),
      );
    return yield* Effect.forEach(rows, parseStoredRun);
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
  const sourceFacts = Effect.fn("relay.shared_context.source_facts")(function* (
    accountId: AccountId,
  ) {
    const sources = yield* allSources(accountId);
    const suppressions = (yield* suppressionsFor(accountId)).filter(
      (item) => item.state === "active",
    );
    const suppressedRecords = new Set(suppressions.map((item) => item.record.recordId));
    const suppressedUnits = sourceCopyClosure(
      sources.map((source) => source.manifest),
      new Set(suppressions.flatMap((item) => item.units.map((ref) => ref.sourceUnitId))),
      suppressedRecords,
    );
    const writableProjects = new Set(
      (yield* projectLinks(accountId))
        .filter((link) => link.state === "active")
        .map((link) => link.sharedProjectId),
    );
    const facts = new Map<Sc.SourceUnitId, Authority.EvidenceFact>();
    for (const source of sources) {
      const manifest = source.manifest;
      const eligibility: Authority.EvidenceEligibility =
        source.state === "deleted"
          ? "deleted"
          : source.state !== "published" || source.publishedAt === null
            ? "unpublished"
            : suppressedUnits.has(manifest.sourceUnitId) ||
                manifest.copiedFrom?.some((ref) => suppressedRecords.has(ref.recordId))
              ? "suppressed"
              : !writableProjects.has(manifest.sharedProjectId)
                ? "unselected-history"
                : "eligible";
      const fact = yield* decodeAuthorityEvidenceFact({
        ...manifest,
        sourceClass: (manifest.copiedSources?.length ?? 0) > 0 ? "echo" : manifest.sourceClass,
        publishedAt: source.publishedAt ?? 0,
        eligibility,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-source-fact", cause }),
        ),
      );
      facts.set(fact.sourceUnitId, fact);
    }
    return { sources, facts, writableProjects, suppressions };
  });
  const pendingInputs = Effect.fn("relay.shared_context.pending_inputs")(function* (
    accountId: AccountId,
  ) {
    const published = yield* db
      .select({ sourceUnitId: Tables.relayScSources.sourceUnitId })
      .from(Tables.relayScSources)
      .where(
        and(
          eq(Tables.relayScSources.accountId, accountId),
          eq(Tables.relayScSources.state, "published"),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "read-sources", cause }),
        ),
      );
    const completed = yield* db
      .select({
        sourceUnitId: Tables.relayScRunInputs.sourceUnitId,
        outcome: Tables.relayScRunInputs.outcome,
        outcomeReason: Tables.relayScRunInputs.outcomeReason,
      })
      .from(Tables.relayScRunInputs)
      .where(eq(Tables.relayScRunInputs.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "read-completed-inputs", cause }),
        ),
      );
    const done = new Set(
      completed
        .filter(
          (input) =>
            input.outcome === "processed" ||
            (input.outcome === "ineligible" &&
              (input.outcomeReason === "runtime-origin" || input.outcomeReason === "echo-origin")),
        )
        .map((input) => input.sourceUnitId),
    );
    return yield* decodeScSourceUnitIdArray(
      published
        .map((source) => source.sourceUnitId)
        .filter((id) => !done.has(id))
        .sort(),
    ).pipe(
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-source", cause }),
      ),
    );
  });
  const createPendingRun = Effect.fn("relay.shared_context.create_pending_run")(function* (
    write: AccountWrite,
    purpose: Sc.RunPurpose,
    dueKey: string,
    inputs: ReadonlyArray<Sc.SourceUnitId>,
  ) {
    const controls = yield* currentControls(write.accountId);
    const reason: Sc.RunPendingReason =
      controls?.routine.enabled === true ? "no-eligible-environment" : "routine-disabled";
    const runId = yield* random.uuidV4().pipe(
      Effect.flatMap(decodeScDayDreamRunId),
      Effect.mapError(
        (cause) => new SharedContextLedgerPersistenceError({ operation: "run-identity", cause }),
      ),
    );
    const rows = yield* db
      .insert(Tables.relayScRuns)
      .values({
        accountId: write.accountId,
        runId,
        purpose,
        dueKey,
        state: { _tag: "pending", reason },
        changedAt: write.revision,
        requestedAt: write.relayNowIso,
      })
      .returning()
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "create-run", cause }),
        ),
        Effect.flatMap((rows) => Effect.forEach(rows, parseStoredRun)),
      );
    const row = rows[0];
    if (row === undefined)
      return yield* new SharedContextLedgerPersistenceError({
        operation: "create-run",
        cause: "run missing",
      });
    if (inputs.length > 0)
      yield* db
        .insert(Tables.relayScRunInputs)
        .values(inputs.map((sourceUnitId) => ({ accountId: write.accountId, runId, sourceUnitId })))
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "select-run-inputs", cause }),
          ),
        );
    yield* write.changed({ _tag: "run", runId });
    return yield* runView(write.accountId, row);
  });
  const requestRun = Effect.fn("relay.shared_context.request_run")(function* (
    write: AccountWrite,
    purpose: Sc.RunPurpose,
    dueKey: string,
    requester: "run-now" | "schedule",
  ) {
    const joined = requester === "run-now" ? 1 : 0;
    const inputs = yield* pendingInputs(write.accountId);
    const active: Routine.ActiveRunView[] = [];
    for (const row of yield* runsFor(write.accountId)) {
      if (row.state._tag === "claimed" || row.state._tag === "pending") {
        const run = yield* runView(write.accountId, row);
        const unitIds = yield* decodeScSourceUnitIdArray(
          (yield* runInputsFor(write.accountId, run.runId)).map((input) => input.sourceUnitId),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "parse-active-inputs", cause }),
          ),
        );
        active.push({ ...run, inputs: new Set(unitIds) });
      }
    }
    const plan = Routine.joinOrStart(active, { purpose, inputs: new Set(inputs) });
    if (plan.kind === "start") return yield* createPendingRun(write, purpose, dueKey, inputs);
    const row = (yield* runsFor(write.accountId)).find((item) => item.runId === plan.runId);
    if (row === undefined)
      return yield* new SharedContextLedgerPersistenceError({
        operation: "join-run",
        cause: "run missing",
      });
    yield* db
      .update(Tables.relayScRuns)
      .set({ joinedRequests: row.joinedRequests + joined, changedAt: write.revision })
      .where(
        and(
          eq(Tables.relayScRuns.accountId, write.accountId),
          eq(Tables.relayScRuns.runId, row.runId),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "join-run", cause }),
        ),
      );
    yield* write.changed({ _tag: "run", runId: plan.runId });
    const alreadyPending = new Set(active.flatMap((run) => [...run.inputs]));
    const followUp = (plan.followUpInputs ?? []).filter((id) => !alreadyPending.has(id));
    if (followUp.length > 0 && row.state._tag === "pending") {
      yield* db
        .insert(Tables.relayScRunInputs)
        .values(
          followUp.map((sourceUnitId) => ({
            accountId: write.accountId,
            runId: plan.runId,
            sourceUnitId,
          })),
        )
        .onConflictDoNothing()
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "extend-pending-run", cause }),
          ),
        );
    } else if (followUp.length > 0) yield* createPendingRun(write, purpose, dueKey, followUp);
    return yield* runView(write.accountId, { ...row, joinedRequests: row.joinedRequests + joined });
  });
  const hydrateOne = Effect.fn("relay.shared_context.hydrate_one")(function* (
    accountId: AccountId,
    ref: Sc.EntityRef,
    maxBodyBytes: number,
    revision: Sc.AccountRevision,
  ): Effect.fn.Return<Sc.HydratedEntity, AccountLedgerError> {
    const missing = (changedAt = revision): Sc.HydratedEntity => ({
      _tag: "tombstone",
      ref,
      changedAt,
    });
    switch (ref._tag) {
      case "controls": {
        const controls = yield* currentControls(accountId);
        return controls === null ? missing() : { _tag: "controls", controls };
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
          source.byteLength <= maxBodyBytes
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
        const link = (yield* projectLinks(accountId)).find(
          (item) =>
            item.environmentId === ref.environmentId && item.localProjectId === ref.localProjectId,
        );
        return link === undefined ? missing() : { _tag: "link", link };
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
        const rows = yield* db
          .select()
          .from(Tables.relayScRuns)
          .where(
            and(
              eq(Tables.relayScRuns.accountId, accountId),
              eq(Tables.relayScRuns.runId, ref.runId),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "hydrate-run", cause }),
            ),
            Effect.flatMap((rows) => Effect.forEach(rows, parseStoredRun)),
          );
        return rows[0] === undefined
          ? missing()
          : {
              _tag: "run",
              run: withCurrentPendingReason(
                yield* runView(accountId, rows[0]),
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

  const snapshotRefs = Effect.fn("relay.shared_context.snapshot_refs")(function* (
    accountId: AccountId,
  ) {
    const records = yield* db
      .select({ recordId: Tables.relayScRecords.recordId })
      .from(Tables.relayScRecords)
      .where(eq(Tables.relayScRecords.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "snapshot-records", cause }),
        ),
      );
    const sources = yield* allSources(accountId);
    const projects = yield* db
      .select()
      .from(Tables.relayScSharedProjects)
      .where(eq(Tables.relayScSharedProjects.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "snapshot-projects", cause }),
        ),
      );
    const links = yield* projectLinks(accountId);
    const suppressions = yield* db
      .select()
      .from(Tables.relayScSuppressions)
      .where(eq(Tables.relayScSuppressions.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "snapshot-suppressions", cause }),
        ),
      );
    const deletions = yield* db
      .select()
      .from(Tables.relayScDeletions)
      .where(eq(Tables.relayScDeletions.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "snapshot-deletions", cause }),
        ),
      );
    const grants = yield* db
      .select()
      .from(Tables.relayScImportGrants)
      .where(eq(Tables.relayScImportGrants.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "snapshot-grants", cause }),
        ),
      );
    const requests = yield* db
      .select()
      .from(Tables.relayScControlRequests)
      .where(eq(Tables.relayScControlRequests.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "snapshot-requests", cause }),
        ),
      );
    const runs = yield* db
      .select({ runId: Tables.relayScRuns.runId })
      .from(Tables.relayScRuns)
      .where(eq(Tables.relayScRuns.accountId, accountId))
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "snapshot-runs", cause }),
        ),
      );
    return yield* decodeUnknownScEntityRefArray([
      { _tag: "controls" },
      ...records.map((row) => ({ _tag: "record", recordId: row.recordId })),
      ...sources
        .filter((row) => row.state !== "staging")
        .map((row) => ({ _tag: "source", sourceUnitId: row.sourceUnitId })),
      ...projects.map((row) => ({ _tag: "shared-project", sharedProjectId: row.sharedProjectId })),
      ...links.map((row) => ({
        _tag: "link",
        environmentId: row.environmentId,
        localProjectId: row.localProjectId,
      })),
      ...suppressions.map((row) => ({ _tag: "suppression", suppressionId: row.suppressionId })),
      ...deletions.map((row) => ({ _tag: "deletion", deletionId: row.deletionId })),
      ...grants.map((row) => ({ _tag: "import-grant", importGrantId: row.importGrantId })),
      ...requests.map((row) => ({ _tag: "control-request", requestId: row.requestId })),
      ...runs.map((row) => ({ _tag: "run", runId: row.runId })),
    ]).pipe(
      Effect.map((refs) =>
        [...refs].sort((a, b) =>
          stableStringify(a) < stableStringify(b)
            ? -1
            : stableStringify(a) > stableStringify(b)
              ? 1
              : 0,
        ),
      ),
      Effect.mapError(
        (cause) =>
          new SharedContextLedgerPersistenceError({ operation: "parse-snapshot-refs", cause }),
      ),
    );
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
  const forgetPreview = Effect.fn("relay.shared_context.forget_preview")(function* (
    accountId: AccountId,
    ref: Sc.RecordRef,
  ) {
    const records = yield* allRecords(accountId);
    const target = records.find(
      (item) =>
        item.state === "active" &&
        item.record.recordId === ref.recordId &&
        item.record.revision === ref.revision,
    );
    if (target === undefined || target.record.body._tag !== "memory") return null;
    const units = sourceCopyClosure(
      (yield* allSources(accountId)).map((source) => source.manifest),
      new Set(target.record.body.evidence.map((evidence) => evidence.sourceUnitId)),
      new Set([ref.recordId]),
    );
    const plan = Authority.planForget(
      { ref, evidence: [...units].map((sourceUnitId) => ({ sourceUnitId })) },
      records
        .filter((item) => item.state === "active")
        .map(({ record }) => ({
          ref: { recordId: record.recordId, revision: record.revision },
          evidence: evidenceOf(record.body),
        })),
    );
    const head = yield* readHead(accountId);
    const digest = yield* digestValue({
      accountId,
      revision: head?.revision,
      record: ref,
      ...plan,
    });
    return { record: ref, ...plan, digest };
  });
  const claimFingerprint = (scope: Sc.RecordScope, claim: string) =>
    digestValue({ scope, claim: masked(claim).trim().replace(/\s+/g, " ") });
  const acceptedPlansFor = Effect.fn("relay.shared_context.accepted_plans")(function* (
    accountId: AccountId,
    projects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    const records = (yield* allRecords(accountId))
      .filter(
        (item) =>
          item.state === "active" &&
          item.record.body._tag === "accepted-plan" &&
          projects.has(item.record.body.sharedProjectId),
      )
      .map((item) => item.record);
    const refs = [...projects].sort().map((sharedProjectId) => {
      const record = records.find((record) => recordProject(record.body) === sharedProjectId);
      return {
        sharedProjectId,
        accepted:
          record === undefined ? null : { recordId: record.recordId, revision: record.revision },
      };
    });
    return { refs, records };
  });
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
  const completeFragments = (manifests: ReadonlyArray<Sc.SourceUnitManifest>) =>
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
    const row = (yield* runsFor(write.accountId)).find((item) => item.runId === batch.runId);
    if (row === undefined || row.claimCredentialId !== env.credentialId || controls === null)
      return rejected("stale-claim");
    const run = yield* runView(write.accountId, row);
    const fence = Routine.fencePublication(
      { state: run.state, routineEnabled: controls.routine.enabled },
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
    const facts = yield* sourceFacts(write.accountId);
    const writableProjects = new Set(
      (yield* projectLinks(write.accountId))
        .filter((link) => link.state === "active" && link.environmentId === env.environmentId)
        .map((link) => link.sharedProjectId),
    );
    const items: Sc.PublicationReceipt["items"][number][] = [];
    for (const [index, offered] of batch.candidates.entries()) {
      const old = previous?.items.find((item) => item.index === index);
      if (old !== undefined && old.result._tag !== "held") {
        items.push(old);
        continue;
      }
      const records = yield* allRecords(write.accountId);
      const current = records.filter((item) => item.state === "active");
      let candidate = offered;
      const scope = candidateScope(candidate);
      const project = scope._tag === "personal" ? null : scope.sharedProjectId;
      const fingerprint = yield* claimFingerprint(scope, candidateText(candidate));
      const correction =
        candidate._tag === "memory"
          ? current.find(({ record }) => {
              const body = record.body;
              return (
                body._tag === "correction" &&
                (body.scope._tag === "personal" ||
                  (scope._tag !== "personal" &&
                    body.scope.sharedProjectId === scope.sharedProjectId &&
                    (body.scope._tag !== "work" ||
                      (scope._tag === "work" && body.scope.workScopeId === scope.workScopeId))))
              );
            })
          : undefined;
      let contestedCorrection: Authority.CorrectionView | null = null;
      if (correction !== undefined && correction.record.body._tag === "correction") {
        const body = correction.record.body;
        const oldMemory = records.find(({ record }) => record.recordId === body.supersedes);
        const contradicts =
          candidate._tag === "memory" &&
          oldMemory?.record.body._tag === "memory" &&
          masked(oldMemory.record.body.claim) === masked(candidate.claim) &&
          masked(body.statement) !== masked(candidate.claim);
        contestedCorrection = {
          ref: { recordId: correction.record.recordId, revision: correction.record.revision },
          scope: body.scope,
          changedAt: correction.record.changedAt,
          relation: contradicts ? "contradicts" : "unknown",
        };
      }
      const accepted = current.find(
        ({ record }) =>
          record.body._tag === "accepted-plan" && record.body.sharedProjectId === project,
      );
      if (candidate._tag === "progress" || candidate._tag === "working-snapshot") {
        const baseline = planBaseline.find((entry) => entry.sharedProjectId === project);
        const acceptedRef =
          accepted === undefined
            ? null
            : { recordId: accepted.record.recordId, revision: accepted.record.revision };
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
          (accepted === undefined ||
            accepted.record.body._tag !== "accepted-plan" ||
            !accepted.record.body.items.some((item) => item.key === planItemKey))
        ) {
          items.push({ index, result: { _tag: "rejected", reason: "out-of-scope" } });
          continue;
        }
      }
      const supersedesRef = candidate._tag === "memory" ? candidate.supersedes : null;
      const previousMemory =
        supersedesRef === null
          ? undefined
          : current.find(
              ({ record }) =>
                record.recordId === supersedesRef.recordId &&
                record.body._tag === "memory" &&
                stableStringify(record.body.scope) === stableStringify(scope),
            );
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
        const canonical = support[0]?.manifest;
        const expected =
          canonical?.workScope ??
          (canonical === undefined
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
          expected.workScopeId !== workScope.workScopeId ||
          expected.sharedProjectId !== workScope.sharedProjectId ||
          expected.environmentId !== workScope.environmentId ||
          expected.threadId !== workScope.threadId ||
          expected.branch !== workScope.branch ||
          support.some(
            (source) =>
              source.manifest.workScope !== undefined &&
              stableStringify(source.manifest.workScope) !== stableStringify(expected),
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
        { facts: facts.facts, writableProjects },
        { candidate, claimFingerprint: fingerprint },
        {
          contestedCorrection,
          supersededCurrent:
            previousMemory === undefined
              ? null
              : {
                  ref: {
                    recordId: previousMemory.record.recordId,
                    revision: previousMemory.record.revision,
                  },
                  current: previousMemory.record.revision,
                },
          suppressedFingerprints: new Set(
            facts.suppressions
              .filter((item) => item.state === "active")
              .map((item) => item.claimFingerprint),
          ),
          acceptedPlan:
            accepted === undefined
              ? null
              : { recordId: accepted.record.recordId, revision: accepted.record.revision },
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
              const duplicate = current.find(
                (item) => item.record.body._tag === "memory" && item.fingerprint === fingerprint,
              );
              if (duplicate !== undefined) {
                items.push({
                  index,
                  result: {
                    _tag: "duplicate",
                    ref: { _tag: "record", recordId: duplicate.record.recordId },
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
            : fact?.eligibility !== "eligible"
              ? { ...offered, outcome: "failed", reason: "unavailable" }
              : !writableProjects.has(fact.sharedProjectId)
                ? { ...offered, outcome: "cancelled", reason: "link-revoked" }
                : invalidInputs.has(offered.input.sourceUnitId) && offered.outcome === "processed"
                  ? { ...offered, outcome: "failed", reason: "invalid-output" }
                  : offered;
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
    return items;
  });
  const selectWorkScopes = (
    accountId: AccountId,
    sharedProjectId: Sc.SharedProjectId,
    facts: Effect.Success<ReturnType<typeof sourceFacts>>,
    records: Effect.Success<ReturnType<typeof allRecords>>,
  ): ReadonlyArray<Sc.WorkScope> => {
    const available = facts.sources.filter((source) => {
      const fact = facts.facts.get(source.manifest.sourceUnitId);
      return (
        source.manifest.sharedProjectId === sharedProjectId &&
        fact?.eligibility === "eligible" &&
        fact.sourceClass !== "runtime-guidance" &&
        fact.sourceClass !== "echo" &&
        fact.sourceClass !== "unknown" &&
        (source.manifest.copiedFrom?.length ?? 0) === 0 &&
        (source.manifest.copiedSources?.length ?? 0) === 0
      );
    });
    const groups = new Map<Sc.ContentDigest, Sc.SourceUnitManifest[]>();
    for (const source of available) {
      const fragment = source.manifest.fragment;
      if (fragment === undefined) continue;
      const group = groups.get(fragment.group) ?? [];
      group.push(source.manifest);
      groups.set(fragment.group, group);
    }
    const complete = new Set(
      [...groups].filter(([, manifests]) => completeFragments(manifests)).map(([group]) => group),
    );
    const sources = available.filter(
      (source) =>
        source.manifest.fragment === undefined || complete.has(source.manifest.fragment.group),
    );
    const eligible = new Set(sources.map((source) => source.manifest.sourceUnitId));
    const scopes = new Map<Sc.WorkScopeId, Sc.WorkScope>();
    for (const item of [...records].sort(
      (left, right) => right.record.changedAt - left.record.changedAt,
    )) {
      const record = item.record;
      const body = record.body;
      if (
        item.state !== "active" ||
        record.author._tag === "import" ||
        (record.author._tag === "user" && record.author.accountId !== accountId) ||
        body._tag !== "working-snapshot" ||
        body.workScope.sharedProjectId !== sharedProjectId ||
        scopes.has(body.workScope.workScopeId)
      )
        continue;
      const covered = body.covers.every((cover) => {
        const support = facts.sources.filter(
          (source) =>
            source.manifest.streamKey === cover.streamKey &&
            source.manifest.range.first <= cover.throughUnit,
        );
        return (
          support.length > 0 &&
          support.every(
            (source) =>
              eligible.has(source.manifest.sourceUnitId) &&
              (source.manifest.workScopeId === undefined ||
                source.manifest.workScopeId === body.workScope.workScopeId),
          )
        );
      });
      if (covered) scopes.set(body.workScope.workScopeId, body.workScope);
    }
    for (const source of [...sources].sort(
      (left, right) => (right.publishedAt ?? 0) - (left.publishedAt ?? 0),
    )) {
      const scope = source.manifest.workScope;
      if (
        source.manifest.origin._tag === "capture" &&
        scope !== undefined &&
        !scopes.has(scope.workScopeId)
      )
        scopes.set(scope.workScopeId, scope);
    }
    return [...scopes.values()].sort((left, right) =>
      left.workScopeId < right.workScopeId ? -1 : left.workScopeId > right.workScopeId ? 1 : 0,
    );
  };
  const workScopesFor = Effect.fn("relay.shared_context.work_scopes")(function* (
    accountId: AccountId,
    sharedProjectId: Sc.SharedProjectId,
  ) {
    const facts = yield* sourceFacts(accountId);
    const records = yield* allRecords(accountId);
    return selectWorkScopes(accountId, sharedProjectId, facts, records);
  });

  const sanitizedCommand = (command: Sc.UserControlCommand): Sc.UserControlCommand => {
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
    command: Sc.UserControlCommand,
    write: AccountWrite,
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
            : (yield* allRecords(write.accountId)).find(
                (item) =>
                  item.state === "active" && item.record.recordId === command.supersedes?.recordId,
              );
        if (
          command.supersedes !== null &&
          (current === undefined || current.record.revision !== command.supersedes.revision)
        )
          return { _tag: "rejected", reason: "stale-revision" };
        const ref = yield* storeRecord(write, {
          body: {
            _tag: "correction",
            scope: command.scope,
            statement: command.statement,
            supersedes: command.supersedes?.recordId ?? null,
          },
          author: { _tag: "user", accountId: actor.accountId },
          evidence: [],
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
        if (command.enabled && !existing.routine.enabled) {
          for (const row of yield* runsFor(write.accountId)) {
            if (row.state._tag !== "pending") continue;
            yield* db
              .update(Tables.relayScRuns)
              .set({ changedAt: write.revision })
              .where(
                and(
                  eq(Tables.relayScRuns.accountId, write.accountId),
                  eq(Tables.relayScRuns.runId, row.runId),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "enable-run", cause }),
                ),
              );
            yield* write.changed({ _tag: "run", runId: row.runId });
          }
        }
        if (!command.enabled) {
          for (const row of yield* runsFor(write.accountId)) {
            if (row.state._tag !== "pending" && row.state._tag !== "claimed") continue;
            const run = yield* runView(write.accountId, row);
            const pending = (yield* runInputsFor(write.accountId, run.runId)).filter(
              (input) => input.outcome === null,
            );
            yield* db
              .update(Tables.relayScRunInputs)
              .set({
                outcome: "cancelled",
                outcomeReason: "disabled",
              })
              .where(
                and(
                  eq(Tables.relayScRunInputs.accountId, write.accountId),
                  eq(Tables.relayScRunInputs.runId, run.runId),
                  isNull(Tables.relayScRunInputs.outcome),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "disable-run-inputs",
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
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "disable-run", cause }),
                ),
              );
            yield* write.changed({ _tag: "run", runId: run.runId });
          }
        }
        return { _tag: "applied", refs: [{ _tag: "controls" }] };
      }
      case "request-run-now": {
        const run = withCurrentPendingReason(
          yield* requestRun(write, command.purpose, `manual:${write.revision}`, "run-now"),
          existing,
        );
        return { _tag: "run-joined", runId: run.runId, state: run.state };
      }
      case "forget-memory": {
        const preview = yield* forgetPreview(write.accountId, command.record);
        if (
          preview === null ||
          (yield* suppressionsFor(write.accountId)).some(
            (item) =>
              item.state === "active" &&
              item.record.recordId === command.record.recordId &&
              item.record.revision === command.record.revision,
          )
        )
          return { _tag: "rejected", reason: "stale-revision" };
        if (preview.digest !== command.previewDigest)
          return { _tag: "rejected", reason: "stale-preview" };
        const target = (yield* allRecords(write.accountId)).find(
          ({ record }) => record.recordId === command.record.recordId,
        );
        if (target === undefined || target.record.body._tag !== "memory")
          return { _tag: "rejected", reason: "not-found" };
        const fingerprint = yield* claimFingerprint(
          target.record.body.scope,
          target.record.body.claim,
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
            unitIds: preview.units.map((ref) => ref.sourceUnitId),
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
        const suppression = (yield* suppressionsFor(write.accountId)).find(
          (item) => item.suppressionId === command.suppressionId,
        );
        if (
          suppression === undefined ||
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
        const records = yield* allRecords(write.accountId);
        const target = records.find(
          (item) =>
            item.state === "active" &&
            item.record.recordId === command.proposal.recordId &&
            item.record.revision === command.proposal.revision,
        );
        if (
          target === undefined ||
          target.record.body._tag !== "plan-proposal" ||
          target.record.body.sharedProjectId !== command.sharedProjectId
        )
          return { _tag: "rejected", reason: "stale-revision" };
        if (command.decision === "reject") {
          yield* supersede(write, target.record.recordId);
          return { _tag: "applied", refs: [{ _tag: "record", recordId: target.record.recordId }] };
        }
        const accepted = records.find(
          (item) =>
            item.state === "active" &&
            item.record.body._tag === "accepted-plan" &&
            item.record.body.sharedProjectId === command.sharedProjectId,
        );
        if (
          target.record.body.baseAccepted?.recordId !== accepted?.record.recordId ||
          target.record.body.baseAccepted?.revision !== accepted?.record.revision
        )
          return { _tag: "rejected", reason: "proposal-superseded" };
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
        for (const item of records)
          if (
            item.state === "active" &&
            item.record.body._tag === "plan-proposal" &&
            item.record.body.sharedProjectId === command.sharedProjectId
          )
            yield* supersede(write, item.record.recordId);
        return { _tag: "applied", refs: [{ _tag: "record", recordId: ref.recordId }] };
      }
      case "resolve-review": {
        const records = yield* allRecords(write.accountId);
        const target = records.find(
          (item) =>
            item.state === "active" &&
            item.record.recordId === command.reviewItem.recordId &&
            item.record.revision === command.reviewItem.revision,
        );
        if (target === undefined || target.record.body._tag !== "review-item")
          return { _tag: "rejected", reason: "stale-revision" };
        const body = target.record.body;
        const contested =
          body.contests === null
            ? undefined
            : records.find(
                (item) =>
                  item.state === "active" &&
                  item.record.recordId === body.contests?.recordId &&
                  item.record.revision === body.contests.revision,
              );
        if (
          command.resolution === "accept-candidate" &&
          body.contests !== null &&
          contested === undefined
        )
          return { _tag: "rejected", reason: "stale-revision" };
        const refs: Sc.EntityRef[] = [{ _tag: "record", recordId: target.record.recordId }];
        if (command.resolution === "accept-candidate") {
          const facts = yield* sourceFacts(write.accountId);
          if (
            body.sources.some(
              (ref) => facts.facts.get(ref.sourceUnitId)?.eligibility !== "eligible",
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
          if (contested !== undefined) yield* supersede(write, contested.record.recordId);
          refs.push({ _tag: "record", recordId: ref.recordId });
        }
        yield* supersede(write, target.record.recordId);
        return { _tag: "applied", refs };
      }
      case "set-work-scope": {
        if (existing === null) return { _tag: "rejected", reason: "not-enabled" };
        if ((yield* ownedEnvironment(actor.accountId, command.environmentId)) === undefined)
          return { _tag: "rejected", reason: "unknown-environment" };
        const link = (yield* projectLinks(actor.accountId)).find(
          (item) =>
            item.environmentId === command.environmentId &&
            item.localProjectId === command.localProjectId &&
            item.state === "active" &&
            item.generation === command.expectedGeneration,
        );
        if (link === undefined) return { _tag: "rejected", reason: "link-conflict" };
        const chosen =
          command.workScopeId === null
            ? null
            : (yield* workScopesFor(actor.accountId, link.sharedProjectId)).find(
                (scope) => scope.workScopeId === command.workScopeId,
              );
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
          !(yield* projectLinks(write.accountId)).some(
            (link) =>
              link.state === "active" &&
              link.environmentId === command.environmentId &&
              link.sharedProjectId === command.sharedProjectId,
          )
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
        const resolveRequest = (state: "pending" | "accepted" | "rejected") =>
          db
            .update(Tables.relayScControlRequests)
            .set({ state, changedAt: write.revision })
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
        yield* write.changed({ _tag: "control-request", requestId: command.requestId });
        if (command.decision === "reject")
          return {
            _tag: "applied",
            refs: [{ _tag: "control-request", requestId: command.requestId }],
          };
        const outcome = yield* applyControl(actor, request.command, write);
        if (outcome._tag === "rejected") yield* resolveRequest("pending");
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
        const links = yield* projectLinks(actor.accountId);
        const previous = links.find(
          (link) =>
            link.environmentId === command.environmentId &&
            link.localProjectId === command.localProjectId,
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
        const links = yield* projectLinks(actor.accountId);
        const previous = links.find(
          (link) =>
            link.environmentId === command.environmentId &&
            link.localProjectId === command.localProjectId,
        );
        if (previous === undefined || previous.generation !== command.expectedGeneration)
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
        const links = yield* projectLinks(actor.accountId);
        if (
          !links.some(
            (link) =>
              link.environmentId === target.environmentId &&
              link.localProjectId === target.localProjectId &&
              link.state === "active",
          )
        )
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
      default: {
        const unhandled: never = command;
        return unhandled;
      }
    }
  });

  return SharedContextLedger.of({
    control: Effect.fn("relay.shared_context.control")(function* (actor, envelope) {
      const encoded = yield* encodeScControlEnvelope(envelope).pipe(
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
            if (saved.requestDigest !== requestDigest || storedReceipt.kind !== "control") {
              const revision = yield* decodeScAccountRevision(write.revision - 1).pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "receipt-revision",
                      cause,
                    }),
                ),
              );
              return {
                actor: actor.accountId,
                accountRevision: revision,
                outcome: { _tag: "rejected", reason: "idempotency-conflict" },
              } satisfies Sc.ControlReceipt;
            }
            return storedReceipt.receipt;
          }
          const outcome = yield* applyControl(actor, envelope.command, write);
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
          return receipt;
        }),
      );
    }),
    query: Effect.fn("relay.shared_context.query")(function* (actor, query) {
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
        return rows[0] === undefined
          ? { _tag: "not-found" }
          : {
              _tag: "run",
              run: withCurrentPendingReason(yield* runView(actor.accountId, rows[0]), controls),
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
        const link = (yield* projectLinks(actor.accountId)).find(
          (item) =>
            item.environmentId === query.environmentId &&
            item.localProjectId === query.localProjectId &&
            item.generation === query.expectedGeneration &&
            item.state === "active",
        );
        if (link === undefined) return { _tag: "not-found" };
        const scopes = (yield* workScopesFor(actor.accountId, link.sharedProjectId)).filter(
          (scope) => query.after === null || scope.workScopeId > query.after,
        );
        const page = scopes.slice(0, Math.min(query.limit, 50));
        return {
          _tag: "work-scopes",
          link,
          scopes: page,
          next: scopes.length > page.length ? (page.at(-1)?.workScopeId ?? null) : null,
        };
      }
      if (query._tag === "records") {
        if ((yield* currentControls(actor.accountId)) === null) return { _tag: "not-enabled" };
        const pageSize = Math.min(query.limit, 500);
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
              query.after === null ? undefined : gt(Tables.relayScRecords.recordId, query.after),
            ),
          )
          .orderBy(Tables.relayScRecords.recordId)
          .limit(pageSize + 1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "query-records", cause }),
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
        return {
          _tag: "records",
          records,
          next: rows.length > pageSize ? (records.at(-1)?.recordId ?? null) : null,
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
          preview: yield* deletionPreview(actor.accountId, query.scope),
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
        const preview = yield* forgetPreview(actor.accountId, query.record);
        return preview === null ? { _tag: "not-found" } : { _tag: "forget-preview", preview };
      }
      if (query._tag !== "overview") {
        const unhandled: never = query;
        return unhandled;
      }
      const rows = yield* db
        .select()
        .from(Tables.relayScAccountHeads)
        .where(eq(Tables.relayScAccountHeads.accountId, actor.accountId))
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) => new SharedContextLedgerPersistenceError({ operation: "read-head", cause }),
          ),
        );
      const storedHead = rows[0];
      if (storedHead === undefined) return { _tag: "not-enabled" };
      const head = yield* decodeHead(storedHead).pipe(
        Effect.mapError(
          (cause) => new SharedContextLedgerPersistenceError({ operation: "parse-head", cause }),
        ),
      );
      const rowsControls = yield* db
        .select()
        .from(Tables.relayScAccountControls)
        .where(eq(Tables.relayScAccountControls.accountId, actor.accountId))
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-controls", cause }),
          ),
        );
      const storedControls = rowsControls[0];
      if (storedControls === undefined) return { _tag: "not-enabled" };
      const controls = yield* decodeControls(storedControls.controls).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-controls", cause }),
        ),
      );
      const usage = yield* db
        .select()
        .from(Tables.relayScUsage)
        .where(eq(Tables.relayScUsage.accountId, actor.accountId))
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) => new SharedContextLedgerPersistenceError({ operation: "read-usage", cause }),
          ),
        );
      const measured = usage[0];
      if (measured === undefined)
        return yield* new SharedContextLedgerPersistenceError({
          operation: "read-usage",
          cause: "usage missing",
        });
      const projectRows = yield* db
        .select()
        .from(Tables.relayScSharedProjects)
        .where(
          and(
            eq(Tables.relayScSharedProjects.accountId, actor.accountId),
            isNull(Tables.relayScSharedProjects.deletedAt),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-projects", cause }),
          ),
        );
      const sharedProjects = yield* decodeScSharedProjectArray(projectRows).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-projects", cause }),
        ),
      );
      const links = yield* projectLinks(actor.accountId);
      const pendingRows = yield* db
        .select()
        .from(Tables.relayScControlRequests)
        .where(
          and(
            eq(Tables.relayScControlRequests.accountId, actor.accountId),
            eq(Tables.relayScControlRequests.state, "pending"),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "read-pending-requests",
                cause,
              }),
          ),
        );
      const pendingRequests = yield* decodeScControlRequestArray(pendingRows).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-pending-requests", cause }),
        ),
      );
      const suppressions = yield* suppressionsFor(actor.accountId);
      const deletionRows = yield* db
        .select({
          deletionId: Tables.relayScDeletions.deletionId,
          scope: Tables.relayScDeletions.scope,
          state: Tables.relayScDeletions.state,
          changedAt: Tables.relayScDeletions.changedAt,
          total: sql<number>`count(*) over ()`.mapWith(Number),
        })
        .from(Tables.relayScDeletions)
        .where(eq(Tables.relayScDeletions.accountId, actor.accountId))
        .orderBy(desc(Tables.relayScDeletions.changedAt), Tables.relayScDeletions.deletionId)
        .limit(OVERVIEW_DELETION_LIMIT)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "read-deletions", cause }),
          ),
        );
      const deletions = yield* decodeScDeletionArray(deletionRows).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-deletions", cause }),
        ),
      );
      const deletionProjectIds = deletions.flatMap((deletion) =>
        deletion.scope._tag === "shared-project" ? [deletion.scope.sharedProjectId] : [],
      );
      const deletionProjectNames =
        deletionProjectIds.length === 0
          ? []
          : yield* db
              .select({
                sharedProjectId: Tables.relayScSharedProjects.sharedProjectId,
                name: Tables.relayScSharedProjects.name,
              })
              .from(Tables.relayScSharedProjects)
              .where(
                and(
                  eq(Tables.relayScSharedProjects.accountId, actor.accountId),
                  inArray(Tables.relayScSharedProjects.sharedProjectId, deletionProjectIds),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "read-deletion-project-names",
                      cause,
                    }),
                ),
              );
      const runRows = yield* db
        .select({
          ...getColumns(Tables.relayScRuns),
          total: sql<number>`count(*) over ()`.mapWith(Number),
        })
        .from(Tables.relayScRuns)
        .where(eq(Tables.relayScRuns.accountId, actor.accountId))
        .orderBy(
          sql`${Tables.relayScRuns.requestedAt} desc nulls last`,
          desc(Tables.relayScRuns.changedAt),
          Tables.relayScRuns.runId,
        )
        .limit(OVERVIEW_RUN_LIMIT)
        .pipe(
          Effect.mapError(
            (cause) => new SharedContextLedgerPersistenceError({ operation: "read-runs", cause }),
          ),
        );
      const runIds = runRows.map((row) => row.runId);
      const runInputCounts =
        runIds.length === 0
          ? []
          : yield* db
              .select({ runId: Tables.relayScRunInputs.runId, total: count() })
              .from(Tables.relayScRunInputs)
              .where(
                and(
                  eq(Tables.relayScRunInputs.accountId, actor.accountId),
                  inArray(Tables.relayScRunInputs.runId, runIds),
                ),
              )
              .groupBy(Tables.relayScRunInputs.runId)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "count-run-inputs",
                      cause,
                    }),
                ),
              );
      const resolvedRunInputs =
        runIds.length === 0
          ? []
          : yield* db
              .select({
                runId: Tables.relayScRunInputs.runId,
                sourceUnitId: Tables.relayScRunInputs.sourceUnitId,
                outcome: Tables.relayScRunInputs.outcome,
                outcomeReason: Tables.relayScRunInputs.outcomeReason,
              })
              .from(Tables.relayScRunInputs)
              .where(
                and(
                  eq(Tables.relayScRunInputs.accountId, actor.accountId),
                  inArray(Tables.relayScRunInputs.runId, runIds),
                  isNotNull(Tables.relayScRunInputs.outcome),
                ),
              )
              .orderBy(Tables.relayScRunInputs.sourceUnitId)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "read-run-outcomes",
                      cause,
                    }),
                ),
              );
      const runs = yield* Effect.forEach(runRows, (row) =>
        parseStoredRun(row).pipe(
          Effect.flatMap(({ requestedAt, ...stored }) =>
            decodeScDayDreamRun({
              ...stored,
              ...(requestedAt === null ? {} : { requestedAt }),
              inputCount: runInputCounts.find((entry) => entry.runId === stored.runId)?.total ?? 0,
              inputOutcomes: resolvedRunInputs.flatMap((input) =>
                input.runId !== stored.runId || input.outcome === null
                  ? []
                  : [
                      {
                        input: { sourceUnitId: input.sourceUnitId },
                        outcome: input.outcome,
                        ...(input.outcomeReason === null ? {} : { reason: input.outcomeReason }),
                      },
                    ],
              ),
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "parse-run", cause }),
              ),
            ),
          ),
          Effect.map((run) => withCurrentPendingReason(run, controls)),
        ),
      );
      const readAt = yield* readClock("read-overview-clock");
      const due = controls.routine.enabled
        ? Routine.nightlyDue(controls.routine.schedule, {
            nowEpochMs: Date.parse(readAt),
            lastDueKey: storedControls.lastNightlyDueKey,
          })
        : null;
      const dueRuns =
        due?.kind === "due"
          ? yield* db
              .select({ runId: Tables.relayScRuns.runId })
              .from(Tables.relayScRuns)
              .where(
                and(
                  eq(Tables.relayScRuns.accountId, actor.accountId),
                  eq(Tables.relayScRuns.dueKey, due.dueKey),
                ),
              )
              .limit(1)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({ operation: "read-due-run", cause }),
                ),
              )
          : [];
      const dueNow =
        due?.kind === "due" && dueRuns.length === 0
          ? {
              dueNow: {
                dueKey: due.dueKey,
                dueAt: DateTime.formatIso(DateTime.makeUnsafe(due.dueAtEpochMs)),
              },
            }
          : {};
      const environmentRows = yield* db
        .select()
        .from(Legacy.relayEnvironmentLinks)
        .where(eq(Legacy.relayEnvironmentLinks.userId, actor.accountId))
        .orderBy(Legacy.relayEnvironmentLinks.environmentId)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "read-account-environments",
                cause,
              }),
          ),
        );
      const credentialRows = yield* db
        .select()
        .from(Legacy.relayEnvironmentCredentials)
        .where(eq(Legacy.relayEnvironmentCredentials.userId, actor.accountId))
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "read-account-bindings",
                cause,
              }),
          ),
        );
      const syncRows = yield* db
        .select()
        .from(Tables.relayScEnvironmentSync)
        .where(eq(Tables.relayScEnvironmentSync.accountId, actor.accountId))
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({
                operation: "read-environment-sync",
                cause,
              }),
          ),
        );
      const environments = yield* decodeUnknownScEnvironmentBindingViewArray(
        environmentRows.map((row) => {
          const liveBindings = credentialRows.filter(
            (credential) =>
              credential.environmentId === row.environmentId &&
              credential.environmentPublicKey === row.environmentPublicKey &&
              credential.revokedAt === null,
          );
          const synced =
            row.revokedAt === null
              ? syncRows.find(
                  (sync) =>
                    sync.environmentId === row.environmentId &&
                    sync.epoch === head.epoch &&
                    liveBindings.some((credential) => credential.credentialId === sync.bindingId),
                )
              : undefined;
          return {
            environmentId: row.environmentId,
            state:
              row.revokedAt !== null
                ? "revoked"
                : liveBindings.length > 0
                  ? "bound"
                  : "relink-required",
            lastSyncedRevision: null,
            ...(synced === undefined
              ? {}
              : { sync: { revision: synced.revision, receivedAt: synced.receivedAt } }),
          };
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({
              operation: "parse-account-environments",
              cause,
            }),
        ),
      );
      const kindCounts = yield* db
        .select({ kind: Tables.relayScRecords.kind, total: count() })
        .from(Tables.relayScRecords)
        .where(
          and(
            eq(Tables.relayScRecords.accountId, actor.accountId),
            eq(Tables.relayScRecords.state, "active"),
            inArray(Tables.relayScRecords.kind, ["review-item", "plan-proposal"]),
          ),
        )
        .groupBy(Tables.relayScRecords.kind)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextLedgerPersistenceError({ operation: "count-records", cause }),
          ),
        );
      const activeCount = (kind: Sc.SharedRecordKind) =>
        kindCounts.find((row) => row.kind === kind)?.total ?? 0;
      const overview = yield* decodeScAccountOverview({
        accountId: actor.accountId,
        revision: head.revision,
        controls,
        sharedProjects,
        links,
        environments,
        runs,
        olderRunCount: (runRows[0]?.total ?? 0) - runRows.length,
        ...dueNow,
        readAt,
        deletions: deletions.map((deletion) => {
          const scope = deletion.scope;
          const name =
            scope._tag === "shared-project"
              ? deletionProjectNames.find((row) => row.sharedProjectId === scope.sharedProjectId)
                  ?.name
              : undefined;
          return name === undefined ? deletion : { ...deletion, label: name };
        }),
        omitted: { deletions: (deletionRows[0]?.total ?? 0) - deletionRows.length },
        suppressions,
        pendingRequests,
        reviewItems: activeCount("review-item"),
        planProposals: activeCount("plan-proposal"),
        usage: {
          storedBytes: measured.storedBytes + measured.stagedBytes,
          limitBytes: measured.limitBytes,
          state:
            measured.limitBytes === null ||
            measured.storedBytes + measured.stagedBytes >= measured.limitBytes
              ? "uploads-paused"
              : measured.storedBytes + measured.stagedBytes >= measured.limitBytes * 0.8
                ? "near-limit"
                : "ok",
        },
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextLedgerPersistenceError({ operation: "parse-overview", cause }),
        ),
      );
      return { _tag: "overview", overview };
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
            yield* checkedSourceText(env.accountId, manifest, whole);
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
                  const sources = (yield* allSources(env.accountId)).filter(
                    (source) =>
                      source.state === "published" &&
                      Imports.verifyImportManifest(grant, source.manifest) === "matches",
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
            const refs = yield* snapshotRefs(env.accountId);
            const key = request.after === null ? null : stableStringify(request.after);
            const later = refs.filter((ref) => key === null || stableStringify(ref) > key);
            const limit = Math.min(request.limit, 500);
            const page = later.slice(0, limit);
            return {
              epoch: head.epoch,
              revision: head.revision,
              changeId: head.headChangeId,
              refs: page,
              nextAfter: later.length > limit ? (page.at(-1) ?? null) : null,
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
            for (const ref of refs) {
              const entity = yield* hydrateOne(env.accountId, ref, remainingBytes, head.revision);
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
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, (write) =>
        Effect.gen(function* (): Effect.fn.Return<Sc.ClaimResult, LedgerError> {
          const live = yield* liveEnvironment(env);
          if (!live.controls.routine.enabled) {
            write.skipCommit();
            return { _tag: "ineligible", reason: "routine-disabled" };
          }
          const projects = new Set(
            (yield* projectLinks(env.accountId))
              .filter((link) => link.state === "active" && link.environmentId === env.environmentId)
              .map((link) => link.sharedProjectId),
          );
          if (projects.size === 0) {
            write.skipCommit();
            return { _tag: "ineligible", reason: "no-active-link" };
          }
          const now = Date.parse(write.relayNowIso);
          let runs = yield* runsFor(env.accountId);
          for (const row of runs) {
            if (row.state._tag !== "claimed" || Date.parse(row.state.leaseExpiresAt) <= now)
              continue;
            const run = yield* runView(env.accountId, row);
            write.skipCommit();
            if (
              row.state.environmentId !== env.environmentId ||
              row.claimCredentialId !== env.credentialId
            )
              return { _tag: "held-by-other", runId: run.runId };
            const inputs = yield* decodeScEvidenceRefArray(
              (yield* runInputsFor(env.accountId, run.runId))
                .filter((input) => input.outcome === null)
                .map((input) => ({ sourceUnitId: input.sourceUnitId })),
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "parse-held-inputs",
                    cause,
                  }),
              ),
            );
            const baseline = row.claimPlanRefs;
            const plans = yield* acceptedPlansFor(
              env.accountId,
              new Set(baseline.map((entry) => entry.sharedProjectId)),
            );
            if (stableStringify(baseline) !== stableStringify(plans.refs))
              return { _tag: "nothing-due" };
            return {
              _tag: "claimed",
              run,
              inputs,
              contextRecords: plans.records,
              claimEpoch: row.state.claimEpoch,
              leaseExpiresAt: row.state.leaseExpiresAt,
            };
          }
          const scheduleRows = yield* db
            .select({ lastDueKey: Tables.relayScAccountControls.lastNightlyDueKey })
            .from(Tables.relayScAccountControls)
            .where(eq(Tables.relayScAccountControls.accountId, env.accountId))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "read-schedule-witness",
                    cause,
                  }),
              ),
            );
          const lastDueKey = scheduleRows[0]?.lastDueKey ?? null;
          const due = Routine.nightlyDue(live.controls.routine.schedule, {
            nowEpochMs: now,
            lastDueKey,
          });
          const next = Routine.nightlyDue(live.controls.routine.schedule, {
            nowEpochMs: now,
            lastDueKey: due.kind === "due" ? due.dueKey : lastDueKey,
          });
          const nothingDue: Sc.ClaimResult =
            next.kind === "not-due"
              ? {
                  _tag: "nothing-due",
                  nextDueAt: DateTime.formatIso(DateTime.makeUnsafe(next.nextDueAtEpochMs)),
                }
              : { _tag: "nothing-due" };
          let scheduled = false;
          if (due.kind === "due" && !runs.some((run) => run.dueKey === due.dueKey)) {
            yield* requestRun(write, request.purpose, due.dueKey, "schedule");
            yield* db
              .update(Tables.relayScAccountControls)
              .set({ lastNightlyDueKey: due.dueKey, changedAt: write.revision })
              .where(eq(Tables.relayScAccountControls.accountId, env.accountId))
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "record-schedule-witness",
                      cause,
                    }),
                ),
              );
            yield* write.changed({ _tag: "controls" });
            runs = yield* runsFor(env.accountId);
            scheduled = true;
          }
          const row = runs.find(
            (run) =>
              run.purpose === request.purpose &&
              (run.state._tag === "pending" || run.state._tag === "claimed"),
          );
          if (row === undefined) {
            if (!scheduled) write.skipCommit();
            return nothingDue;
          }
          const run = yield* runView(env.accountId, row);
          const facts = yield* sourceFacts(env.accountId);
          if (row.state._tag === "pending") {
            const occupied = new Set<string>();
            for (const other of runs) {
              if (
                other.runId === row.runId ||
                (other.state._tag !== "pending" && other.state._tag !== "claimed")
              )
                continue;
              for (const input of yield* runInputsFor(env.accountId, other.runId))
                occupied.add(input.sourceUnitId);
            }
            const assigned = new Set(
              (yield* runInputsFor(env.accountId, run.runId)).map((input) => input.sourceUnitId),
            );
            const arrived = (yield* pendingInputs(env.accountId)).filter(
              (id) => !occupied.has(id) && !assigned.has(id),
            );
            if (arrived.length > 0) {
              yield* db
                .insert(Tables.relayScRunInputs)
                .values(
                  arrived.map((sourceUnitId) => ({
                    accountId: env.accountId,
                    runId: run.runId,
                    sourceUnitId,
                  })),
                )
                .onConflictDoNothing()
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "attach-late-inputs",
                        cause,
                      }),
                  ),
                );
              yield* db
                .update(Tables.relayScRuns)
                .set({ changedAt: write.revision })
                .where(
                  and(
                    eq(Tables.relayScRuns.accountId, env.accountId),
                    eq(Tables.relayScRuns.runId, run.runId),
                  ),
                )
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "refresh-pending-run",
                        cause,
                      }),
                  ),
                );
              yield* write.changed({ _tag: "run", runId: run.runId });
              scheduled = true;
            }
          }
          const currentInputs = yield* runInputsFor(env.accountId, run.runId);
          const unresolved = currentInputs.filter((input) => input.outcome === null);
          const unresolvedIds = new Set(unresolved.map((input) => input.sourceUnitId));
          const sourcesById = new Map(facts.sources.map((item) => [item.sourceUnitId, item]));
          const fragmentGroups = new Map<string, typeof facts.sources>();
          for (const item of facts.sources) {
            if (item.state !== "published" || item.manifest.fragment === undefined) continue;
            const key = fragmentGroupKey(item.manifest);
            const members = fragmentGroups.get(key);
            if (members === undefined) fragmentGroups.set(key, [item]);
            else members.push(item);
          }
          const skipped = new Map<NonNullable<Sc.InputOutcome["reason"]>, Sc.SourceUnitId[]>();
          const overBudget: string[] = [];
          const selected: Sc.EvidenceRef[] = [];
          const plans = yield* acceptedPlansFor(env.accountId, projects);
          const contextProjects = new Set<Sc.SharedProjectId>();
          const deferred: Sc.SourceUnitId[] = [];
          const checked = new Set<string>();
          let bytes = 0;
          let changed = false;
          for (const input of unresolved) {
            if (checked.has(input.sourceUnitId)) continue;
            const source = sourcesById.get(input.sourceUnitId);
            const id = yield* decodeScSourceUnitId(input.sourceUnitId).pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({
                    operation: "parse-claim-input",
                    cause,
                  }),
              ),
            );
            const fact = facts.facts.get(id);
            let reason: Sc.InputOutcome["reason"];
            if (source === undefined || fact === undefined || fact.eligibility === "unpublished")
              reason = "unavailable";
            else if (fact.eligibility === "deleted") reason = "deleted";
            else if (fact.eligibility === "suppressed") reason = "suppressed";
            else if (source.manifest.sourceClass === "runtime-guidance") reason = "runtime-origin";
            else if (
              source.manifest.sourceClass === "echo" ||
              (source.manifest.copiedFrom?.length ?? 0) > 0 ||
              (source.manifest.copiedSources?.length ?? 0) > 0
            )
              reason = "echo-origin";
            else if (source.manifest.sourceClass === "unknown") reason = "unavailable";
            if (reason !== undefined) {
              const ids = skipped.get(reason);
              if (ids === undefined) skipped.set(reason, [id]);
              else ids.push(id);
              changed = true;
              checked.add(id);
              continue;
            }
            if (source === undefined || !projects.has(source.manifest.sharedProjectId)) {
              deferred.push(id);
              checked.add(id);
              continue;
            }
            const fragment = source.manifest.fragment;
            const group =
              fragment === undefined
                ? [source]
                : (fragmentGroups.get(fragmentGroupKey(source.manifest)) ?? []);
            if (
              !completeFragments(group.map((item) => item.manifest)) ||
              group.some((item) => !unresolvedIds.has(item.sourceUnitId))
            ) {
              deferred.push(id);
              checked.add(id);
              continue;
            }
            for (const member of group) checked.add(member.sourceUnitId);
            if (
              group.some(
                (member) =>
                  facts.facts.get(member.manifest.sourceUnitId)?.eligibility !== "eligible",
              )
            ) {
              deferred.push(...group.map((member) => member.manifest.sourceUnitId));
              continue;
            }
            const size = group.reduce((sum, member) => sum + member.byteLength, 0);
            const projectId = source.manifest.sharedProjectId;
            const plan = plans.records.find((record) => recordProject(record.body) === projectId);
            const contextBytes =
              contextProjects.has(projectId) || plan === undefined
                ? 0
                : new TextEncoder().encode(stableStringify(plan)).byteLength;
            if (
              size + contextBytes > Routine.DAY_DREAM_BOUNDS.maxInputBytes ||
              group.length > Routine.DAY_DREAM_BOUNDS.maxInputsPerRun
            ) {
              overBudget.push(...group.map((member) => member.sourceUnitId));
              changed = true;
              continue;
            }
            if (
              bytes + size + contextBytes > Routine.DAY_DREAM_BOUNDS.maxInputBytes ||
              selected.length + group.length > Routine.DAY_DREAM_BOUNDS.maxInputsPerRun
            ) {
              deferred.push(...group.map((member) => member.manifest.sourceUnitId));
              continue;
            }
            selected.push(
              ...group.map((member) => ({ sourceUnitId: member.manifest.sourceUnitId })),
            );
            bytes += size + contextBytes;
            contextProjects.add(projectId);
          }
          for (const [reason, ids] of skipped)
            for (const batch of statementBatches(ids))
              yield* db
                .update(Tables.relayScRunInputs)
                .set({
                  outcome:
                    reason === "deleted"
                      ? "cancelled"
                      : reason === "unavailable"
                        ? "failed"
                        : "ineligible",
                  outcomeReason: reason,
                })
                .where(
                  and(
                    eq(Tables.relayScRunInputs.accountId, env.accountId),
                    eq(Tables.relayScRunInputs.runId, run.runId),
                    inArray(Tables.relayScRunInputs.sourceUnitId, batch),
                    isNull(Tables.relayScRunInputs.outcome),
                  ),
                )
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "skip-ineligible-input",
                        cause,
                      }),
                  ),
                );
          for (const batch of statementBatches(overBudget))
            yield* db
              .update(Tables.relayScRunInputs)
              .set({ outcome: "failed", outcomeReason: "budget" })
              .where(
                and(
                  eq(Tables.relayScRunInputs.accountId, env.accountId),
                  eq(Tables.relayScRunInputs.runId, run.runId),
                  inArray(Tables.relayScRunInputs.sourceUnitId, batch),
                ),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SharedContextLedgerPersistenceError({
                      operation: "bound-run-input",
                      cause,
                    }),
                ),
              );
          if (selected.length === 0) {
            if (changed) {
              const remaining = (yield* runInputsFor(env.accountId, run.runId)).filter(
                (input) => input.outcome === null,
              );
              yield* db
                .update(Tables.relayScRuns)
                .set({
                  state:
                    remaining.length === 0
                      ? { _tag: "published", publishedAt: write.revision }
                      : { _tag: "pending", reason: "no-eligible-environment" },
                  changedAt: write.revision,
                })
                .where(
                  and(
                    eq(Tables.relayScRuns.accountId, env.accountId),
                    eq(Tables.relayScRuns.runId, run.runId),
                  ),
                )
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "record-unclaimed-outcomes",
                        cause,
                      }),
                  ),
                );
              yield* write.changed({ _tag: "run", runId: run.runId });
            } else if (!scheduled) write.skipCommit();
            return nothingDue;
          }
          if (deferred.length > 0) {
            yield* createPendingRun(
              write,
              request.purpose,
              `followup:${run.runId}:${write.revision}`,
              [...new Set(deferred)],
            );
            for (const batch of statementBatches(deferred))
              yield* db
                .delete(Tables.relayScRunInputs)
                .where(
                  and(
                    eq(Tables.relayScRunInputs.accountId, env.accountId),
                    eq(Tables.relayScRunInputs.runId, run.runId),
                    inArray(Tables.relayScRunInputs.sourceUnitId, batch),
                    isNull(Tables.relayScRunInputs.outcome),
                  ),
                )
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SharedContextLedgerPersistenceError({
                        operation: "defer-run-input",
                        cause,
                      }),
                  ),
                );
          }
          const claimEpoch = yield* decodeScClaimEpoch(row.claimEpoch + 1).pipe(
            Effect.mapError(
              (cause) =>
                new SharedContextLedgerPersistenceError({ operation: "claim-epoch", cause }),
            ),
          );
          const leaseExpiresAt = DateTime.formatIso(
            DateTime.makeUnsafe(now + Routine.DAY_DREAM_BOUNDS.timeoutMs),
          );
          const updated = yield* db
            .update(Tables.relayScRuns)
            .set({
              state: {
                _tag: "claimed",
                environmentId: env.environmentId,
                claimEpoch,
                leaseExpiresAt,
              },
              claimEnvironmentId: env.environmentId,
              claimCredentialId: env.credentialId,
              claimEpoch,
              claimPlanRefs: plans.refs.filter((entry) =>
                contextProjects.has(entry.sharedProjectId),
              ),
              leaseExpiresAt,
              changedAt: write.revision,
            })
            .where(
              and(
                eq(Tables.relayScRuns.accountId, env.accountId),
                eq(Tables.relayScRuns.runId, run.runId),
              ),
            )
            .returning()
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "claim-run", cause }),
              ),
              Effect.flatMap((rows) => Effect.forEach(rows, parseStoredRun)),
            );
          const claimedRow = updated[0];
          if (claimedRow === undefined)
            return yield* new SharedContextLedgerPersistenceError({
              operation: "claim-run",
              cause: "run missing",
            });
          const claimed = yield* runView(env.accountId, claimedRow);
          yield* write.changed({ _tag: "run", runId: run.runId });
          return {
            _tag: "claimed",
            run: claimed,
            inputs: selected,
            claimEpoch,
            leaseExpiresAt,
            contextRecords: plans.records.filter((record) => {
              const project = recordProject(record.body);
              return project !== null && contextProjects.has(project);
            }),
          };
        }),
      );
    }),
    renewClaim: Effect.fn("relay.shared_context.renew_claim")(function* (env, request) {
      return yield* withAccountWrite({ accountId: env.accountId, idempotency: null }, (write) =>
        Effect.gen(function* (): Effect.fn.Return<Sc.RenewClaimResult, LedgerError> {
          const live = yield* liveEnvironment(env);
          const row = (yield* runsFor(env.accountId)).find((run) => run.runId === request.runId);
          if (row === undefined || row.claimCredentialId !== env.credentialId) {
            write.skipCommit();
            return { _tag: "fenced", reason: "reassigned" };
          }
          const run = yield* runView(env.accountId, row);
          const fence = Routine.fencePublication(
            { state: run.state, routineEnabled: live.controls.routine.enabled },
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
          yield* db
            .update(Tables.relayScRuns)
            .set({
              state: {
                _tag: "claimed",
                environmentId: env.environmentId,
                claimEpoch: request.claimEpoch,
                leaseExpiresAt,
              },
              leaseExpiresAt,
              changedAt: write.revision,
            })
            .where(
              and(
                eq(Tables.relayScRuns.accountId, env.accountId),
                eq(Tables.relayScRuns.runId, run.runId),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextLedgerPersistenceError({ operation: "renew-claim", cause }),
              ),
            );
          yield* write.changed({ _tag: "run", runId: run.runId });
          return { _tag: "renewed", leaseExpiresAt };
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
          const links = (yield* projectLinks(input.accountId)).filter(
            (link) => link.environmentId === input.environmentId,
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
          const sources = (yield* allSources(input.accountId)).filter(
            (source) =>
              source.state === "staging" &&
              source.manifest.origin.environmentId === input.environmentId,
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

export const layer = Layer.effect(SharedContextLedger, make);
