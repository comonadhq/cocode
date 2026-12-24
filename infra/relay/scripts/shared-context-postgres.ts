import * as NodeAssert from "node:assert/strict";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import { stableStringify } from "@cocode/shared/relaySigning";
import {
  AccountControlState,
  type BindingView,
  ClaimRequest,
  ControlEnvelope,
  type ControlReceipt,
  DirectAccountControlCommand,
  DirectAccountControlEnvelope,
  PublicationEnvelope,
  SourceUnitManifest,
  StagedChunk,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import * as Config from "effect/Config";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

import { relayEnvironmentCredentials, relayEnvironmentLinks } from "../src/persistence/schema.ts";
import * as Ledger from "../src/sharedContext/SharedContextLedger.ts";
import * as Tables from "../src/sharedContext/schema.ts";
import * as Kit from "./shared-context-postgres.testkit.ts";

const decodeControl = Schema.decodeSync(ControlEnvelope);
const decodeDirectControl = Schema.decodeSync(DirectAccountControlEnvelope);
const decodePublication = Schema.decodeSync(PublicationEnvelope);
const decodeManifest = Schema.decodeSync(SourceUnitManifest);
const decodeChunk = Schema.decodeSync(StagedChunk);
const decodeClaim = Schema.decodeSync(ClaimRequest);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isSqlError = Schema.is(SqlError.SqlError);
const isRecoveryHold = Schema.is(Ledger.SharedContextRecoveryHold);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeProjectId = Schema.decodeSync(ProjectId);
const decodeControls = Schema.decodeUnknownSync(AccountControlState);
const decodeSelection = Schema.decodeUnknownEffect(
  Schema.Literals([
    "all",
    "cursor",
    "claim",
    "restore",
    "rls",
    "synced",
    "overview-coherence",
    "copy-fanout",
    "topic-overflow",
    "thread-capture",
  ]),
);
const decodeCounts = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ count: Schema.Number })),
);
const decodeIdentityRows = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.Struct({ id: Schema.String })]),
);
const decodeTables = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      table_name: Schema.String.check(Schema.isPattern(/^relay_sc_[a-z_]+$/)),
      enabled: Schema.Boolean,
    }),
  ),
);
const isAuthorizationFailure = Schema.is(Schema.Struct({ code: Schema.Literal("42501") }));

type OwnedPostgres = Effect.Success<ReturnType<typeof Kit.makeOwnedPostgres>>;
type LedgerSession = Effect.Success<ReturnType<typeof Kit.makeLedgerSession>>;

const control = Effect.fn("SharedContextPostgres.control")(function* (
  ledger: Ledger.SharedContextLedger["Service"],
  actor: Ledger.ControlActor,
  idempotencyKey: string,
  command: typeof UserControlCommand.Encoded,
) {
  return yield* ledger.control(actor, decodeControl({ idempotencyKey, command }));
});

const seedAccount = Effect.fn("SharedContextPostgres.seedAccount")(function* (
  session: LedgerSession,
  label: string,
) {
  const actor = yield* Ledger.controlActorFrom({
    userId: `pg-${label}`,
    token: `fixture-${label}-user-session`,
  });
  const envA: Ledger.BoundEnvironment = {
    accountId: actor.accountId,
    environmentId: decodeEnvironmentId(`${label}-a`),
    environmentPublicKey: `${label}-public-key-a`,
    credentialId: `${label}-credential-a`,
  };
  const envB: Ledger.BoundEnvironment = {
    accountId: actor.accountId,
    environmentId: decodeEnvironmentId(`${label}-b`),
    environmentPublicKey: `${label}-public-key-b`,
    credentialId: `${label}-credential-b`,
  };
  const timestamp = "2026-01-01T00:00:00.000Z";
  yield* session.db.insert(relayEnvironmentLinks).values(
    [envA, envB].map((env) => ({
      userId: actor.accountId,
      environmentId: env.environmentId,
      environmentPublicKey: env.environmentPublicKey,
      endpointHttpBaseUrl: "https://pg-fixture.invalid",
      endpointWsBaseUrl: "wss://pg-fixture.invalid",
      endpointProviderKind: "local",
      createdAt: timestamp,
      updatedAt: timestamp,
    })),
  );
  yield* session.db.insert(relayEnvironmentCredentials).values(
    [envA, envB].map((env) => ({
      credentialId: env.credentialId,
      userId: actor.accountId,
      environmentId: env.environmentId,
      environmentPublicKey: env.environmentPublicKey,
      credentialHash: `${label}-hash-${env.credentialId}`,
      createdAt: timestamp,
      updatedAt: timestamp,
    })),
  );
  const enabled = yield* control(session.ledger, actor, `${label}-enable`, {
    _tag: "enable-shared-context",
    limitBytes: 26214400,
  });
  NodeAssert.deepEqual(enabled.outcome, { _tag: "applied", refs: [{ _tag: "controls" }] });
  const created = yield* control(session.ledger, actor, `${label}-project`, {
    _tag: "create-shared-project",
    name: `PG17 ${label}`,
  });
  if (created.outcome._tag !== "applied") throw new Error("Expected shared project creation");
  const project = created.outcome.refs.find((ref) => ref._tag === "shared-project");
  if (project === undefined || project._tag !== "shared-project")
    throw new Error("Expected the new shared-project reference");
  const localProjectId = decodeProjectId(`${label}-local`);
  for (const env of [envA, envB]) {
    const linked: ControlReceipt = yield* control(
      session.ledger,
      actor,
      `${label}-link-${env.environmentId}`,
      {
        _tag: "confirm-project-link",
        environmentId: env.environmentId,
        localProjectId,
        sharedProjectId: project.sharedProjectId,
        expectedGeneration: null,
      },
    );
    NodeAssert.equal(linked.outcome._tag, "applied");
    const capture = yield* control(session.ledger, actor, `${label}-capture-${env.environmentId}`, {
      _tag: "set-capture",
      target: { _tag: "link", environmentId: env.environmentId, localProjectId },
      enabled: true,
    });
    NodeAssert.equal(capture.outcome._tag, "applied");
  }
  return { actor, envA, envB, sharedProjectId: project.sharedProjectId, localProjectId };
});

type AccountFixture = Effect.Success<ReturnType<typeof seedAccount>>;

const prepareSource = Effect.fn("SharedContextPostgres.prepareSource")(function* (
  ledger: Ledger.SharedContextLedger["Service"],
  fixture: AccountFixture,
  env: Ledger.BoundEnvironment,
  id: string,
  text: string,
) {
  const overview = yield* ledger.query(fixture.actor, { _tag: "overview" });
  if (overview._tag !== "overview") throw new Error("Expected enabled account controls");
  const link = overview.overview.links.find(
    (item) =>
      item.environmentId === env.environmentId && item.localProjectId === fixture.localProjectId,
  );
  if (link === undefined || link.state !== "active" || !link.captureEnabled)
    throw new Error("Expected active capture fixture");
  const binding = yield* ledger.binding(env, null);
  const digests = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(text);
  const digest = Hex.encode(yield* digests.digest(Digest.sha256, bytes));
  const manifest = decodeManifest({
    sourceUnitId: id,
    sharedProjectId: fixture.sharedProjectId,
    streamKey: `${id}-stream`,
    range: { first: 0, last: 0 },
    origin: {
      _tag: "capture",
      environmentId: env.environmentId,
      bindingId: binding.bindingId,
      localProjectId: fixture.localProjectId,
      threadId: `${id}-thread`,
      linkGeneration: link.generation,
      policyRevision: overview.overview.revision,
    },
    sourceClass: "owner-input",
    preferenceScope: "project-specific",
    copiedFrom: [],
    gaps: [],
    masking: [],
    chunks: [{ index: 0, digest, byteLength: bytes.byteLength }],
    contentDigest: digest,
    byteLength: bytes.byteLength,
  });
  const staged = yield* ledger.stageChunk(
    env,
    decodeChunk({
      manifest,
      index: 0,
      digest,
      base64: Base64.encode(bytes),
    }),
  );
  NodeAssert.equal(staged, true);
  return manifest;
});

const isLockRefusal = (error: unknown): boolean => {
  let cause = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (isSqlError(cause)) return cause.reason._tag === "LockTimeoutError";
    if (Cause.isCause(cause)) {
      const failure = Cause.findError(cause);
      if (Result.isFailure(failure)) return false;
      cause = failure.success;
      continue;
    }
    if (!(cause instanceof Error)) return false;
    cause = cause.cause;
  }
  return false;
};

const runCursor = Effect.fn("SharedContextPostgres.cursorCommitOrder")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_cursor");
  const a = yield* Kit.makeLedgerSession(database, "sc-cursor-a");
  const b = yield* Kit.makeLedgerSession(database, "sc-cursor-b", "100ms");
  const reader = yield* Kit.makeLedgerSession(database, "sc-cursor-reader");
  const fixture = yield* seedAccount(a, "cursor");
  const source = yield* prepareSource(
    b.ledger,
    fixture,
    fixture.envB,
    "cursor-source-b",
    "Writer B source survives the held writer A commit.",
  );
  const publication = decodePublication({
    idempotencyKey: "cursor-publish-b",
    batch: { _tag: "captured", items: [source] },
  });
  const head = yield* reader.ledger.binding(fixture.envA, null);
  const cursor = { epoch: head.epoch, revision: head.head, changeId: head.headChangeId };
  const admin = yield* Kit.makeAdminClient(database.connectionString);
  const marker = "sc-cursor-a-inside-change";
  yield* Kit.query(
    admin,
    `CREATE FUNCTION sc_cursor_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF current_setting('application_name') = 'sc-cursor-a' THEN RAISE LOG '${marker}'; PERFORM pg_advisory_xact_lock(71001, 1); END IF; RETURN NEW; END $$; CREATE TRIGGER sc_cursor_barrier BEFORE INSERT ON ${Kit.quoteIdentifier(getTableName(Tables.relayScChanges))} FOR EACH ROW EXECUTE FUNCTION sc_cursor_barrier()`,
  );
  yield* Kit.query(admin, "SELECT pg_advisory_lock(71001, 1)");
  yield* Effect.addFinalizer(() =>
    Kit.query(admin, "SELECT pg_advisory_unlock(71001, 1)").pipe(Effect.orDie),
  );
  const watch = yield* postgres.watchLog(marker);
  const writerA = yield* control(a.ledger, fixture.actor, "cursor-correction-a", {
    _tag: "correct-memory",
    scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
    statement: "Writer A correction survives the delayed commit.",
    supersedes: null,
  }).pipe(Effect.forkScoped);
  yield* Effect.raceFirst(
    watch.observed,
    Fiber.join(writerA).pipe(
      Effect.flatMap(() => Effect.die(new Error("Writer A returned before its database barrier"))),
    ),
  );
  const refused = yield* Effect.result(b.ledger.publish(fixture.envB, publication));
  if (Result.isSuccess(refused))
    throw new Error("Writer B returned before writer A released the account lock");
  NodeAssert.equal(
    isLockRefusal(refused.failure),
    true,
    "Writer B must receive a PostgreSQL lock refusal",
  );
  const during = yield* reader.ledger.pull(fixture.envA, { cursor, limit: 100 });
  NodeAssert.deepEqual(during, {
    _tag: "changes",
    epoch: cursor.epoch,
    entries: [],
    through: cursor.revision,
    throughChangeId: cursor.changeId,
    head: cursor.revision,
    headChangeId: cursor.changeId,
  });
  yield* Kit.query(admin, "SELECT pg_advisory_unlock(71001, 1)");
  const committedA = yield* Fiber.join(writerA);
  if (committedA.outcome._tag !== "applied")
    throw new Error("Expected the delayed correction to commit");
  const [correction] = committedA.outcome.refs;
  if (correction === undefined || correction._tag !== "record")
    throw new Error("Expected the delayed correction reference");
  const committedB = yield* b.ledger.publish(fixture.envB, publication);
  NodeAssert.deepEqual(committedB.items, [
    {
      index: 0,
      result: { _tag: "published", ref: { _tag: "source", sourceUnitId: source.sourceUnitId } },
    },
  ]);
  NodeAssert.deepEqual(
    [committedA.accountRevision, committedB.accountRevision],
    [cursor.revision + 1, cursor.revision + 2],
  );
  const caughtUp = yield* reader.ledger.pull(fixture.envA, { cursor, limit: 100 });
  if (caughtUp._tag !== "changes") throw new Error("Expected late-commit catch-up");
  NodeAssert.deepEqual(
    caughtUp.entries.map(({ revision, ref }) => ({ revision, ref })),
    [
      { revision: cursor.revision + 1, ref: correction },
      { revision: cursor.revision + 2, ref: { _tag: "source", sourceUnitId: source.sourceUnitId } },
    ],
  );
  NodeAssert.equal(caughtUp.through, committedB.accountRevision);
  const hydrated = yield* reader.ledger.hydrate(fixture.envA, {
    refs: [correction, { _tag: "source", sourceUnitId: source.sourceUnitId }],
    sourceBodies: "bounded",
  });
  NodeAssert.deepEqual(
    hydrated.entities.map(({ entity }) =>
      entity._tag === "record"
        ? { _tag: "record", body: entity.record.body, author: entity.record.author }
        : entity._tag === "source"
          ? { _tag: "source", sourceUnitId: entity.manifest.sourceUnitId, text: entity.maskedText }
          : entity,
    ),
    [
      {
        _tag: "record",
        body: {
          _tag: "correction",
          scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
          statement: "Writer A correction survives the delayed commit.",
          supersedes: null,
        },
        author: { _tag: "user", accountId: fixture.actor.accountId },
      },
      {
        _tag: "source",
        sourceUnitId: source.sourceUnitId,
        text: "Writer B source survives the held writer A commit.",
      },
    ],
  );
});

const runClaim = Effect.fn("SharedContextPostgres.claimFence")(function* (postgres: OwnedPostgres) {
  const database = yield* postgres.makeDatabase("sc_claim");
  const claimRequest = decodeClaim({ purpose: "day-dream", claimGate: true });
  const a = yield* Kit.makeLedgerSession(database, "sc-claim-a");
  const b = yield* Kit.makeLedgerSession(database, "sc-claim-b");
  const fixture = yield* seedAccount(a, "claim");
  const source = yield* prepareSource(
    a.ledger,
    fixture,
    fixture.envA,
    "claim-source",
    "Keep each project change small.",
  );
  const uploaded = yield* a.ledger.publish(
    fixture.envA,
    decodePublication({
      idempotencyKey: "claim-source-publish",
      batch: { _tag: "captured", items: [source] },
    }),
  );
  NodeAssert.deepEqual(uploaded.items, [
    {
      index: 0,
      result: { _tag: "published", ref: { _tag: "source", sourceUnitId: source.sourceUnitId } },
    },
  ]);
  const enabled = yield* control(a.ledger, fixture.actor, "claim-routine", {
    _tag: "set-routine",
    enabled: true,
    schedule: { localTime: "02:00", timeZone: "UTC" },
  });
  NodeAssert.equal(enabled.outcome._tag, "applied");
  const requested = yield* control(a.ledger, fixture.actor, "claim-run-now", {
    _tag: "request-run-now",
    purpose: "day-dream",
  });
  NodeAssert.equal(requested.outcome._tag, "run-joined");
  const admin = yield* Kit.makeAdminClient(database.connectionString);
  const heads = Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads));
  yield* Kit.query(
    admin,
    `CREATE FUNCTION sc_pace_gate_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF current_setting('application_name') IN ('sc-claim-a', 'sc-claim-b') THEN RAISE LOG 'sc-pace-entered-%', current_setting('application_name'); END IF; RETURN NEW; END $$; CREATE TRIGGER sc_pace_gate_marker BEFORE INSERT ON ${heads} FOR EACH ROW EXECUTE FUNCTION sc_pace_gate_marker()`,
  );
  const enteredA = yield* postgres.watchLog("sc-pace-entered-sc-claim-a");
  const enteredB = yield* postgres.watchLog("sc-pace-entered-sc-claim-b");
  yield* Kit.query(admin, "BEGIN");
  let raceOpen = true;
  yield* Effect.addFinalizer(() =>
    raceOpen ? Kit.query(admin, "ROLLBACK").pipe(Effect.orDie) : Effect.void,
  );
  yield* Kit.query(
    admin,
    `SELECT account_id AS id FROM ${heads} WHERE account_id = $1 FOR UPDATE`,
    [fixture.actor.accountId],
  );
  const racing = yield* Effect.all(
    [a.ledger.claim(fixture.envA, claimRequest), b.ledger.claim(fixture.envB, claimRequest)],
    { concurrency: "unbounded" },
  ).pipe(Effect.forkScoped);
  yield* Effect.all([enteredA.observed, enteredB.observed], { concurrency: "unbounded" });
  yield* Kit.query(admin, "COMMIT");
  raceOpen = false;
  const outcomes = yield* Fiber.join(racing);
  yield* Kit.query(admin, `DROP TRIGGER sc_pace_gate_marker ON ${heads}`);
  const winner = outcomes.find((outcome) => outcome._tag === "claimed");
  const paced = outcomes.find((outcome) => outcome._tag === "nothing-due");
  if (winner?._tag !== "claimed" || paced?._tag !== "nothing-due")
    throw new Error("Expected one claimed batch and one paced answer");
  const [start] = decodeIdentityRows(
    (yield* Kit.query(
      admin,
      `SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS id FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScRuns))} WHERE account_id = $1 AND run_id = $2`,
      [fixture.actor.accountId, winner.run.runId],
    )).rows,
  );
  NodeAssert.deepEqual(
    { outcomes: outcomes.map((outcome) => outcome._tag).sort(), nextDueAt: paced.nextDueAt },
    {
      outcomes: ["claimed", "nothing-due"],
      nextDueAt: DateTime.formatIso(DateTime.makeUnsafe(Date.parse(start.id) + 60_000)),
    },
    "[control:sc-pass-pace-race] two environments pass the early pace gate at once, and only one starts a batch",
  );
  const [first, second] = outcomes;
  if (first === undefined || second === undefined)
    throw new Error("Expected two concurrent claim outcomes");
  const original =
    first._tag === "claimed"
      ? { claim: first, owner: a, env: fixture.envA, next: b, nextEnv: fixture.envB }
      : second._tag === "claimed"
        ? { claim: second, owner: b, env: fixture.envB, next: a, nextEnv: fixture.envA }
        : undefined;
  if (original === undefined) throw new Error("Expected one actual claim owner");
  NodeAssert.deepEqual(original.claim.inputs, [{ sourceUnitId: source.sourceUnitId }]);
  yield* Kit.query(
    admin,
    `UPDATE ${Kit.quoteIdentifier(getTableName(Tables.relayScRuns))} SET lease_expires_at = TIMESTAMPTZ '1970-01-01 00:00:00+00', state = jsonb_set(state, '{leaseExpiresAt}', to_jsonb('1970-01-01T00:00:00.000Z'::text)), started_at = started_at - interval '1 day' WHERE account_id = $1 AND run_id = $2`,
    [fixture.actor.accountId, original.claim.run.runId],
  );
  const replacement = yield* original.next.ledger.claim(original.nextEnv, claimRequest);
  if (replacement._tag !== "claimed")
    throw new Error("Expected reassignment after relay-time expiry");
  NodeAssert.deepEqual(
    [replacement.run.runId, replacement.claimEpoch],
    [original.claim.run.runId, original.claim.claimEpoch + 1],
  );
  const result = (idempotencyKey: string, claimEpoch: typeof replacement.claimEpoch) =>
    decodePublication({
      idempotencyKey,
      batch: {
        _tag: "run-result",
        runId: replacement.run.runId,
        claimEpoch,
        candidates: [
          {
            _tag: "memory",
            scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
            claim: "Keep each project change small.",
            certainty: "clear",
            evidence: [{ sourceUnitId: source.sourceUnitId }],
            supersedes: null,
          },
        ],
        outcomes: [{ input: { sourceUnitId: source.sourceUnitId }, outcome: "processed" }],
      },
    });
  const stale = yield* original.owner.ledger.publish(
    original.env,
    result("claim-stale-result", original.claim.claimEpoch),
  );
  NodeAssert.deepEqual(stale.items, [
    { index: 0, result: { _tag: "rejected", reason: "stale-claim" } },
  ]);
  const current = yield* original.next.ledger.publish(
    original.nextEnv,
    result("claim-current-result", replacement.claimEpoch),
  );
  const [written] = current.items;
  if (written?.result._tag !== "published" || written.result.ref._tag !== "record")
    throw new Error("Expected the current claimant to publish one memory");
  const retry = yield* original.next.ledger.publish(
    original.nextEnv,
    result("claim-current-result", replacement.claimEpoch),
  );
  NodeAssert.deepEqual(
    { revision: retry.accountRevision, items: retry.items },
    { revision: current.accountRevision, items: current.items },
  );
  const records = yield* a.ledger.query(fixture.actor, {
    _tag: "records",
    sharedProjectId: fixture.sharedProjectId,
    kinds: ["memory"],
    after: null,
    limit: 100,
  });
  if (records._tag !== "records") throw new Error("Expected the published memory view");
  NodeAssert.deepEqual(
    records.records.map((record) => ({
      recordId: record.recordId,
      body: record.body,
      author: record.author,
    })),
    [
      {
        recordId: written.result.ref.recordId,
        body: {
          _tag: "memory",
          scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
          claim: "Keep each project change small.",
          basis: "owner-input",
          evidence: [{ sourceUnitId: source.sourceUnitId }],
        },
        author: {
          _tag: "routine",
          runId: replacement.run.runId,
          claimEpoch: replacement.claimEpoch,
        },
      },
    ],
  );
  const waiter = yield* Kit.makeLedgerSession(database, "sc-lease-waiter");
  const contender = yield* Kit.makeLedgerSession(database, "sc-lease-contender", "100ms");
  NodeAssert.equal((yield* waiter.ledger.claim(fixture.envA, claimRequest))._tag, "nothing-due");
  const later = yield* prepareSource(
    waiter.ledger,
    fixture,
    fixture.envA,
    "lease-wait-source",
    "Use the current lease after acquiring the account lock.",
  );
  yield* waiter.ledger.publish(
    fixture.envA,
    decodePublication({
      idempotencyKey: "lease-wait-source",
      batch: { _tag: "captured", items: [later] },
    }),
  );
  yield* control(waiter.ledger, fixture.actor, "lease-wait-run", {
    _tag: "request-run-now",
    purpose: "day-dream",
  });
  const waitingClaim = yield* waiter.ledger.claim(fixture.envA, claimRequest);
  if (waitingClaim._tag !== "claimed")
    throw new Error("Expected a current claim before the head wait");
  NodeAssert.deepEqual(waitingClaim.inputs, [{ sourceUnitId: later.sourceUnitId }]);
  const marker = "sc-lease-waiter-entered";
  yield* Kit.query(
    admin,
    `CREATE FUNCTION sc_lease_waiter_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF current_setting('application_name') = 'sc-lease-waiter' THEN RAISE LOG '${marker}'; END IF; RETURN NEW; END $$; CREATE TRIGGER sc_lease_waiter_marker BEFORE INSERT ON ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))} FOR EACH ROW EXECUTE FUNCTION sc_lease_waiter_marker()`,
  );
  yield* Kit.query(admin, "BEGIN");
  let maintenanceOpen = true;
  yield* Effect.addFinalizer(() =>
    maintenanceOpen ? Kit.query(admin, "ROLLBACK").pipe(Effect.orDie) : Effect.void,
  );
  const locked = yield* Kit.query(
    admin,
    `SELECT account_id AS id FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))} WHERE account_id = $1 FOR UPDATE`,
    [fixture.actor.accountId],
  );
  NodeAssert.deepEqual(decodeIdentityRows(locked.rows), [{ id: fixture.actor.accountId }]);
  const watch = yield* postgres.watchLog(marker);
  const waiting = yield* waiter.ledger
    .publish(
      fixture.envA,
      decodePublication({
        idempotencyKey: "lease-wait-result",
        batch: {
          _tag: "run-result",
          runId: waitingClaim.run.runId,
          claimEpoch: waitingClaim.claimEpoch,
          candidates: [
            {
              _tag: "memory",
              scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
              claim: "Use the current lease after acquiring the account lock.",
              certainty: "clear",
              evidence: [{ sourceUnitId: later.sourceUnitId }],
              supersedes: null,
            },
          ],
          outcomes: [{ input: { sourceUnitId: later.sourceUnitId }, outcome: "processed" }],
        },
      }),
    )
    .pipe(Effect.forkScoped);
  yield* Effect.raceFirst(
    watch.observed,
    Fiber.join(waiting).pipe(
      Effect.flatMap(() =>
        Effect.die(new Error("Lease writer returned while its account head was locked")),
      ),
    ),
  );
  const refused = yield* Effect.result(
    control(contender.ledger, fixture.actor, "lease-contending-control", {
      _tag: "set-storage-limit",
      limitBytes: 26214400,
    }),
  );
  if (Result.isSuccess(refused))
    throw new Error("The real contending account control did not wait for the head lock");
  NodeAssert.equal(isLockRefusal(refused.failure), true);
  const expired = yield* Kit.query(
    admin,
    `WITH expiry AS MATERIALIZED (SELECT clock_timestamp() AS deadline) UPDATE ${Kit.quoteIdentifier(getTableName(Tables.relayScRuns))} SET lease_expires_at = expiry.deadline, state = jsonb_set(state, '{leaseExpiresAt}', to_jsonb(to_char(expiry.deadline AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) FROM expiry WHERE account_id = $1 AND run_id = $2 RETURNING run_id AS id`,
    [fixture.actor.accountId, waitingClaim.run.runId],
  );
  NodeAssert.deepEqual(decodeIdentityRows(expired.rows), [{ id: waitingClaim.run.runId }]);
  yield* Kit.query(admin, "COMMIT");
  maintenanceOpen = false;
  const delayed = yield* Fiber.join(waiting);
  NodeAssert.deepEqual(
    delayed.items,
    [{ index: 0, result: { _tag: "rejected", reason: "stale-claim" } }],
    "[control:sc-claim-expiry-after-lock] rechecks the PostgreSQL clock after the head wait",
  );
  const afterWait = yield* waiter.ledger.query(fixture.actor, {
    _tag: "records",
    sharedProjectId: fixture.sharedProjectId,
    kinds: ["memory"],
    after: null,
    limit: 100,
  });
  if (afterWait._tag !== "records") throw new Error("Expected the current account memory view");
  NodeAssert.deepEqual(
    afterWait.records.map((record) => record.recordId),
    [written.result.ref.recordId],
  );
  const heldRun = yield* waiter.ledger.query(fixture.actor, {
    _tag: "run",
    runId: waitingClaim.run.runId,
  });
  if (heldRun._tag !== "run") throw new Error("Expected retained outcomes for the expired claim");
  NodeAssert.deepEqual(heldRun.run.inputOutcomes, []);
  yield* Kit.query(
    admin,
    `DROP TRIGGER sc_lease_waiter_marker ON ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))}`,
  );
});

const decodeSyncRows = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ environment_id: Schema.String, revision: Schema.Number })),
);

const runSynced = Effect.fn("SharedContextPostgres.syncCursorCommitOrder")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_synced");
  const free = yield* Kit.makeLedgerSession(database, "sc-synced-free");
  const heldSession = yield* Kit.makeLedgerSession(database, "sc-synced-held");
  const fixture = yield* seedAccount(free, "synced");
  const cursorAt = (view: BindingView) => ({
    epoch: view.epoch,
    revision: view.head,
    changeId: view.headChangeId,
  });
  const setCapture = (key: string, enabled: boolean) =>
    control(free.ledger, fixture.actor, key, {
      _tag: "set-capture",
      target: { _tag: "account" },
      enabled,
    });
  const first = cursorAt(yield* free.ledger.binding(fixture.envA, null));
  yield* setCapture("synced-pause", false);
  const second = cursorAt(yield* free.ledger.binding(fixture.envA, null));
  const admin = yield* Kit.makeAdminClient(database.connectionString);
  const marker = "sc-synced-held-inside-write";
  const syncTable = Kit.quoteIdentifier(getTableName(Tables.relayScEnvironmentSync));
  yield* Kit.query(
    admin,
    `CREATE FUNCTION sc_synced_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF current_setting('application_name') = 'sc-synced-held' THEN RAISE LOG '${marker}'; PERFORM pg_advisory_xact_lock(71002, 1); END IF; RETURN NEW; END $$; CREATE TRIGGER sc_synced_barrier BEFORE INSERT ON ${syncTable} FOR EACH ROW EXECUTE FUNCTION sc_synced_barrier()`,
  );
  const storedRevisions = Kit.query(
    admin,
    `SELECT environment_id, revision::double precision AS revision FROM ${syncTable} ORDER BY environment_id`,
  ).pipe(Effect.map((result) => decodeSyncRows(result.rows)));
  const raceHeldWrite = Effect.fn("SharedContextPostgres.raceHeldWrite")(function* <A>(
    heldCall: Effect.Effect<A, Ledger.LedgerError>,
    freeCall: Effect.Effect<unknown, Ledger.LedgerError | Kit.PostgresHarnessFailure>,
  ) {
    yield* Kit.query(admin, "SELECT pg_advisory_lock(71002, 1)");
    const watch = yield* postgres.watchLog(marker);
    const fiber = yield* heldCall.pipe(Effect.forkScoped);
    yield* Effect.raceFirst(
      watch.observed,
      Fiber.join(fiber).pipe(
        Effect.flatMap(() => Effect.die(new Error("The held call returned before its sync write"))),
      ),
    );
    yield* freeCall;
    yield* Kit.query(admin, "SELECT pg_advisory_unlock(71002, 1)");
    return yield* Fiber.join(fiber);
  });

  const lowerLast = yield* raceHeldWrite(
    heldSession.ledger.pull(fixture.envA, { cursor: first, limit: 100 }),
    free.ledger.pull(fixture.envA, { cursor: second, limit: 100 }),
  );
  const afterLowerLast = yield* storedRevisions;
  const higherLast = yield* raceHeldWrite(
    heldSession.ledger.pull(fixture.envB, { cursor: second, limit: 100 }),
    free.ledger.pull(fixture.envB, { cursor: first, limit: 100 }),
  );
  const afterHigherLast = yield* storedRevisions;
  const bindingView = yield* raceHeldWrite(
    heldSession.ledger.binding(fixture.envB, second),
    Effect.gen(function* () {
      yield* setCapture("synced-resume", true);
      const third = cursorAt(yield* free.ledger.binding(fixture.envB, null));
      return yield* free.ledger.binding(fixture.envB, third);
    }),
  );
  const afterBindingRace = yield* storedRevisions;
  NodeAssert.deepEqual(
    {
      lowerLast:
        lowerLast._tag === "changes"
          ? { through: lowerLast.through, refs: lowerLast.entries.map((entry) => entry.ref) }
          : lowerLast._tag,
      afterLowerLast,
      higherLast,
      afterHigherLast,
      bindingHead: bindingView.head,
      afterBindingRace,
    },
    {
      lowerLast: { through: second.revision, refs: [{ _tag: "controls" }] },
      afterLowerLast: [{ environment_id: fixture.envA.environmentId, revision: second.revision }],
      higherLast: {
        _tag: "changes",
        epoch: second.epoch,
        entries: [],
        through: second.revision,
        throughChangeId: second.changeId,
        head: second.revision,
        headChangeId: second.changeId,
      },
      afterHigherLast: [
        { environment_id: fixture.envA.environmentId, revision: second.revision },
        { environment_id: fixture.envB.environmentId, revision: first.revision },
      ],
      bindingHead: second.revision,
      afterBindingRace: [
        { environment_id: fixture.envA.environmentId, revision: second.revision },
        { environment_id: fixture.envB.environmentId, revision: second.revision + 1 },
      ],
    },
  );

  const head = cursorAt(yield* free.ledger.binding(fixture.envA, null));
  yield* Kit.query(admin, "BEGIN");
  yield* Kit.query(
    admin,
    `UPDATE ${syncTable} SET received_at = received_at WHERE environment_id = $1`,
    [fixture.envA.environmentId],
  );
  const lockWait = yield* postgres.watchLog("still waiting for");
  const heldRowPull = yield* free.ledger
    .pull(fixture.envA, { cursor: head, limit: 100 })
    .pipe(Effect.forkScoped);
  const returnedBeforeLockWait = yield* Effect.raceFirst(
    Fiber.join(heldRowPull).pipe(Effect.as(true)),
    lockWait.observed.pipe(Effect.as(false)),
  );
  yield* Kit.query(admin, "ROLLBACK");
  NodeAssert.deepEqual(
    {
      returnedBeforeLockWait,
      heldRowPull: yield* Fiber.join(heldRowPull),
      afterHeldRow: yield* storedRevisions,
    },
    {
      returnedBeforeLockWait: true,
      heldRowPull: {
        _tag: "changes",
        epoch: head.epoch,
        entries: [],
        through: head.revision,
        throughChangeId: head.changeId,
        head: head.revision,
        headChangeId: head.changeId,
      },
      afterHeldRow: afterBindingRace,
    },
  );
});

const held = (error: Ledger.LedgerError) =>
  isRecoveryHold(error) ? { kind: "held", reason: error.reason } : { kind: "other-error", error };
const heldSuccess = () => ({ kind: "unexpected-success" });

const runRestore = Effect.fn("SharedContextPostgres.restoreLineage")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_restore");
  const session = yield* Kit.makeLedgerSession(database, "sc-restore");
  const fixture = yield* seedAccount(session, "restore");
  const source = yield* prepareSource(
    session.ledger,
    fixture,
    fixture.envA,
    "restore-source",
    "Deleted history must not return after restore.",
  );
  const publication = decodePublication({
    idempotencyKey: "restore-source-publish",
    batch: { _tag: "captured", items: [source] },
  });
  const uploaded = yield* session.ledger.publish(fixture.envA, publication);
  NodeAssert.equal(uploaded.items[0]?.result._tag, "published");
  const beforeDeletion = yield* postgres.dump(database, "before-deletion");
  const scope = { _tag: "source-units", sourceUnitIds: [source.sourceUnitId] } as const;
  const preview = yield* session.ledger.query(fixture.actor, { _tag: "deletion-preview", scope });
  if (preview._tag !== "deletion-preview") throw new Error("Expected a real deletion preview");
  const deleted = yield* control(session.ledger, fixture.actor, "restore-delete", {
    _tag: "delete-scope",
    scope,
    previewDigest: preview.preview.digest,
  });
  NodeAssert.equal(deleted.outcome._tag, "deletion-accepted");
  const ref = { _tag: "source", sourceUnitId: source.sourceUnitId } as const;
  const removed = yield* session.ledger.hydrate(fixture.envA, {
    refs: [ref],
    sourceBodies: "bounded",
  });
  NodeAssert.deepEqual(removed.entities, [
    {
      changedAt: deleted.accountRevision,
      entity: { _tag: "tombstone", ref, changedAt: deleted.accountRevision },
    },
  ]);
  const overview = yield* session.ledger.query(fixture.actor, { _tag: "overview" });
  if (overview._tag !== "overview")
    throw new Error("Expected retained deletion and control evidence");
  const retained = yield* session.ledger.binding(fixture.envA, null);
  const cursor = {
    epoch: retained.epoch,
    revision: retained.head,
    changeId: retained.headChangeId,
  };
  NodeAssert.notEqual(cursor.changeId, null);
  const afterDeletion = yield* postgres.dump(database, "after-deletion");
  yield* postgres.restore(database, beforeDeletion);
  const newLineage = yield* control(session.ledger, fixture.actor, "restore-reused-revision", {
    _tag: "set-capture",
    target: { _tag: "account" },
    enabled: false,
  });
  NodeAssert.equal(newLineage.accountRevision, cursor.revision);
  const restoredHead = yield* session.ledger.binding(fixture.envA, null);
  NodeAssert.deepEqual([restoredHead.epoch, restoredHead.head], [cursor.epoch, cursor.revision]);
  NodeAssert.notEqual(restoredHead.headChangeId, cursor.changeId);
  const mismatch = yield* session.ledger
    .pull(fixture.envA, { cursor, limit: 100 })
    .pipe(Effect.match({ onFailure: held, onSuccess: heldSuccess }));
  NodeAssert.deepEqual(mismatch, { kind: "held", reason: "restore-epoch-unverified" });

  yield* postgres.restore(database, afterDeletion);
  const admin = yield* Kit.makeAdminClient(database.connectionString);
  yield* Kit.query(
    admin,
    `UPDATE ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))} SET epoch = $2, recovery_hold = 'deletion-state-unverified' WHERE account_id = $1`,
    [fixture.actor.accountId, cursor.epoch + 1],
  );
  const heldRead = yield* session.ledger
    .hydrate(fixture.envA, { refs: [ref], sourceBodies: "bounded" })
    .pipe(Effect.match({ onFailure: held, onSuccess: heldSuccess }));
  const heldWrite = yield* session.ledger
    .publish(fixture.envA, publication)
    .pipe(Effect.match({ onFailure: held, onSuccess: heldSuccess }));
  NodeAssert.deepEqual(
    [heldRead, heldWrite],
    [
      { kind: "held", reason: "deletion-state-unverified" },
      { kind: "held", reason: "deletion-state-unverified" },
    ],
  );
  const controls = yield* Kit.query(
    admin,
    `SELECT controls FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountControls))} WHERE account_id = $1`,
    [fixture.actor.accountId],
  );
  const [restoredControls] = controls.rows;
  if (restoredControls === undefined) throw new Error("Recovered controls are missing");
  NodeAssert.deepEqual(decodeControls(restoredControls.controls), overview.overview.controls);
  const deletions = yield* Kit.query(
    admin,
    `SELECT deletion_id, scope, state, changed_at::double precision AS changed_at FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScDeletions))} WHERE account_id = $1 ORDER BY deletion_id`,
    [fixture.actor.accountId],
  );
  NodeAssert.deepEqual(
    deletions.rows,
    overview.overview.deletions
      .map((deletion) => ({
        deletion_id: deletion.deletionId,
        scope: deletion.scope,
        state: deletion.state,
        changed_at: deletion.changedAt,
      }))
      .sort((a, b) => a.deletion_id.localeCompare(b.deletion_id)),
  );
  const released = yield* Kit.query(
    admin,
    `UPDATE ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))} SET recovery_hold = NULL WHERE account_id = $1 AND epoch = $2 AND recovery_hold = 'deletion-state-unverified' RETURNING epoch`,
    [fixture.actor.accountId, cursor.epoch + 1],
  );
  NodeAssert.deepEqual(released.rows, [{ epoch: cursor.epoch + 1 }]);
  const reset = yield* session.ledger.pull(fixture.envA, { cursor, limit: 100 });
  NodeAssert.deepEqual(reset, {
    _tag: "snapshot-required",
    epoch: cursor.epoch + 1,
    reason: "epoch-changed",
  });
  const snapshot = yield* session.ledger.snapshot(fixture.envA, { after: null, limit: 100 });
  NodeAssert.deepEqual(
    [snapshot.epoch, snapshot.revision, snapshot.changeId, snapshot.nextAfter],
    [cursor.epoch + 1, cursor.revision, cursor.changeId, null],
  );
  const safe = yield* session.ledger.hydrate(fixture.envA, {
    refs: [ref],
    sourceBodies: "bounded",
  });
  NodeAssert.deepEqual(safe.entities, [
    {
      changedAt: deleted.accountRevision,
      entity: { _tag: "tombstone", ref, changedAt: deleted.accountRevision },
    },
  ]);
});

const runRls = Effect.fn("SharedContextPostgres.affectedRoles")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_rls");
  const session = yield* Kit.makeLedgerSession(database, "sc-rls");
  const actor = yield* Ledger.controlActorFrom({
    userId: "pg-rls",
    token: "fixture-rls-user-session",
  });
  const receipt = yield* control(session.ledger, actor, "rls-enable", {
    _tag: "enable-shared-context",
    limitBytes: 26214400,
  });
  NodeAssert.equal(receipt.outcome._tag, "applied");
  const admin = yield* Kit.makeAdminClient(database.connectionString);
  yield* Kit.query(
    admin,
    `INSERT INTO ${Kit.quoteIdentifier(getTableName(Tables.relayScBatchReceipts))} (account_id, idempotency_key, request_digest, receipt, account_revision) VALUES ($1, $2, $3, $4::jsonb, 1)`,
    [
      actor.accountId,
      "pg-rls-batch-receipt",
      "a".repeat(64),
      encodeJson({
        actor: actor.accountId,
        accountRevision: 1,
        outcome: { _tag: "batch", items: [{ _tag: "applied", refs: [] }] },
      }),
    ],
  );
  const ownerRows = yield* Kit.query(
    admin,
    `SELECT count(*)::int AS count FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))} WHERE account_id = $1`,
    [actor.accountId],
  );
  NodeAssert.deepEqual(decodeCounts(ownerRows.rows), [{ count: 1 }]);
  const inventory = yield* Kit.query(
    admin,
    "SELECT c.relname AS table_name, c.relrowsecurity AS enabled FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'relay_sc_%' ORDER BY c.relname",
  );
  const tables = decodeTables(inventory.rows);
  NodeAssert.deepEqual(
    tables.map((table) => table.table_name),
    Object.values(Tables)
      .filter((value) => is(value, PgTable))
      .map(getTableName)
      .sort(),
  );
  NodeAssert.deepEqual(
    tables.filter((table) => !table.enabled),
    [],
  );
  const policies = yield* Kit.query(
    admin,
    "SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND tablename LIKE 'relay_sc_%' ORDER BY tablename, policyname",
  );
  NodeAssert.deepEqual(policies.rows, []);
  for (const table of tables)
    yield* Kit.query(
      admin,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${Kit.quoteIdentifier(table.table_name)} TO anon, authenticated`,
    );
  for (const role of ["anon", "authenticated"]) {
    yield* Kit.query(admin, "BEGIN");
    yield* Kit.query(admin, `SET LOCAL ROLE ${Kit.quoteIdentifier(role)}`);
    const reads = [];
    for (const table of tables) {
      const rows = yield* Kit.query(
        admin,
        `SELECT count(*)::int AS count FROM ${Kit.quoteIdentifier(table.table_name)}`,
      );
      reads.push({ table: table.table_name, rows: decodeCounts(rows.rows) });
    }
    NodeAssert.deepEqual(
      reads,
      tables.map((table) => ({ table: table.table_name, rows: [{ count: 0 }] })),
    );
    yield* Kit.query(admin, "SAVEPOINT rls_head_write");
    const writeDenied = yield* Kit.query(
      admin,
      `INSERT INTO ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))} (account_id, revision, epoch, log_floor, enabled_at, updated_at) VALUES ($1, 0, 1, 0, $2, $2)`,
      [`forged-${role}`, "2026-01-01T00:00:00.000Z"],
    ).pipe(
      Effect.match({
        onFailure: (error) => isAuthorizationFailure(error.cause),
        onSuccess: () => false,
      }),
    );
    yield* Kit.query(admin, "ROLLBACK TO SAVEPOINT rls_head_write");
    const batchWriteDenied = yield* Kit.query(
      admin,
      `INSERT INTO ${Kit.quoteIdentifier(getTableName(Tables.relayScBatchReceipts))} (account_id, idempotency_key, request_digest, receipt, account_revision) VALUES ($1, $2, $3, $4::jsonb, 1)`,
      [
        actor.accountId,
        `forged-batch-${role}`,
        "b".repeat(64),
        encodeJson({
          actor: actor.accountId,
          accountRevision: 1,
          outcome: { _tag: "batch", items: [{ _tag: "applied", refs: [] }] },
        }),
      ],
    ).pipe(
      Effect.match({
        onFailure: (error) => isAuthorizationFailure(error.cause),
        onSuccess: () => false,
      }),
    );
    yield* Kit.query(admin, "ROLLBACK");
    NodeAssert.equal(writeDenied, true, `${role} must not write shared account heads`);
    NodeAssert.equal(batchWriteDenied, true, `${role} must not write shared batch receipts`);
  }
  const after = yield* Kit.query(
    admin,
    `SELECT count(*)::int AS count FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))}`,
  );
  NodeAssert.deepEqual(decodeCounts(after.rows), [{ count: 1 }]);
  const afterBatch = yield* Kit.query(
    admin,
    `SELECT count(*)::int AS count FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScBatchReceipts))}`,
  );
  NodeAssert.deepEqual(decodeCounts(afterBatch.rows), [{ count: 1 }]);
});

interface ExplainPlanNode {
  readonly "Node Type": string;
  readonly "Index Name"?: string;
  readonly "Actual Rows"?: number;
  readonly "Actual Loops"?: number;
  readonly "Rows Removed by Filter"?: number;
  readonly "Rows Removed by Index Recheck"?: number;
  readonly "Shared Hit Blocks"?: number;
  readonly "Shared Read Blocks"?: number;
  readonly Plans?: ReadonlyArray<ExplainPlanNode>;
}

const walkPlan = (node: ExplainPlanNode, visit: (current: ExplainPlanNode) => void): void => {
  visit(node);
  for (const child of node.Plans ?? []) walkPlan(child, visit);
};

type AdminClient = Effect.Success<ReturnType<typeof Kit.makeAdminClient>>;

const explainPlan = Effect.fn("SharedContextPostgres.explainPlan")(function* (
  admin: AdminClient,
  sqlText: string,
  params: ReadonlyArray<unknown>,
) {
  const res = yield* Kit.query(admin, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sqlText}`, params);
  const root = (
    res.rows[0] as {
      readonly "QUERY PLAN": ReadonlyArray<{
        readonly Plan: ExplainPlanNode;
        readonly "Execution Time": number;
      }>;
    }
  )["QUERY PLAN"][0];
  if (root === undefined) throw new Error("Missing EXPLAIN plan root");
  const indexNames: string[] = [];
  let seqScans = 0;
  let removedByFilter = 0;
  let removedByRecheck = 0;
  let totalRows = 0;
  walkPlan(root.Plan, (node) => {
    if (node["Node Type"] === "Seq Scan") seqScans += 1;
    if (node["Index Name"] !== undefined) indexNames.push(node["Index Name"]);
    removedByFilter += (node["Rows Removed by Filter"] ?? 0) * (node["Actual Loops"] ?? 1);
    removedByRecheck += (node["Rows Removed by Index Recheck"] ?? 0) * (node["Actual Loops"] ?? 1);
    if (node["Node Type"].includes("Scan")) {
      totalRows += (node["Actual Rows"] ?? 0) * (node["Actual Loops"] ?? 1);
    }
  });
  return {
    root: root.Plan,
    executionTimeMs: root["Execution Time"],
    actualRows: root.Plan["Actual Rows"] ?? 0,
    sharedHit: root.Plan["Shared Hit Blocks"] ?? 0,
    sharedRead: root.Plan["Shared Read Blocks"] ?? 0,
    indexNames,
    seqScans,
    removedByFilter,
    removedByRecheck,
    totalScannedRows: totalRows,
  };
});

const runOverviewCoherence = Effect.fn("SharedContextPostgres.overviewCoherence")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_overview_coherence");
  const writer = yield* Kit.makeLedgerSession(database, "sc-overview-writer");
  const fixture = yield* seedAccount(writer, "coherence");

  const manifest = yield* prepareSource(
    writer.ledger,
    fixture,
    fixture.envA,
    "coherence-source-1",
    "Coherence control captured source.",
  );
  yield* writer.ledger.publish(
    fixture.envA,
    decodePublication({
      idempotencyKey: "coherence-pub-1",
      batch: { _tag: "captured", items: [manifest] },
    }),
  );
  yield* writer.ledger.publish(
    fixture.envA,
    decodePublication({
      idempotencyKey: "coherence-propose-1",
      batch: {
        _tag: "propose-control",
        proposer: { _tag: "thread-agent", threadId: "coherence-t1", driver: "codex" },
        localProjectId: fixture.localProjectId,
        command: {
          _tag: "correct-memory",
          scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
          statement: "Coherence control correction proposal.",
          supersedes: null,
        },
      },
    }),
  );
  const beforeOverview = yield* writer.ledger.query(fixture.actor, {
    _tag: "overview",
    summary: true,
  });
  if (beforeOverview._tag !== "overview") throw new Error("Expected initial overview");
  const pendingReq = beforeOverview.overview.pendingRequests[0];
  if (pendingReq === undefined) throw new Error("Expected pending request");
  const beforeBinding = yield* writer.ledger.binding(fixture.envA, null);

  const statementLog = yield* Ref.make<Array<string>>([]);
  const pausedAfterCore = yield* Deferred.make<void>();
  const resumeReader = yield* Deferred.make<void>();
  const pauseEnabled = yield* Ref.make(true);

  const reader = yield* Kit.makeLedgerSession(
    database,
    "sc-overview-reader",
    undefined,
    (sqlText) =>
      Effect.gen(function* () {
        yield* Ref.update(statementLog, (items) => [...items, sqlText]);
        const shouldPause = yield* Ref.get(pauseEnabled);
        if (shouldPause && sqlText.includes("head_row AS")) {
          yield* Ref.set(pauseEnabled, false);
          yield* Deferred.succeed(pausedAfterCore, undefined);
          yield* Deferred.await(resumeReader);
        }
      }),
  );

  const readerFiber = yield* Effect.forkScoped(
    reader.ledger.query(fixture.actor, { _tag: "overview", summary: true }),
  );
  yield* Deferred.await(pausedAfterCore);

  // Interleave mutations across pending request, shared project, env sync, and run/pass while reader is mid-transaction.
  const decided = yield* control(writer.ledger, fixture.actor, "coherence-decide", {
    _tag: "decide-control-request",
    requestId: pendingReq.requestId,
    decision: "reject",
  });
  NodeAssert.equal(decided.outcome._tag, "applied");
  const secondProject = yield* control(writer.ledger, fixture.actor, "coherence-proj-2", {
    _tag: "create-shared-project",
    name: "Interleaved Project",
  });
  NodeAssert.equal(secondProject.outcome._tag, "applied");
  yield* control(writer.ledger, fixture.actor, "coherence-routine-on", {
    _tag: "set-routine",
    enabled: true,
    schedule: { localTime: "00:00", timeZone: "UTC" },
  });
  const runJoined = yield* control(writer.ledger, fixture.actor, "coherence-run-now", {
    _tag: "request-run-now",
    purpose: "day-dream",
  });
  NodeAssert.equal(runJoined.outcome._tag, "run-joined");
  const claimed = yield* writer.ledger.claim(
    fixture.envA,
    decodeClaim({ purpose: "day-dream", claimGate: true }),
  );
  NodeAssert.equal(claimed._tag, "claimed");
  const afterBinding = yield* writer.ledger.binding(fixture.envA, null);
  yield* writer.ledger.binding(fixture.envA, {
    epoch: afterBinding.epoch,
    revision: afterBinding.head,
    changeId: afterBinding.headChangeId,
  });

  yield* Deferred.succeed(resumeReader, undefined);
  const coherent = yield* Fiber.join(readerFiber);
  if (coherent._tag !== "overview") throw new Error("Expected coherent overview");

  const statements = yield* Ref.get(statementLog);
  const isolationStatements = statements.filter((s) =>
    s.startsWith("SET TRANSACTION ISOLATION LEVEL"),
  );
  const readStatements = statements.filter((s) => !s.startsWith("SET TRANSACTION ISOLATION LEVEL"));
  NodeAssert.equal(isolationStatements.length, 1, "Expected 1 REPEATABLE READ setup statement");
  NodeAssert.ok(
    readStatements.length <= 4,
    `Expected <= 4 overview read statements, saw ${readStatements.length}`,
  );

  // Coherent snapshot MUST match pre-mutation state across all statements (no mixed runs/passes with old head).
  NodeAssert.equal(coherent.overview.revision, beforeOverview.overview.revision);
  NodeAssert.equal(coherent.overview.pendingRequests.length, 1);
  NodeAssert.equal(coherent.overview.sharedProjects.length, 1);
  NodeAssert.equal(coherent.overview.runs.length, 0);
  NodeAssert.equal(coherent.overview.passes?.length ?? 0, 0);
  const coherentEnvA = coherent.overview.environments.find(
    (e) => e.environmentId === fixture.envA.environmentId,
  );
  NodeAssert.equal(coherentEnvA?.sync, undefined);
  NodeAssert.ok(afterBinding.head > beforeBinding.head);

  // Subsequent overview (now with due nightly routine) sees all post-mutation state together within <= 4 statements.
  yield* Ref.set(statementLog, []);
  const fresh = yield* reader.ledger.query(fixture.actor, { _tag: "overview", summary: true });
  if (fresh._tag !== "overview") throw new Error("Expected post-mutation overview");
  const freshStatements = (yield* Ref.get(statementLog)).filter(
    (s) => !s.startsWith("SET TRANSACTION ISOLATION LEVEL"),
  );
  NodeAssert.ok(
    freshStatements.length <= 4,
    `Expected <= 4 overview read statements with routine enabled, saw ${freshStatements.length}`,
  );
  NodeAssert.equal(fresh.overview.pendingRequests.length, 0);
  NodeAssert.equal(fresh.overview.sharedProjects.length, 2);
  NodeAssert.equal(fresh.overview.runs.length, 1);
  NodeAssert.equal(fresh.overview.passes?.length ?? 0, 1);
  const freshEnvA = fresh.overview.environments.find(
    (e) => e.environmentId === fixture.envA.environmentId,
  );
  NodeAssert.equal(freshEnvA?.sync?.revision, afterBinding.head);
  yield* Console.log(
    `  overview-coherence: isolation=${isolationStatements.length}, reads(idle)=${readStatements.length}, reads(active)=${freshStatements.length}`,
  );
});

const runCopyFanout = Effect.fn("SharedContextPostgres.copyFanout")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_copy_fanout");
  const session = yield* Kit.makeLedgerSession(database, "sc-copy-fanout");
  const fixture = yield* seedAccount(session, "fanout");
  const admin = yield* Kit.makeAdminClient(database.connectionString);

  const targetUnitId = "fanout-target-unit";
  const targetRecordId = "fanout-target-record";
  const targetManifest = yield* prepareSource(
    session.ledger,
    fixture,
    fixture.envA,
    targetUnitId,
    "Target source for copy fanout control.",
  );
  yield* session.ledger.publish(
    fixture.envA,
    decodePublication({
      idempotencyKey: "fanout-pub-target",
      batch: { _tag: "captured", items: [targetManifest] },
    }),
  );

  // Seed 1 local copy-by-unit, 1 local copy-by-record, 1 local suppression, 1 local deletion.
  const baseManifestJson = encodeJson(targetManifest);
  const baseOriginJson = encodeJson(targetManifest.origin);
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_sources (account_id, source_unit_id, shared_project_id, stream_key, range_first, range_last, origin, manifest, state, byte_length, published_at)
     VALUES
       ($1, 'local-copy-unit', $2, 'st-lcu', 0, 0, $3::jsonb, jsonb_set($4::jsonb, '{copiedSources}', jsonb_build_array(jsonb_build_object('sourceUnitId', $5::text))), 'published', 32, 1),
       ($1, 'local-copy-rec', $2, 'st-lcr', 0, 0, $3::jsonb, jsonb_set($4::jsonb, '{copiedFrom}', jsonb_build_array(jsonb_build_object('recordId', $6::text, 'revision', 1))), 'published', 32, 1)`,
    [
      fixture.actor.accountId,
      fixture.sharedProjectId,
      baseOriginJson,
      baseManifestJson,
      targetUnitId,
      targetRecordId,
    ],
  );
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_suppressions (account_id, suppression_id, record_id, record_revision, unit_ids, claim_fingerprint, state, changed_at)
     VALUES ($1, 'local-sup-1', $2, 1, jsonb_build_array($3::text), $4, 'active', 1)`,
    [fixture.actor.accountId, targetRecordId, targetUnitId, "a".repeat(64)],
  );
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_deletions (account_id, deletion_id, scope, state, changed_at)
     VALUES ($1, 'local-del-1', jsonb_build_object('_tag', 'source-units', 'sourceUnitIds', jsonb_build_array($2::text)), 'active-store-removed', 1)`,
    [fixture.actor.accountId, targetUnitId],
  );

  const seedForeign = Effect.fn("SharedContextPostgres.seedForeignCopies")(function* (
    start: number,
    count: number,
  ) {
    yield* Kit.query(
      admin,
      `INSERT INTO relay_sc_account_heads (account_id, revision, epoch, log_floor, enabled_at, updated_at)
       SELECT 'foreign-acct-' || g, 1, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
       FROM generate_series($1::int, $2::int) AS g
       ON CONFLICT DO NOTHING`,
      [start, start + count - 1],
    );
    yield* Kit.query(
      admin,
      `INSERT INTO relay_sc_sources (account_id, source_unit_id, shared_project_id, stream_key, range_first, range_last, origin, manifest, state, byte_length, published_at)
       SELECT
         'foreign-acct-' || g,
         'foreign-src-' || g,
         'foreign-proj',
         'foreign-st-' || g,
         0, 0,
         $3::jsonb,
         jsonb_set(
           jsonb_set($4::jsonb, '{copiedSources}', jsonb_build_array(jsonb_build_object('sourceUnitId', $5::text))),
           '{copiedFrom}', jsonb_build_array(jsonb_build_object('recordId', $6::text, 'revision', 1))
         ),
         'published', 32, 1
       FROM generate_series($1::int, $2::int) AS g`,
      [start, start + count - 1, baseOriginJson, baseManifestJson, targetUnitId, targetRecordId],
    );
    yield* Kit.query(
      admin,
      `INSERT INTO relay_sc_suppressions (account_id, suppression_id, record_id, record_revision, unit_ids, claim_fingerprint, state, changed_at)
       SELECT
         'foreign-acct-' || g,
         'foreign-sup-' || g,
         $3, 1,
         jsonb_build_array($4::text),
         repeat('b', 64), 'active', 1
       FROM generate_series($1::int, $2::int) AS g`,
      [start, start + count - 1, targetRecordId, targetUnitId],
    );
    yield* Kit.query(
      admin,
      `INSERT INTO relay_sc_deletions (account_id, deletion_id, scope, state, changed_at)
       SELECT
         'foreign-acct-' || g,
         'foreign-del-' || g,
         jsonb_build_object('_tag', 'source-units', 'sourceUnitIds', jsonb_build_array($3::text)),
         'active-store-removed', 1
       FROM generate_series($1::int, $2::int) AS g`,
      [start, start + count - 1, targetUnitId],
    );
  });

  const scopedUnitKey = `${fixture.actor.accountId}\u001f${targetUnitId}`;
  const scopedRecKey = `${fixture.actor.accountId}\u001f${targetRecordId}`;
  const measureAll = Effect.fn("SharedContextPostgres.measureFanout")(function* () {
    const copiedUnits = yield* explainPlan(
      admin,
      `SELECT source_unit_id FROM relay_sc_sources
       WHERE manifest ? 'copiedSources'
         AND sc_account_json_keys(account_id, manifest->'copiedSources', 'sourceUnitId') && ARRAY[$1::text]
         AND account_id || '' = $2`,
      [scopedUnitKey, fixture.actor.accountId],
    );
    const copiedRecs = yield* explainPlan(
      admin,
      `SELECT source_unit_id FROM relay_sc_sources
       WHERE manifest ? 'copiedFrom'
         AND sc_account_json_keys(account_id, manifest->'copiedFrom', 'recordId') && ARRAY[$1::text]
         AND account_id || '' = $2`,
      [scopedRecKey, fixture.actor.accountId],
    );
    const supUnits = yield* explainPlan(
      admin,
      `SELECT suppression_id FROM relay_sc_suppressions
       WHERE state = 'active'
         AND sc_account_json_keys(account_id, unit_ids, NULL) && ARRAY[$1::text]
         AND account_id || '' = $2`,
      [scopedUnitKey, fixture.actor.accountId],
    );
    const delUnits = yield* explainPlan(
      admin,
      `SELECT deletion_id FROM relay_sc_deletions
       WHERE scope->>'_tag' = 'source-units'
         AND sc_account_json_keys(account_id, scope->'sourceUnitIds', NULL) && ARRAY[$1::text]
         AND account_id || '' = $2`,
      [scopedUnitKey, fixture.actor.accountId],
    );
    return { copiedUnits, copiedRecs, supUnits, delUnits };
  });

  yield* seedForeign(1, 50);
  yield* Kit.query(admin, "ANALYZE relay_sc_sources, relay_sc_suppressions, relay_sc_deletions");
  const at50 = yield* measureAll();

  // Grow foreign rows 100x to 5,000 WITHOUT VACUUM to prove fastupdate=off prevents pending-list fanout.
  yield* seedForeign(51, 4950);
  const at5000 = yield* measureAll();

  for (const [label, expectedIndex, small, large] of [
    ["copiedUnits", "idx_relay_sc_sources_copied_units", at50.copiedUnits, at5000.copiedUnits],
    ["copiedRecs", "idx_relay_sc_sources_copied_records", at50.copiedRecs, at5000.copiedRecs],
    ["supUnits", "idx_relay_sc_suppressions_account_units", at50.supUnits, at5000.supUnits],
    ["delUnits", "idx_relay_sc_deletions_source_units", at50.delUnits, at5000.delUnits],
  ] as const) {
    NodeAssert.ok(
      large.indexNames.includes(expectedIndex),
      `${label}: expected index ${expectedIndex}, got ${large.indexNames.join(", ")}`,
    );
    NodeAssert.equal(large.actualRows, 1, `${label}: expected 1 local row`);
    NodeAssert.equal(large.removedByFilter, 0, `${label}: expected 0 filtered foreign rows`);
    NodeAssert.equal(large.removedByRecheck, 0, `${label}: expected 0 rechecked rows`);
    const smallBuffers = small.sharedHit + small.sharedRead;
    const largeBuffers = large.sharedHit + large.sharedRead;
    NodeAssert.ok(
      largeBuffers <= smallBuffers + 2,
      `${label}: buffers grew beyond O(log N) B-tree height (${smallBuffers} at 50 vs ${largeBuffers} at 5000)`,
    );
  }
  yield* Console.log(
    `  copy-fanout (50 vs 5000 foreign, no VACUUM): copiedUnits=${at50.copiedUnits.sharedHit}/${at5000.copiedUnits.sharedHit} hit, supUnits=${at50.supUnits.sharedHit}/${at5000.supUnits.sharedHit} hit, delUnits=${at50.delUnits.sharedHit}/${at5000.delUnits.sharedHit} hit`,
  );
});

const runTopicOverflow = Effect.fn("SharedContextPostgres.topicOverflow")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_topic_overflow");
  const session = yield* Kit.makeLedgerSession(database, "sc-topic-overflow");
  const fixture = yield* seedAccount(session, "topic");
  const admin = yield* Kit.makeAdminClient(database.connectionString);

  const seedManifest = yield* prepareSource(
    session.ledger,
    fixture,
    fixture.envA,
    "topic-seed-src",
    "Seed source for Topic overflow control.",
  );
  const baseOrigin =
    seedManifest.origin._tag === "capture"
      ? seedManifest.origin
      : (() => {
          throw new Error("Expected capture origin");
        })();

  // 50 Topics (46 normal + 511B, 512B, 513B BMP+supplementary + 514B snapshot-wins), 10 sources each = 500 sources.
  const id511 = `${"t".repeat(504)}\u{1F680}\uE000`;
  const id512 = `${"t".repeat(505)}\u{1F680}\uE000`;
  const id513 = `${"t".repeat(506)}\u{1F680}\uE000`;
  const idOverWins = `${"u".repeat(510)}\u{1F680}`;
  const topicIds = [
    ...Array.from({ length: 46 }, (_, i) => `topic-${String(i).padStart(2, "0")}`),
    id511,
    id512,
    id513,
    idOverWins,
  ];
  NodeAssert.equal(topicIds.length, 50);

  const sourceValues: Array<Record<string, unknown>> = [];
  for (let t = 0; t < topicIds.length; t += 1) {
    const scopeId = topicIds[t]!;
    for (let s = 0; s < 10; s += 1) {
      const unitId = `topic-src-${t}-${s}`;
      const streamKey = `topic-st-${t}-${s}`;
      const threadId = `topic-th-${t}-${s}`;
      const origin = { ...baseOrigin, threadId };
      const manifest = {
        ...seedManifest,
        sourceUnitId: unitId,
        streamKey,
        origin,
        workScopeId: scopeId,
        workScope: {
          workScopeId: scopeId,
          sharedProjectId: fixture.sharedProjectId,
          environmentId: fixture.envA.environmentId,
          threadId,
          branch: "main",
          label: `Topic ${t}`,
        },
      };
      sourceValues.push({
        accountId: fixture.actor.accountId,
        sourceUnitId: unitId,
        sharedProjectId: fixture.sharedProjectId,
        streamKey,
        rangeFirst: 0,
        rangeLast: 0,
        origin,
        manifest,
        state: "published",
        byteLength: seedManifest.byteLength,
        publishedAt: t * 10 + s + 1,
      });
    }
  }
  // Add 200 unrelated-project sources and 200 foreign-account sources.
  for (let n = 0; n < 200; n += 1) {
    const wid = n % 4 === 0 ? `${"z".repeat(520)}-${n}` : `other-topic-${n}`;
    const origin = { ...baseOrigin, threadId: `other-th-${n}` };
    const manifest = {
      ...seedManifest,
      sourceUnitId: `other-proj-src-${n}`,
      sharedProjectId: "other-shared-project",
      streamKey: `other-st-${n}`,
      origin,
      workScopeId: wid,
      workScope: {
        workScopeId: wid,
        sharedProjectId: "other-shared-project",
        environmentId: fixture.envA.environmentId,
        threadId: `other-th-${n}`,
        branch: "main",
        label: `Other ${n}`,
      },
    };
    sourceValues.push(
      {
        accountId: fixture.actor.accountId,
        sourceUnitId: `other-proj-src-${n}`,
        sharedProjectId: "other-shared-project",
        streamKey: `other-st-${n}`,
        rangeFirst: 0,
        rangeLast: 0,
        origin,
        manifest,
        state: "published",
        byteLength: seedManifest.byteLength,
        publishedAt: n + 1,
      },
      {
        accountId: "foreign-topic-acct",
        sourceUnitId: `foreign-topic-src-${n}`,
        sharedProjectId: fixture.sharedProjectId,
        streamKey: `foreign-st-${n}`,
        rangeFirst: 0,
        rangeLast: 0,
        origin,
        manifest,
        state: "published",
        byteLength: seedManifest.byteLength,
        publishedAt: n + 1,
      },
    );
  }
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_account_heads (account_id, revision, epoch, log_floor, enabled_at, updated_at)
     VALUES ('foreign-topic-acct', 1, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
     ON CONFLICT DO NOTHING`,
  );
  for (const row of sourceValues) {
    yield* Kit.query(
      admin,
      `INSERT INTO relay_sc_sources (account_id, source_unit_id, shared_project_id, stream_key, range_first, range_last, origin, manifest, state, byte_length, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)`,
      [
        row.accountId,
        row.sourceUnitId,
        row.sharedProjectId,
        row.streamKey,
        row.rangeFirst,
        row.rangeLast,
        encodeJson(row.origin),
        encodeJson(row.manifest),
        row.state,
        row.byteLength,
        row.publishedAt,
      ],
    );
  }
  // Oversized covered snapshot beats source candidate for idOverWins.
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_records (account_id, record_id, kind, revision, shared_project_id, body, author, state, changed_at)
     VALUES ($1, 'over-snap-1', 'working-snapshot', 1, $2, $3::jsonb, $4::jsonb, 'active', 10)`,
    [
      fixture.actor.accountId,
      fixture.sharedProjectId,
      encodeJson({
        _tag: "working-snapshot",
        workScope: {
          workScopeId: idOverWins,
          sharedProjectId: fixture.sharedProjectId,
          environmentId: fixture.envA.environmentId,
          threadId: "snap-th",
          branch: "feat/over",
          label: "Snapshot Wins",
        },
        summary: "Snapshot wins over source",
        covers: [{ streamKey: "topic-st-49-0", throughUnit: 0 }],
        gaps: [],
        acceptedPlan: null,
      }),
      encodeJson({ _tag: "routine", runId: "seed-run", claimEpoch: 1 }),
    ],
  );
  // Seed 500 tied suppressions and 250 records for B-tree seek verification on snapshot & suppressions.
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_suppressions (account_id, suppression_id, record_id, record_revision, unit_ids, claim_fingerprint, state, changed_at)
     SELECT $1, 'tied-sup-' || lpad(g::text, 4, '0'), 'rec-' || g, 1, '[]'::jsonb, repeat('c', 64), 'active', 10
     FROM generate_series(1, 500) AS g`,
    [fixture.actor.accountId],
  );
  yield* Kit.query(admin, `ANALYZE relay_sc_sources, relay_sc_records, relay_sc_suppressions`);

  // Measure PG17 scanned rows for the recursive skip-scan + overflow queries (D29 <= 1,000 rows).
  const skipSourcesPlan = yield* explainPlan(
    admin,
    `WITH RECURSIVE next_scope AS (
       (
         SELECT sc_utf16_key(manifest->'workScope'->>'workScopeId') AS k, source_unit_id
         FROM relay_sc_sources
         WHERE account_id = $1 AND shared_project_id = $2
           AND state = 'published' AND origin->>'_tag' = 'capture'
           AND manifest ? 'workScope'
           AND manifest->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')
           AND COALESCE(manifest->'copiedFrom','[]'::jsonb) = '[]'::jsonb
           AND COALESCE(manifest->'copiedSources','[]'::jsonb) = '[]'::jsonb
           AND octet_length(manifest->'workScope'->>'workScopeId') <= 512
         ORDER BY sc_utf16_key(manifest->'workScope'->>'workScopeId') ASC, published_at DESC, source_unit_id ASC
         LIMIT 1
       )
       UNION ALL
       SELECT s.k, s.source_unit_id
       FROM next_scope prev
       CROSS JOIN LATERAL (
         SELECT sc_utf16_key(manifest->'workScope'->>'workScopeId') AS k, source_unit_id
         FROM relay_sc_sources
         WHERE account_id = $1 AND shared_project_id = $2
           AND state = 'published' AND origin->>'_tag' = 'capture'
           AND manifest ? 'workScope'
           AND manifest->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')
           AND COALESCE(manifest->'copiedFrom','[]'::jsonb) = '[]'::jsonb
           AND COALESCE(manifest->'copiedSources','[]'::jsonb) = '[]'::jsonb
           AND octet_length(manifest->'workScope'->>'workScopeId') <= 512
           AND sc_utf16_key(manifest->'workScope'->>'workScopeId') > prev.k
         ORDER BY sc_utf16_key(manifest->'workScope'->>'workScopeId') ASC, published_at DESC, source_unit_id ASC
         LIMIT 1
       ) AS s
     )
     SELECT source_unit_id FROM next_scope LIMIT 51`,
    [fixture.actor.accountId, fixture.sharedProjectId],
  );
  const overflowSourcesPlan = yield* explainPlan(
    admin,
    `SELECT source_unit_id FROM relay_sc_sources
     WHERE account_id = $1 AND shared_project_id = $2
       AND state = 'published' AND origin->>'_tag' = 'capture'
       AND manifest ? 'workScope'
       AND manifest->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')
       AND COALESCE(manifest->'copiedFrom','[]'::jsonb) = '[]'::jsonb
       AND COALESCE(manifest->'copiedSources','[]'::jsonb) = '[]'::jsonb
       AND octet_length(manifest->'workScope'->>'workScopeId') > 512
     ORDER BY published_at DESC, source_unit_id ASC`,
    [fixture.actor.accountId, fixture.sharedProjectId],
  );
  NodeAssert.ok(
    skipSourcesPlan.indexNames.includes("idx_relay_sc_sources_topic"),
    `Expected idx_relay_sc_sources_topic, got ${skipSourcesPlan.indexNames.join(", ")}`,
  );
  NodeAssert.ok(
    overflowSourcesPlan.indexNames.includes("idx_relay_sc_sources_topic_overflow"),
    `Expected idx_relay_sc_sources_topic_overflow, got ${overflowSourcesPlan.indexNames.join(", ")}`,
  );
  const totalTopicRows = skipSourcesPlan.totalScannedRows + overflowSourcesPlan.totalScannedRows;
  NodeAssert.ok(
    totalTopicRows <= 1000,
    `D29 row budget exceeded: scanned ${totalTopicRows} rows (limit 1,000)`,
  );

  // Warm once, then measure actual 50-Topic page end-to-end latency on PG17 (D29 <= 50 ms).
  const overview = yield* session.ledger.query(fixture.actor, { _tag: "overview", summary: true });
  if (overview._tag !== "overview") throw new Error("Expected overview");
  const link = overview.overview.links.find(
    (item) =>
      item.environmentId === fixture.envA.environmentId &&
      item.localProjectId === fixture.localProjectId,
  );
  if (link === undefined) throw new Error("Expected active link");
  const pageQuery = {
    _tag: "work-scopes" as const,
    environmentId: fixture.envA.environmentId,
    localProjectId: fixture.localProjectId,
    expectedGeneration: link.generation,
    after: null,
    limit: 50,
  };
  const warmup = yield* session.ledger.query(fixture.actor, pageQuery);
  if (warmup._tag !== "work-scopes") throw new Error("Expected work-scopes warmup");
  const startedMs = performance.now();
  const measured = yield* session.ledger.query(fixture.actor, pageQuery);
  const elapsedMs = performance.now() - startedMs;
  if (measured._tag !== "work-scopes") throw new Error("Expected work-scopes result");

  const expectedOrder = [...topicIds].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  NodeAssert.deepEqual(
    measured.scopes.map((s) => s.workScopeId),
    expectedOrder,
  );
  NodeAssert.equal(
    measured.scopes.find((s) => s.workScopeId === idOverWins)?.label,
    "Snapshot Wins",
  );
  NodeAssert.ok(
    elapsedMs <= 50,
    `D29 latency budget exceeded: ${elapsedMs.toFixed(2)} ms (limit 50 ms)`,
  );

  // Verify exact B-tree index seeks (no Seq Scan, no Filter) on cursor-based snapshotPage and tied suppressions page 2.
  const snapCursorPlan = yield* explainPlan(
    admin,
    `SELECT source_unit_id FROM relay_sc_sources
     WHERE account_id = $1 AND state <> 'staging'
       AND sc_json_id_key(source_unit_id) > sc_json_id_key('topic-src-25-0')
     ORDER BY sc_json_id_key(source_unit_id) ASC
     LIMIT 101`,
    [fixture.actor.accountId],
  );
  NodeAssert.ok(
    snapCursorPlan.indexNames.includes("idx_relay_sc_snap_sources"),
    `Expected idx_relay_sc_snap_sources, got ${snapCursorPlan.indexNames.join(", ")}`,
  );
  NodeAssert.equal(snapCursorPlan.seqScans, 0);
  NodeAssert.equal(snapCursorPlan.removedByFilter, 0);

  const supTiedPlan = yield* explainPlan(
    admin,
    `SELECT * FROM (
       (
         SELECT suppression_id, changed_at
         FROM relay_sc_suppressions
         WHERE account_id = $1 AND changed_at = 10 AND suppression_id > 'tied-sup-0250'
         ORDER BY suppression_id ASC
         LIMIT 51
       )
       UNION ALL
       (
         SELECT suppression_id, changed_at
         FROM relay_sc_suppressions
         WHERE account_id = $1 AND changed_at < 10
         ORDER BY changed_at DESC, suppression_id ASC
         LIMIT 51
       )
     ) AS page
     ORDER BY changed_at DESC, suppression_id ASC
     LIMIT 51`,
    [fixture.actor.accountId],
  );
  NodeAssert.ok(
    supTiedPlan.indexNames.includes("idx_relay_sc_suppressions_recent"),
    `Expected idx_relay_sc_suppressions_recent, got ${supTiedPlan.indexNames.join(", ")}`,
  );
  NodeAssert.equal(supTiedPlan.seqScans, 0);
  NodeAssert.equal(supTiedPlan.removedByFilter, 0);
  NodeAssert.ok(
    supTiedPlan.totalScannedRows <= 51,
    `Expected <= 51 tied suppression rows, got ${supTiedPlan.totalScannedRows}`,
  );

  // Verify 4,096-byte threadId deletion target + 64-bit throughUnit boundary (2147483648) on PG17 idx_relay_sc_deletions_target.
  const wideThreadId = "p".repeat(4096);
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_deletions (account_id, deletion_id, scope, state, changed_at)
     SELECT $1, 'bg-del-' || g,
            jsonb_build_object('_tag', 'thread-history', 'environmentId', $2::text, 'threadId', 'other-thread-' || g, 'throughUnit', g),
            'active-store-removed', 20
     FROM generate_series(1, 500) AS g`,
    [fixture.actor.accountId, fixture.envA.environmentId],
  );
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_deletions (account_id, deletion_id, scope, state, changed_at)
     VALUES (
       $1,
       'wide-thread-del-pg17',
       jsonb_build_object('_tag', 'thread-history', 'environmentId', $2::text, 'threadId', $3::text, 'throughUnit', 2147483648),
       'active-store-removed',
       20
     )`,
    [fixture.actor.accountId, fixture.envA.environmentId, wideThreadId],
  );
  yield* Kit.query(admin, "ANALYZE relay_sc_deletions");
  const wideDelPlan = yield* explainPlan(
    admin,
    `SELECT 1 AS hit FROM relay_sc_deletions
     WHERE account_id = $1 AND scope->>'_tag' = 'thread-history'
       AND sc_text_digest(COALESCE(scope->>'sharedProjectId', scope->>'threadId', scope->>'recordId', '')) = sc_text_digest($2)
       AND COALESCE(scope->>'sharedProjectId', scope->>'threadId', scope->>'recordId', '') = $2
       AND changed_at > 1
       AND scope->>'environmentId' = $3
       AND (scope->'throughUnit' = 'null'::jsonb OR (scope->>'throughUnit')::bigint >= $4::bigint)
     LIMIT 1`,
    [fixture.actor.accountId, wideThreadId, fixture.envA.environmentId, "2147483648"],
  );
  NodeAssert.ok(
    wideDelPlan.indexNames.includes("idx_relay_sc_deletions_target"),
    `Expected idx_relay_sc_deletions_target on 4096-byte threadId, got ${wideDelPlan.indexNames.join(", ")}`,
  );
  NodeAssert.equal(wideDelPlan.actualRows, 1);
  NodeAssert.equal(wideDelPlan.seqScans, 0);

  yield* Console.log(
    `  topic-overflow (50 Topics / 500 sources + overflow): scannedRows=${totalTopicRows} (<=1000), elapsed=${elapsedMs.toFixed(2)}ms (<=50ms), snapSeekRows=${snapCursorPlan.totalScannedRows}, tiedSupSeekRows=${supTiedPlan.totalScannedRows}, wideDelRows=${wideDelPlan.actualRows}`,
  );
});

const directControl = Effect.fn("SharedContextPostgres.directControl")(function* (
  ledger: Ledger.SharedContextLedger["Service"],
  actor: Ledger.ControlActor,
  idempotencyKey: string,
  command: typeof DirectAccountControlCommand.Encoded,
) {
  return yield* ledger.control(actor, decodeDirectControl({ idempotencyKey, command }));
});

const runThreadCapture = Effect.fn("SharedContextPostgres.threadCapture")(function* (
  postgres: OwnedPostgres,
) {
  const database = yield* postgres.makeDatabase("sc_thread_capture");
  const sessionA = yield* Kit.makeLedgerSession(
    database,
    "sc_thread_capture_a",
    undefined,
    undefined,
    { threadCaptureExclusion: true },
  );
  const sessionB = yield* Kit.makeLedgerSession(
    database,
    "sc_thread_capture_b",
    undefined,
    undefined,
    { threadCaptureExclusion: true },
  );
  const admin = yield* Kit.makeAdminClient(database.connectionString);
  const fixture = yield* seedAccount(sessionA, "thread-capture");

  // Seed 499 active exclusions and 1,500 historical re-enabled rows plus a 4,096-byte excluded thread id.
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_thread_capture_policies (
       account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
     )
     SELECT $1, $2, sc_text_digest('pg-excl-' || g), 'pg-excl-' || g, true, 2, 2
     FROM generate_series(1, 498) AS g`,
    [fixture.actor.accountId, fixture.envA.environmentId],
  );
  const wideThreadId = "w".repeat(4096);
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_thread_capture_policies (
       account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
     )
     VALUES ($1, $2, sc_text_digest($3), $3, true, 2, 2)`,
    [fixture.actor.accountId, fixture.envA.environmentId, wideThreadId],
  );
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_thread_capture_policies (
       account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
     )
     SELECT $1, $2, sc_text_digest('pg-hist-' || g), 'pg-hist-' || g, false, g + 10, g + 5
     FROM generate_series(1, 1500) AS g`,
    [fixture.actor.accountId, fixture.envA.environmentId],
  );
  yield* Kit.query(admin, "ANALYZE relay_sc_thread_capture_policies");

  // Two concurrent PG17 connections race from 499 active exclusions.
  const [raceA, raceB] = yield* Effect.all(
    [
      directControl(sessionA.ledger, fixture.actor, "pg-race-slot-500-a", {
        _tag: "set-thread-capture",
        environmentId: fixture.envA.environmentId,
        threadId: "pg-race-a",
        enabled: false,
      }),
      directControl(sessionB.ledger, fixture.actor, "pg-race-slot-500-b", {
        _tag: "set-thread-capture",
        environmentId: fixture.envA.environmentId,
        threadId: "pg-race-b",
        enabled: false,
      }),
    ],
    { concurrency: 2 },
  );
  const applied = [raceA, raceB].filter((r) => r.outcome._tag === "applied");
  const rejected = [raceA, raceB].filter(
    (r) => r.outcome._tag === "rejected" && r.outcome.reason === "capacity",
  );
  NodeAssert.equal(applied.length, 1);
  NodeAssert.equal(rejected.length, 1);

  // Verify bounded hydrate (500 active + 200 recent re-enables) on env A and 0 on env B.
  const hydratedA = yield* sessionA.ledger.hydrate(fixture.envA, {
    refs: [{ _tag: "controls" }],
    sourceBodies: "none",
  });
  if (hydratedA.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls A");
  NodeAssert.equal(hydratedA.entities[0].entity.threadCapturePolicies?.length, 700);
  const hydratedB = yield* sessionA.ledger.hydrate(fixture.envB, {
    refs: [{ _tag: "controls" }],
    sourceBodies: "none",
  });
  if (hydratedB.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls B");
  NodeAssert.equal(hydratedB.entities[0].entity.threadCapturePolicies, undefined);

  // Verify max-width 4,096-byte historical re-enables stay inside the 256 KiB re-enable wire budget on PG17.
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_thread_capture_policies (
       account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
     )
     SELECT $1, $2, sc_text_digest('pg-wide-' || lpad(g::text, 4, '0') || '-' || repeat('z', 4083)),
            'pg-wide-' || lpad(g::text, 4, '0') || '-' || repeat('z', 4083), false, 3000 + g, 2500 + g
     FROM generate_series(1, 100) AS g`,
    [fixture.actor.accountId, fixture.envA.environmentId],
  );
  const hydratedWide = yield* sessionA.ledger.hydrate(fixture.envA, {
    refs: [{ _tag: "controls" }],
    sourceBodies: "none",
  });
  if (hydratedWide.entities[0]?.entity._tag !== "controls")
    throw new Error("Expected wide controls A");
  const widePolicies = hydratedWide.entities[0].entity.threadCapturePolicies ?? [];
  const wideReenables = widePolicies.filter((row) => !row.excluded);
  NodeAssert.equal(widePolicies.filter((row) => row.excluded).length, 500);
  NodeAssert.ok(
    wideReenables.length < 100,
    `Expected re-enable byte cap to bound 4 KiB rows, got ${wideReenables.length}`,
  );
  NodeAssert.ok(
    new TextEncoder().encode(stableStringify(wideReenables)).byteLength <= 256 * 1024,
    "Expected hydrated re-enable slice to fit within 256 KiB",
  );

  // Seed foreign-account rows so PG17 exercises selective index plans alongside account A's 2,000 rows.
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_account_heads (account_id, revision, epoch, log_floor, enabled_at, updated_at)
     VALUES ('pg-thread-capture-foreign', 100, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
     ON CONFLICT DO NOTHING`,
  );
  yield* Kit.query(
    admin,
    `INSERT INTO relay_sc_thread_capture_policies (
       account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
     )
     SELECT 'pg-thread-capture-foreign', 'foreign-env-' || (g % 20), sc_text_digest('foreign-thread-' || g),
            'foreign-thread-' || g, (g % 2 = 0), 10, 10
     FROM generate_series(1, 4000) AS g`,
  );

  // Verify index plans on PG17 across 6,000 rows (0 seq scans).
  yield* Kit.query(admin, "ANALYZE relay_sc_thread_capture_policies");
  const exclPlan = yield* explainPlan(
    admin,
    `SELECT environment_id, thread_id, last_excluded_at
     FROM relay_sc_thread_capture_policies
     WHERE account_id = $1 AND excluded
     ORDER BY changed_at DESC, environment_id ASC, thread_key ASC
     LIMIT 500`,
    [fixture.actor.accountId],
  );
  NodeAssert.ok(
    exclPlan.indexNames.includes("idx_relay_sc_thread_capture_policies_excluded"),
    `Expected idx_relay_sc_thread_capture_policies_excluded, got ${exclPlan.indexNames.join(", ")}`,
  );
  NodeAssert.equal(exclPlan.seqScans, 0);
  NodeAssert.equal(exclPlan.actualRows, 500);

  const recentPlan = yield* explainPlan(
    admin,
    `SELECT environment_id, thread_id, excluded, changed_at, last_excluded_at
     FROM relay_sc_thread_capture_policies
     WHERE account_id = $1 AND environment_id = $2 AND excluded = false
     ORDER BY changed_at DESC, thread_key ASC
     LIMIT 200`,
    [fixture.actor.accountId, fixture.envA.environmentId],
  );
  NodeAssert.ok(
    recentPlan.indexNames.includes("idx_relay_sc_thread_capture_policies_env_recent"),
    `Expected idx_relay_sc_thread_capture_policies_env_recent, got ${recentPlan.indexNames.join(", ")}`,
  );
  NodeAssert.equal(recentPlan.seqScans, 0);
  NodeAssert.equal(recentPlan.actualRows, 200);

  const widePointPlan = yield* explainPlan(
    admin,
    `SELECT environment_id, thread_id, excluded, changed_at, last_excluded_at
     FROM relay_sc_thread_capture_policies
     WHERE account_id = $1 AND environment_id = $2 AND thread_key = sc_text_digest($3) AND thread_id = $3
     LIMIT 1`,
    [fixture.actor.accountId, fixture.envA.environmentId, wideThreadId],
  );
  NodeAssert.ok(
    widePointPlan.indexNames.includes("relay_sc_thread_capture_policies_pkey"),
    `Expected relay_sc_thread_capture_policies_pkey, got ${widePointPlan.indexNames.join(", ")}`,
  );
  NodeAssert.equal(widePointPlan.seqScans, 0);
  NodeAssert.equal(widePointPlan.actualRows, 1);

  yield* Console.log(
    `  thread-capture (PG17 race + 2000 rows): exclRows=${exclPlan.actualRows}, recentRows=${recentPlan.actualRows}, widePointRows=${widePointPlan.actualRows}, seqScans=0`,
  );
});

const main = Effect.gen(function* () {
  const binaryDirectory = yield* Config.String("COCODE_TEST_PG_BIN").pipe(
    Config.withDefault("/opt/homebrew/opt/postgresql@17/bin"),
  );
  const selection = yield* decodeSelection(
    yield* Config.String("COCODE_TEST_PG_CONTROL").pipe(Config.withDefault("all")),
  );
  const postgres = yield* Kit.makeOwnedPostgres(binaryDirectory);
  yield* Console.log(`PG17 owned process ${postgres.pid}; data ${postgres.root}`);
  const cases = [
    { name: "cursor", label: "[control:sc-cursor-commit-order]", run: runCursor },
    { name: "claim", label: "[control:sc-claim-postgres-fence]", run: runClaim },
    { name: "restore", label: "[control:sc-restore-lineage]", run: runRestore },
    { name: "rls", label: "[control:sc-postgres-affected-roles]", run: runRls },
    { name: "synced", label: "[control:sc-synced-commit-order]", run: runSynced },
    {
      name: "overview-coherence",
      label: "[control:sco-s1-overview-coherence]",
      run: runOverviewCoherence,
    },
    { name: "copy-fanout", label: "[control:sco-s1-copy-fanout]", run: runCopyFanout },
    { name: "topic-overflow", label: "[control:sco-s1-topic-overflow-pg]", run: runTopicOverflow },
    {
      name: "thread-capture",
      label: "[control:sco-s2-thread-capture-pg]",
      run: runThreadCapture,
    },
  ].filter((test) => selection === "all" || selection === test.name);
  let passed = 0;
  for (const test of cases) {
    yield* Effect.scoped(test.run(postgres));
    passed += 1;
    yield* Console.log(`PASS ${test.label} ${passed}/${cases.length}`);
  }
  yield* Console.log(`PG17: ${passed}/${cases.length} controls passed`);
}).pipe(Effect.scoped, Effect.provide([NodeServices.layer, NodeCrypto.layer, Reactivity.layer]));

NodeRuntime.runMain(main);
