import * as NodeAssert from "node:assert/strict";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId } from "@cocode/contracts";
import {
  AccountControlState,
  type BindingView,
  ClaimRequest,
  ControlEnvelope,
  type ControlReceipt,
  PublicationEnvelope,
  SourceUnitManifest,
  StagedChunk,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import * as Config from "effect/Config";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Schema from "effect/Schema";
import { SqlError } from "effect/sql/SqlError";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

import { relayEnvironmentCredentials, relayEnvironmentLinks } from "../src/persistence/schema.ts";
import * as Ledger from "../src/sharedContext/SharedContextLedger.ts";
import * as Tables from "../src/sharedContext/schema.ts";
import * as Kit from "./shared-context-postgres.testkit.ts";

const decodeControl = Schema.decodeSync(ControlEnvelope);
const decodePublication = Schema.decodeSync(PublicationEnvelope);
const decodeManifest = Schema.decodeSync(SourceUnitManifest);
const decodeChunk = Schema.decodeSync(StagedChunk);
const decodeClaim = Schema.decodeSync(ClaimRequest);
const isSqlError = Schema.is(SqlError);
const isRecoveryHold = Schema.is(Ledger.SharedContextRecoveryHold);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeProjectId = Schema.decodeSync(ProjectId);
const decodeControls = Schema.decodeUnknownSync(AccountControlState);
const decodeSelection = Schema.decodeUnknownEffect(
  Schema.Literals(["all", "cursor", "claim", "restore", "rls", "synced"]),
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
    yield* Kit.query(admin, "ROLLBACK");
    NodeAssert.equal(writeDenied, true, `${role} must not write shared account heads`);
  }
  const after = yield* Kit.query(
    admin,
    `SELECT count(*)::int AS count FROM ${Kit.quoteIdentifier(getTableName(Tables.relayScAccountHeads))}`,
  );
  NodeAssert.deepEqual(decodeCounts(after.rows), [{ count: 1 }]);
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
