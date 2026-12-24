import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  ControlEnvelope,
  DirectAccountControlEnvelope,
  PublicationEnvelope,
  SourceUnitManifest,
} from "@cocode/contracts/sharedContext";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";

import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import * as SharedContextLedger from "./SharedContextLedger.ts";
import * as RelayDb from "../db.ts";
import { relayEnvironmentLinks, relayEnvironmentCredentials } from "../persistence/schema.ts";
import * as Sc from "@cocode/contracts/sharedContext";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import { sha256 } from "@noble/hashes/sha2.js";
import * as Hex from "effect/encoding/Hex";
import * as Base64 from "effect/encoding/Base64";
import * as Imports from "@cocode/shared/sharedContext/importArtifacts";
import { stableStringify } from "@cocode/shared/relaySigning";
import { claimFingerprintText } from "@cocode/shared/sharedContext/authority";
import {
  DAY_DREAM_BOUNDS,
  DAY_DREAM_CONTEXT_BOUNDS,
  DAY_DREAM_PACE,
} from "@cocode/shared/sharedContext/routine";
import * as Tables from "./schema.ts";
import { THREAD_CAPTURE_RECENT_REENABLES_LIMIT } from "./threadCapture.ts";
import { and, eq, getTableName, inArray, sql } from "drizzle-orm";

const testLayer = SharedContextLedger.layer.pipe(
  Layer.provideMerge(PgliteRelayDb.layerMigrated),
  Layer.provide(NodeCrypto.layer),
);
const quietTestLayer = SharedContextLedger.layerWith({ quietClaimRenewals: true }).pipe(
  Layer.provideMerge(PgliteRelayDb.layerMigrated),
  Layer.provide(NodeCrypto.layer),
);
const threadCaptureTestLayer = SharedContextLedger.layerWith({
  threadCaptureExclusion: true,
}).pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated), Layer.provide(NodeCrypto.layer));

const control = Schema.decodeSync(ControlEnvelope);
const directControl = Schema.decodeSync(DirectAccountControlEnvelope);
const decodeRecord = Schema.decodeSync(Sc.SharedRecord);
const decodeDeletionScope = Schema.decodeSync(Sc.DeletionScope);
const decodeLinkGeneration = Schema.decodeSync(Sc.LinkGeneration);
const decodeContentDigest = Schema.decodeSync(Sc.ContentDigest);
const decodeProjectId = Schema.decodeSync(ProjectId);
const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeRecordId = Schema.decodeSync(Sc.RecordId);
const decodeRecordRevision = Schema.decodeSync(Sc.RecordRevision);
const decodeSuppressionId = Schema.decodeSync(Sc.SuppressionId);
const decodeImportSelection = Schema.decodeEffect(Sc.ImportSelection);
const decodeSharedProjectId = Schema.decodeEffect(Sc.SharedProjectId);
const decodeCountRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Number })]),
);
const decodeStoredChunks = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ index: Schema.Number, encoded: Schema.String })),
);

describe("shared-context account ledger", () => {
  it.effect(
    "retains one account control and parses receipts before replay [control:sc-control-idempotence] [control:sc-db-receipt-before-use]",
    () =>
      Effect.gen(function* () {
        const ledger = yield* SharedContextLedger.SharedContextLedger;
        const actor = yield* SharedContextLedger.controlActorFrom({
          userId: "account-one",
          token: "fixture-user-session",
        });
        const command = control({
          idempotencyKey: "enable-context-one",
          command: { _tag: "enable-shared-context", limitBytes: 26214400 },
        });
        const first = yield* ledger.control(actor, command);
        const retry = yield* ledger.control(actor, command);
        expect([first, retry]).toEqual([
          {
            actor: "account-one",
            accountRevision: 1,
            outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
          },
          {
            actor: "account-one",
            accountRevision: 1,
            outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
          },
        ]);
        const state = yield* ledger.query(actor, { _tag: "overview" });
        if (state._tag !== "overview") {
          throw new Error(`Expected enabled account overview, received ${state._tag}`);
        }
        expect({
          accountId: state.overview.accountId,
          revision: state.overview.revision,
          capturePaused: state.overview.controls.capturePaused,
          routineEnabled: state.overview.controls.routine.enabled,
          usage: state.overview.usage,
        }).toEqual({
          accountId: "account-one",
          revision: 1,
          capturePaused: false,
          routineEnabled: false,
          usage: { storedBytes: 0, limitBytes: 26214400, state: "ok" },
        });
        const db = yield* RelayDb.RelayDb;
        yield* db
          .update(Tables.relayScReceipts)
          .set({ receipt: sql`'null'::jsonb` })
          .where(eq(Tables.relayScReceipts.accountId, actor.accountId));
        expect((yield* Effect.flip(ledger.control(actor, command)))._tag).toBe(
          "SharedContextLedgerPersistenceError",
        );
      }).pipe(Effect.provide(testLayer)),
  );
});

const seedEnvironment = Effect.fn("SharedContextLedgerTest.seedEnvironment")(function* (
  account: string,
  environmentId: string,
  credentialId: string,
) {
  const db = yield* RelayDb.RelayDb;
  const now = "2026-01-01T00:00:00.000Z";
  const environmentPublicKey = `${environmentId}-key`;
  yield* db.insert(relayEnvironmentLinks).values({
    userId: account,
    environmentId,
    environmentPublicKey,
    endpointHttpBaseUrl: "https://fixture.invalid",
    endpointWsBaseUrl: "wss://fixture.invalid",
    endpointProviderKind: "local",
    createdAt: now,
    updatedAt: now,
  });
  yield* db.insert(relayEnvironmentCredentials).values({
    credentialId,
    userId: account,
    environmentId,
    environmentPublicKey,
    credentialHash: credentialId,
    createdAt: now,
    updatedAt: now,
  });
});

it.effect(
  "keeps explicit links and pause controls separate [control:sc-controls-distinct-states]",
  () =>
    Effect.gen(function* () {
      const ledger = yield* SharedContextLedger.SharedContextLedger;
      const actor = yield* SharedContextLedger.controlActorFrom({
        userId: "linked-account",
        token: "fixture",
      });
      yield* seedEnvironment(actor.accountId, "linked-env", "linked-credential");
      yield* ledger.control(
        actor,
        control({
          idempotencyKey: "enable",
          command: { _tag: "enable-shared-context", limitBytes: 26214400 },
        }),
      );
      const created = yield* ledger.control(
        actor,
        control({
          idempotencyKey: "project",
          command: { _tag: "create-shared-project", name: "Confirmed work" },
        }),
      );
      if (created.outcome._tag !== "applied") throw new Error("Expected a shared project");
      const project = created.outcome.refs.find((ref) => ref._tag === "shared-project");
      if (project === undefined || project._tag !== "shared-project")
        throw new Error("Expected the project reference");
      const link = {
        _tag: "confirm-project-link",
        environmentId: "linked-env",
        localProjectId: "local",
        sharedProjectId: project.sharedProjectId,
        expectedGeneration: null,
      } as const;
      yield* ledger.control(actor, control({ idempotencyKey: "link", command: link }));
      yield* ledger.control(
        actor,
        control({
          idempotencyKey: "capture",
          command: {
            _tag: "set-capture",
            target: { _tag: "link", environmentId: "linked-env", localProjectId: "local" },
            enabled: true,
          },
        }),
      );
      yield* ledger.control(
        actor,
        control({
          idempotencyKey: "pause",
          command: { _tag: "set-capture", target: { _tag: "account" }, enabled: false },
        }),
      );
      const overview = yield* ledger.query(actor, { _tag: "overview" });
      if (overview._tag !== "overview") throw new Error("Expected current account state");
      expect({
        projects: overview.overview.sharedProjects.map(({ name }) => name),
        links: overview.overview.links,
        paused: overview.overview.controls.capturePaused,
        routine: overview.overview.controls.routine.enabled,
      }).toEqual({
        projects: ["Confirmed work"],
        links: [
          {
            environmentId: "linked-env",
            localProjectId: "local",
            sharedProjectId: project.sharedProjectId,
            generation: 1,
            state: "active",
            captureEnabled: true,
            captureChangedAt: 4,
          },
        ],
        paused: true,
        routine: false,
      });
      yield* ledger.control(
        actor,
        control({
          idempotencyKey: "unlink",
          command: {
            _tag: "unlink-project",
            environmentId: "linked-env",
            localProjectId: "local",
            expectedGeneration: 1,
          },
        }),
      );
      yield* ledger.control(
        actor,
        control({ idempotencyKey: "relink", command: { ...link, expectedGeneration: 1 } }),
      );
      const stale = yield* ledger.control(
        actor,
        control({ idempotencyKey: "stale-relink", command: { ...link, expectedGeneration: 1 } }),
      );
      expect(stale.outcome).toEqual({ _tag: "rejected", reason: "link-conflict" });
      const other = yield* SharedContextLedger.controlActorFrom({
        userId: "other-account",
        token: "fixture",
      });
      expect(yield* ledger.query(other, { _tag: "overview" })).toEqual({ _tag: "not-enabled" });
    }).pipe(Effect.provide(testLayer)),
);

const publication = Schema.decodeSync(PublicationEnvelope);
const sourceManifest = Schema.decodeSync(SourceUnitManifest);
const encodeSourceManifest = Schema.encodeEffect(SourceUnitManifest);
const environmentId = Schema.decodeSync(EnvironmentId);

const setupCapture = Effect.fn("SharedContextLedgerTest.setupCapture")(function* (name: string) {
  const ledger = yield* SharedContextLedger.SharedContextLedger;
  const actor = yield* SharedContextLedger.controlActorFrom({
    userId: `${name}-account`,
    token: "fixture",
  });
  const env: SharedContextLedger.BoundEnvironment = {
    accountId: actor.accountId,
    environmentId: environmentId(`${name}-env`),
    credentialId: `${name}-credential`,
    environmentPublicKey: `${name}-env-key`,
  };
  yield* seedEnvironment(actor.accountId, env.environmentId, env.credentialId);
  yield* ledger.control(
    actor,
    control({
      idempotencyKey: "enable",
      command: { _tag: "enable-shared-context", limitBytes: 26214400 },
    }),
  );
  const created = yield* ledger.control(
    actor,
    control({ idempotencyKey: "project", command: { _tag: "create-shared-project", name } }),
  );
  if (created.outcome._tag !== "applied") throw new Error("Expected a project");
  const project = created.outcome.refs.find((ref) => ref._tag === "shared-project");
  if (project === undefined || project._tag !== "shared-project")
    throw new Error("Expected the project reference");
  yield* ledger.control(
    actor,
    control({
      idempotencyKey: "link",
      command: {
        _tag: "confirm-project-link",
        environmentId: env.environmentId,
        localProjectId: "local",
        sharedProjectId: project.sharedProjectId,
        expectedGeneration: null,
      },
    }),
  );
  const enabled = yield* ledger.control(
    actor,
    control({
      idempotencyKey: "capture",
      command: {
        _tag: "set-capture",
        target: { _tag: "link", environmentId: env.environmentId, localProjectId: "local" },
        enabled: true,
      },
    }),
  );
  const binding = yield* ledger.binding(env, null);
  const text = "Keep this source after network loss.";
  const bytes = new TextEncoder().encode(text);
  const digest = Hex.encode(sha256(bytes));
  const manifest = sourceManifest({
    sourceUnitId: `${name}-source`,
    sharedProjectId: project.sharedProjectId,
    streamKey: `${name}-stream`,
    range: { first: 0, last: 0 },
    origin: {
      _tag: "capture",
      environmentId: env.environmentId,
      bindingId: binding.bindingId,
      localProjectId: "local",
      threadId: "thread",
      linkGeneration: 1,
      policyRevision: enabled.accountRevision,
    },
    sourceClass: "owner-input",
    copiedFrom: [],
    preferenceScope: "general",
    gaps: [],
    masking: [],
    chunks: [{ index: 0, digest, byteLength: bytes.byteLength }],
    contentDigest: digest,
    byteLength: bytes.byteLength,
  });
  const chunk = {
    manifest,
    index: 0,
    digest: manifest.contentDigest,
    base64: Base64.encode(bytes),
  };
  return { ledger, actor, env, projectId: project.sharedProjectId, manifest, chunk, text };
});

it.effect(
  "retains checked source bytes and fences paused queues [control:sc-noenv-stale-pause-queue] [control:sc-partial-manifest-integrity] [control:sc-upload-failure-cause]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("source");
      expect(yield* f.ledger.stageChunk(f.env, f.chunk)).toBe(true);
      const envelope = publication({
        idempotencyKey: "publish",
        batch: { _tag: "captured", items: [f.manifest] },
      });
      const first = yield* f.ledger.publish(f.env, envelope);
      expect(first.items).toEqual([
        {
          index: 0,
          result: {
            _tag: "published",
            ref: { _tag: "source", sourceUnitId: f.manifest.sourceUnitId },
          },
        },
      ]);
      const retry = yield* f.ledger.publish(f.env, envelope);
      expect({
        revision: retry.accountRevision,
        replayed: retry.replayed,
        items: retry.items,
      }).toEqual({ revision: first.accountRevision, replayed: true, items: first.items });
      const parts = [f.text.slice(0, 16), f.text.slice(16)].map((text) =>
        new TextEncoder().encode(text),
      );
      const chunkManifests = parts.map((bytes, index) => ({
        index,
        digest: Hex.encode(sha256(bytes)),
        byteLength: bytes.byteLength,
      }));
      const multipart = sourceManifest({
        ...f.manifest,
        sourceUnitId: "multipart",
        streamKey: "multipart-stream",
        chunks: chunkManifests,
      });
      const firstPart = parts[0];
      const secondPart = parts[1];
      const firstChunk = multipart.chunks[0];
      const secondChunk = multipart.chunks[1];
      if (
        firstPart === undefined ||
        secondPart === undefined ||
        firstChunk === undefined ||
        secondChunk === undefined
      )
        throw new Error("Expected both immutable chunks");
      yield* f.ledger.stageChunk(f.env, {
        manifest: multipart,
        index: 0,
        digest: firstChunk.digest,
        base64: Base64.encode(firstPart),
      });
      const multipartEnvelope = publication({
        idempotencyKey: "multipart",
        batch: { _tag: "captured", items: [multipart] },
      });
      expect((yield* f.ledger.publish(f.env, multipartEnvelope)).items).toEqual([
        { index: 0, result: { _tag: "held", reason: "incomplete-upload" } },
      ]);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: multipart.sourceUnitId }),
      ).toEqual({ _tag: "not-found" });
      yield* f.ledger.stageChunk(f.env, {
        manifest: multipart,
        index: 1,
        digest: secondChunk.digest,
        base64: Base64.encode(secondPart),
      });
      expect((yield* f.ledger.publish(f.env, multipartEnvelope)).items).toEqual([
        {
          index: 0,
          result: {
            _tag: "published",
            ref: { _tag: "source", sourceUnitId: multipart.sourceUnitId },
          },
        },
      ]);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: multipart.sourceUnitId }),
      ).toEqual({ _tag: "source", source: { manifest: multipart, maskedText: f.text } });
      const invalidManifest = sourceManifest({
        ...multipart,
        sourceUnitId: "invalid-whole-digest",
        contentDigest: "0".repeat(64),
      });
      yield* f.ledger.stageChunk(f.env, {
        manifest: invalidManifest,
        index: 0,
        digest: firstChunk.digest,
        base64: Base64.encode(firstPart),
      });
      const wholeIntegrity = yield* Effect.flip(
        f.ledger.stageChunk(f.env, {
          manifest: invalidManifest,
          index: 1,
          digest: secondChunk.digest,
          base64: Base64.encode(secondPart),
        }),
      );
      expect(wholeIntegrity).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "integrity",
        }),
      );
      const db = yield* RelayDb.RelayDb;
      const retainedChunks = yield* db.$client
        .unsafe(
          "SELECT chunk_index AS index, encode(body, 'base64') AS encoded FROM relay_sc_staged_chunks WHERE account_id = $1 AND source_unit_id = $2 ORDER BY chunk_index",
          [f.actor.accountId, invalidManifest.sourceUnitId],
        )
        .pipe(Effect.flatMap(decodeStoredChunks));
      expect(retainedChunks).toEqual([{ index: 0, encoded: Base64.encode(firstPart) }]);
      expect(
        yield* f.ledger.query(f.actor, {
          _tag: "source",
          sourceUnitId: invalidManifest.sourceUnitId,
        }),
      ).toEqual({ _tag: "not-found" });
      const invalidBytes = new Uint8Array([0xff]);
      const invalidDigest = Hex.encode(sha256(invalidBytes));
      const invalidText = sourceManifest({
        ...f.manifest,
        sourceUnitId: "invalid-utf8",
        byteLength: invalidBytes.length,
        contentDigest: invalidDigest,
        chunks: [{ index: 0, byteLength: invalidBytes.length, digest: invalidDigest }],
      });
      const encodingFailure = yield* Effect.flip(
        f.ledger.stageChunk(f.env, {
          manifest: invalidText,
          index: 0,
          digest: invalidText.contentDigest,
          base64: Base64.encode(invalidBytes),
        }),
      );
      expect(encodingFailure).toMatchObject({
        _tag: "SharedContextUploadRejected",
        reason: "integrity",
        cause: expect.any(TypeError),
      });
      const queued = sourceManifest({
        ...f.manifest,
        sourceUnitId: "queued",
        range: { first: 1, last: 1 },
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: queued });
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "pause",
          command: { _tag: "set-capture", target: { _tag: "account" }, enabled: false },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "resume",
          command: { _tag: "set-capture", target: { _tag: "account" }, enabled: true },
        }),
      );
      const refused = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "queued-publish",
          batch: { _tag: "captured", items: [queued] },
        }),
      );
      expect(refused.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "capture-disabled-after-capture" } },
      ]);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: f.manifest.sourceUnitId }),
      ).toEqual({ _tag: "source", source: { manifest: f.manifest, maskedText: f.text } });
      if (f.manifest.origin._tag !== "capture") throw new Error("Expected capture provenance");
      const freshBinding = yield* f.ledger.binding(f.env, null);
      const fresh = sourceManifest({
        ...f.manifest,
        sourceUnitId: "fresh",
        range: { first: 2, last: 2 },
        origin: { ...f.manifest.origin, policyRevision: freshBinding.head },
      });
      const corrupt = yield* Effect.flip(
        f.ledger.stageChunk(f.env, {
          ...f.chunk,
          manifest: fresh,
          base64: Base64.encode("corrupt"),
        }),
      );
      expect(corrupt).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "integrity",
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "limit",
          command: { _tag: "set-storage-limit", limitBytes: f.manifest.byteLength },
        }),
      );
      const capacity = yield* Effect.flip(
        f.ledger.stageChunk(f.env, {
          ...f.chunk,
          manifest: sourceManifest({ ...fresh, sourceUnitId: "over-capacity" }),
        }),
      );
      expect(capacity).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "capacity",
        }),
      );
    }).pipe(Effect.provide(testLayer)),
);

/** Puts a text in place of the uploaded one that the relay took under an older masking rule. */
const replaceWithOlderText = Effect.fn("SharedContextLedgerTest.replaceWithOlderText")(function* (
  f: Effect.Success<ReturnType<typeof setupCapture>>,
) {
  const bytes = new TextEncoder().encode("password=hunter2 stays readable for the older rule.");
  const digest = Hex.encode(sha256(bytes));
  const older = sourceManifest({
    ...f.manifest,
    chunks: [{ index: 0, digest, byteLength: bytes.byteLength }],
    contentDigest: digest,
    byteLength: bytes.byteLength,
  });
  const db = yield* RelayDb.RelayDb;
  yield* db
    .update(Tables.relayScSources)
    .set({ manifest: yield* encodeSourceManifest(older), byteLength: bytes.byteLength })
    .where(eq(Tables.relayScSources.accountId, f.actor.accountId));
  yield* db
    .update(Tables.relayScStagedChunks)
    .set({ digest, body: Buffer.from(bytes) })
    .where(eq(Tables.relayScStagedChunks.accountId, f.actor.accountId));
  return { older, bytes, maskedText: "password=******* stays readable for the older rule." };
});

it.effect(
  "masks a published source again when a newer rule finds a credential in it [control:sc-stored-source-masked]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("older-rule");
      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "publish",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      const { older, maskedText } = yield* replaceWithOlderText(f);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: older.sourceUnitId }),
      ).toEqual({ _tag: "source", source: { manifest: older, maskedText } });
      expect(
        (yield* f.ledger.hydrate(f.env, {
          refs: [{ _tag: "source", sourceUnitId: older.sourceUnitId }],
          sourceBodies: "bounded",
        })).entities.map(({ entity }) => entity),
      ).toEqual([{ _tag: "source", manifest: older, maskedText }]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "refuses to stage or publish a text that the current rule still changes [control:sc-unmasked-upload-refused]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("older-upload");
      const refused = new SharedContextLedger.SharedContextUploadRejected({
        accountId: f.actor.accountId,
        reason: "integrity",
      });
      yield* f.ledger.stageChunk(f.env, f.chunk);
      const { older, bytes } = yield* replaceWithOlderText(f);
      expect(
        yield* Effect.flip(
          f.ledger.publish(
            f.env,
            publication({
              idempotencyKey: "publish",
              batch: { _tag: "captured", items: [older] },
            }),
          ),
        ),
      ).toEqual(refused);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: older.sourceUnitId }),
      ).toEqual({ _tag: "not-found" });
      expect(
        yield* Effect.flip(
          f.ledger.stageChunk(f.env, {
            manifest: sourceManifest({ ...older, sourceUnitId: "older-upload-again" }),
            index: 0,
            digest: older.contentDigest,
            base64: Base64.encode(bytes),
          }),
        ),
      ).toEqual(refused);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "hydrates current tombstones instead of deleted change bodies [control:sc-purgelog-reference-only]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("delete");
      yield* f.ledger.stageChunk(f.env, f.chunk);
      const published = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "publish",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      const copy = sourceManifest({
        ...f.manifest,
        sourceUnitId: "delete-source-copy-1",
        copiedSources: [{ sourceUnitId: f.manifest.sourceUnitId }],
      });
      const copyAgain = sourceManifest({
        ...f.manifest,
        sourceUnitId: "delete-source-copy-2",
        copiedSources: [{ sourceUnitId: copy.sourceUnitId }],
      });
      for (const manifest of [copy, copyAgain])
        yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "copies",
          batch: { _tag: "captured", items: [copy, copyAgain] },
        }),
      );
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: copyAgain.sourceUnitId }),
      ).toEqual({ _tag: "source", source: { manifest: copyAgain, maskedText: f.text } });
      const bound = yield* f.ledger.binding(f.env, null);
      expect(
        (yield* f.ledger.hydrate(f.env, {
          refs: [{ _tag: "source", sourceUnitId: f.manifest.sourceUnitId }],
          sourceBodies: "bounded",
        })).entities,
      ).toEqual([
        {
          changedAt: published.accountRevision,
          entity: { _tag: "source", manifest: f.manifest, maskedText: f.text },
        },
      ]);
      const position = { epoch: bound.epoch, revision: bound.head, changeId: bound.headChangeId };
      const firstPage = yield* f.ledger.snapshot(f.env, { after: null, limit: 1 });
      if (firstPage.nextAfter === null) throw new Error("Expected more than one snapshot identity");
      const pagePosition = {
        epoch: firstPage.epoch,
        revision: firstPage.revision,
        changeId: firstPage.changeId,
      };
      const scope = { _tag: "source-units", sourceUnitIds: [f.manifest.sourceUnitId] } as const;
      const preview = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
      if (preview._tag !== "deletion-preview") throw new Error("Expected a deletion preview");
      expect(preview.preview.unitCount).toBe(3);
      const deleted = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete",
          command: { _tag: "delete-scope", scope, previewDigest: preview.preview.digest },
        }),
      );
      expect(deleted.outcome._tag).toBe("deletion-accepted");
      const ref = { _tag: "source", sourceUnitId: f.manifest.sourceUnitId } as const;
      expect(
        (yield* f.ledger.hydrate(f.env, { refs: [ref], sourceBodies: "bounded" })).entities,
      ).toEqual([
        {
          changedAt: deleted.accountRevision,
          entity: { _tag: "tombstone", ref, changedAt: deleted.accountRevision },
        },
      ]);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: f.manifest.sourceUnitId }),
      ).toEqual({ _tag: "not-found" });
      for (const manifest of [copy, copyAgain])
        expect(
          yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: manifest.sourceUnitId }),
        ).toEqual({ _tag: "not-found" });
      const catchup = yield* f.ledger.pull(f.env, { cursor: position, limit: 100 });
      if (catchup._tag !== "changes") throw new Error("Expected retained reference catch-up");
      expect(
        catchup.entries.filter((entry) => entry.ref._tag === "source").map((entry) => entry.ref),
      ).toEqual([
        ref,
        { _tag: "source", sourceUnitId: copy.sourceUnitId },
        { _tag: "source", sourceUnitId: copyAgain.sourceUnitId },
      ]);
      const changed = yield* Effect.flip(
        f.ledger.snapshot(f.env, { after: firstPage.nextAfter, position: pagePosition, limit: 1 }),
      );
      expect(changed).toEqual(
        new SharedContextLedger.SharedContextSnapshotChanged({ accountId: f.actor.accountId }),
      );
      const late = yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "late", batch: { _tag: "captured", items: [f.manifest] } }),
      );
      expect(late.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "deleted-source" } },
      ]);
      expect(published.items).toEqual([{ index: 0, result: { _tag: "published", ref } }]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps protected corrections and controls with the user [control:sc-useronly-proposals] [control:sc-account-cross-account]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("controls");
      const corrected = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "correction",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Use explicit project links.",
            supersedes: null,
          },
        }),
      );
      expect(corrected.outcome._tag).toBe("applied");
      const records = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["correction"],
        after: null,
        limit: 100,
      });
      if (records._tag !== "records") throw new Error("Expected current corrections");
      expect(
        records.records.map((record) => ({ body: record.body, author: record.author })),
      ).toEqual([
        {
          body: {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Use explicit project links.",
            supersedes: null,
          },
          author: { _tag: "user", accountId: f.actor.accountId },
        },
      ]);
      const privateRecord = records.records[0];
      if (privateRecord === undefined) throw new Error("Expected the owner's private correction");
      const other = yield* setupCapture("other-account");
      expect(
        yield* f.ledger.query(f.actor, { _tag: "record", recordId: privateRecord.recordId }),
      ).toEqual({ _tag: "record", record: privateRecord });
      expect(
        yield* f.ledger.query(other.actor, { _tag: "record", recordId: privateRecord.recordId }),
      ).toEqual({ _tag: "not-found" });
      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "private-source",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: f.manifest.sourceUnitId }),
      ).toEqual({ _tag: "source", source: { manifest: f.manifest, maskedText: f.text } });
      expect(
        yield* f.ledger.query(other.actor, {
          _tag: "source",
          sourceUnitId: f.manifest.sourceUnitId,
        }),
      ).toEqual({ _tag: "not-found" });
      expect(
        (yield* f.ledger.publish(
          other.env,
          publication({
            idempotencyKey: "guessed-publication",
            batch: { _tag: "captured", items: [f.manifest] },
          }),
        )).items,
      ).toEqual([{ index: 0, result: { _tag: "rejected", reason: "grant-mismatch" } }]);
      const unauthorized = yield* Effect.flip(
        f.ledger.binding({ ...other.env, accountId: f.actor.accountId }, null),
      );
      expect(unauthorized).toEqual(
        new SharedContextLedger.SharedContextBindingRevoked({ accountId: f.actor.accountId }),
      );
      expect(
        yield* f.ledger.query(f.actor, { _tag: "record", recordId: privateRecord.recordId }),
      ).toEqual({ _tag: "record", record: privateRecord });
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "exposure",
          command: {
            _tag: "set-exposure",
            target: {
              _tag: "thread",
              environmentId: f.env.environmentId,
              threadId: "guest-thread",
            },
            enabled: true,
          },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "root",
          command: {
            _tag: "set-provider-root",
            environmentId: f.env.environmentId,
            kind: "configured",
            canonicalPath: "/fixture",
            originLabel: "Selected fixture",
            enabled: true,
          },
        }),
      );
      const proposed = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "propose",
          batch: {
            _tag: "propose-control",
            proposer: { _tag: "thread-agent", threadId: "thread", driver: "codex" },
            command: {
              _tag: "correct-memory",
              scope: { _tag: "personal" },
              statement: "Use pnpm across workspaces.",
              supersedes: null,
            },
          },
        }),
      );
      const pending = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (pending._tag !== "overview") throw new Error("Expected pending user control");
      const [request] = pending.overview.pendingRequests;
      if (request === undefined) throw new Error("Expected a user review request");
      expect({
        capturePaused: pending.overview.controls.capturePaused,
        roots: pending.overview.controls.providerRoots.map(({ canonicalPath, state }) => ({
          canonicalPath,
          state,
        })),
        exposures: pending.overview.controls.exposures.map(({ target, enabled }) => ({
          target,
          enabled,
        })),
        pending: pending.overview.pendingRequests.map(({ state, command }) => ({ state, command })),
      }).toEqual({
        capturePaused: false,
        roots: [{ canonicalPath: "/fixture", state: "active" }],
        exposures: [
          {
            target: {
              _tag: "thread",
              environmentId: f.env.environmentId,
              threadId: "guest-thread",
            },
            enabled: true,
          },
        ],
        pending: [
          {
            state: "pending",
            command: {
              _tag: "correct-memory",
              scope: { _tag: "personal" },
              statement: "Use pnpm across workspaces.",
              supersedes: null,
            },
          },
        ],
      });
      expect(proposed.items).toEqual([
        {
          index: 0,
          result: {
            _tag: "proposal",
            ref: { _tag: "control-request", requestId: request.requestId },
          },
        },
      ]);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept",
          command: {
            _tag: "decide-control-request",
            requestId: request.requestId,
            decision: "accept",
          },
        }),
      );
      const accepted = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (accepted._tag !== "overview") throw new Error("Expected accepted user control");
      expect(accepted.overview.pendingRequests).toEqual([]);
      const recordsAfterAccept = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: null,
        kinds: ["correction"],
        after: null,
        limit: 10,
      });
      if (recordsAfterAccept._tag !== "records") throw new Error("Expected correction records");
      expect(
        recordsAfterAccept.records.some(
          (record) =>
            record.body._tag === "correction" &&
            record.body.statement === "Use pnpm across workspaces.",
        ),
      ).toBe(true);
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "propose-stale",
          batch: {
            _tag: "propose-control",
            proposer: { _tag: "thread-agent", threadId: "thread", driver: "codex" },
            command: {
              _tag: "correct-memory",
              scope: { _tag: "personal" },
              statement: "Replace a memory that is gone.",
              supersedes: { recordId: "missing-memory", revision: 1 },
            },
          },
        }),
      );
      const stalePending = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (stalePending._tag !== "overview") throw new Error("Expected the stale request");
      const [stale] = stalePending.overview.pendingRequests;
      if (stale === undefined) throw new Error("Expected a stale user review request");
      const staleDecision = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-stale",
          command: {
            _tag: "decide-control-request",
            requestId: stale.requestId,
            decision: "accept",
          },
        }),
      );
      const afterStale = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (afterStale._tag !== "overview") throw new Error("Expected the request after a rejection");
      expect({
        outcome: staleDecision.outcome,
        pending: afterStale.overview.pendingRequests.map((item) => item.requestId),
      }).toEqual({
        outcome: { _tag: "rejected", reason: "stale-revision" },
        pending: [stale.requestId],
      });
    }).pipe(Effect.provide(testLayer)),
);

const claimRequest = Schema.decodeSync(Sc.ClaimRequest)({
  purpose: "day-dream",
  claimGate: true,
});

const setupDueRun = Effect.fn("SharedContextLedgerTest.setupDueRun")(function* (name: string) {
  const fixture = yield* setupCapture(name);
  yield* fixture.ledger.stageChunk(fixture.env, fixture.chunk);
  yield* fixture.ledger.publish(
    fixture.env,
    publication({
      idempotencyKey: "source",
      batch: { _tag: "captured", items: [fixture.manifest] },
    }),
  );
  yield* fixture.ledger.control(
    fixture.actor,
    control({
      idempotencyKey: "routine",
      command: {
        _tag: "set-routine",
        enabled: true,
        schedule: { localTime: "02:00", timeZone: "UTC" },
      },
    }),
  );
  yield* fixture.ledger.control(
    fixture.actor,
    control({
      idempotencyKey: "run",
      command: { _tag: "request-run-now", purpose: "day-dream" },
    }),
  );
  return fixture;
});

const setupClaimedRun = Effect.fn("SharedContextLedgerTest.setupClaimedRun")(function* (
  name: string,
) {
  const fixture = yield* setupDueRun(name);
  const claim = yield* fixture.ledger.claim(fixture.env, claimRequest);
  if (claim._tag !== "claimed") throw new Error("Expected one qualified claimed input");
  return { ...fixture, claim };
});

const pullRowsForLog = Effect.fn("SharedContextLedgerTest.pullRowsForLog")(function* (
  changes: number,
) {
  const f = yield* setupCapture(`pull-rows-${changes}`);
  const db = yield* RelayDb.RelayDb;
  const start = yield* f.ledger.binding(f.env, null);
  const changeIdAt = (index: number) =>
    `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  yield* db.insert(Tables.relayScChanges).values(
    Array.from({ length: changes }, (_, index) => ({
      accountId: f.actor.accountId,
      revision: start.head + index + 1,
      changeId: changeIdAt(index),
      seq: 0,
      epoch: start.epoch,
      ref: { _tag: "controls" as const },
    })),
  );
  yield* db
    .update(Tables.relayScAccountHeads)
    .set({ revision: start.head + changes, headChangeId: changeIdAt(changes - 1) })
    .where(eq(Tables.relayScAccountHeads.accountId, f.actor.accountId));
  const head = yield* f.ledger.binding(f.env, null);
  const cursor = { epoch: head.epoch, revision: head.head, changeId: head.headChangeId };
  const dataRows = yield* PgliteRelayDb.WireDataRows;
  const before = yield* Ref.get(dataRows);
  const pulled = yield* f.ledger.pull(f.env, { cursor, limit: 100 });
  const afterPull = yield* Ref.get(dataRows);
  yield* f.ledger.binding(f.env, cursor);
  return {
    pulled: pulled._tag === "changes" ? pulled.entries.length : pulled._tag,
    rows: afterPull - before,
    bindingRows: (yield* Ref.get(dataRows)) - afterPull,
  };
});

it.effect(
  "[control:sc-pull-reads-bounded] a caught-up pull and binding read the same rows for a change log of 50 or 500 entries",
  () =>
    Effect.gen(function* () {
      const short = yield* pullRowsForLog(50);
      const long = yield* pullRowsForLog(500);
      expect(short.pulled).toBe(0);
      expect(long).toEqual(short);
    }).pipe(Effect.provide(testLayer)),
);

const claimWritesForBacklog = Effect.fn("SharedContextLedgerTest.claimWritesForBacklog")(function* (
  backlog: number,
) {
  const f = yield* setupCapture(`claim-writes-${backlog}`);
  const db = yield* RelayDb.RelayDb;
  const base = yield* encodeSourceManifest(f.manifest);
  yield* db.insert(Tables.relayScSources).values(
    Array.from({ length: backlog }, (_, index) => {
      const manifest = {
        ...base,
        sourceUnitId: `claim-writes-${backlog}-${String(index).padStart(3, "0")}`,
        streamKey: `claim-writes-${backlog}-stream-${index}`,
        sourceClass: index % 4 === 0 ? ("runtime-guidance" as const) : ("owner-input" as const),
      };
      return {
        accountId: f.actor.accountId,
        sourceUnitId: manifest.sourceUnitId,
        sharedProjectId: manifest.sharedProjectId,
        streamKey: manifest.streamKey,
        rangeFirst: 0,
        rangeLast: 0,
        origin: manifest.origin,
        manifest,
        state: "published" as const,
        byteLength: manifest.byteLength,
        publishedAt: 1,
      };
    }),
  );
  yield* f.ledger.control(
    f.actor,
    control({
      idempotencyKey: "routine",
      command: {
        _tag: "set-routine",
        enabled: true,
        schedule: { localTime: "02:00", timeZone: "UTC" },
      },
    }),
  );
  yield* f.ledger.control(
    f.actor,
    control({ idempotencyKey: "run", command: { _tag: "request-run-now", purpose: "day-dream" } }),
  );
  yield* db.$client.unsafe("TRUNCATE sc_run_input_writes");
  const claim = yield* f.ledger.claim(f.env, claimRequest);
  return {
    claimed: claim._tag === "claimed" ? claim.inputs.length : claim._tag,
    writes: yield* db.$client.unsafe(
      "SELECT op, count(*)::int AS statements FROM sc_run_input_writes GROUP BY op ORDER BY op",
    ),
  };
});

it.effect(
  "[control:sc-claim-writes-bounded] a claim sends the same run input writes for a backlog of 60 or 150 sources",
  () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      yield* db.$client.unsafe("CREATE TABLE sc_run_input_writes (op text NOT NULL)");
      yield* db.$client.unsafe(
        "CREATE FUNCTION sc_log_run_input_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO sc_run_input_writes VALUES (TG_OP); RETURN NULL; END $$",
      );
      yield* db.$client.unsafe(
        "CREATE TRIGGER sc_run_input_write_log AFTER INSERT OR UPDATE OR DELETE ON relay_sc_run_inputs FOR EACH STATEMENT EXECUTE FUNCTION sc_log_run_input_write()",
      );
      const small = yield* claimWritesForBacklog(60);
      const large = yield* claimWritesForBacklog(150);
      expect(small.claimed).toBe(DAY_DREAM_BOUNDS.maxInputsPerRun);
      expect(large).toEqual(small);
    }).pipe(Effect.provide(testLayer)),
);

type CaptureFixture = Effect.Success<ReturnType<typeof setupCapture>>;
type Claimed = Extract<Sc.ClaimResult, { readonly _tag: "claimed" }>;

const MIDNIGHT_UTC = { localTime: "00:00", timeZone: "UTC" } as const;
const DAY_MS = 86_400_000;
const decodeIso = Schema.decodeUnknownEffect(Schema.String);

interface PassSource {
  readonly id: string;
  readonly ageMs?: number;
  readonly byteLength?: number;
  readonly sourceClass?: Sc.SourceClass;
  readonly fragments?: number;
  readonly project?: Sc.SharedProjectId;
  readonly copies?: ReadonlyArray<string>;
  readonly copiesRecord?: string;
  readonly workScope?: typeof Sc.WorkScope.Encoded;
}

const seedPassSources = Effect.fn("SharedContextLedgerTest.seedPassSources")(function* (
  f: CaptureFixture,
  sources: ReadonlyArray<PassSource>,
) {
  const db = yield* RelayDb.RelayDb;
  const base = yield* encodeSourceManifest(f.manifest);
  yield* db.insert(Tables.relayScSources).values(
    sources.map((source) => {
      const manifest = {
        ...base,
        sourceUnitId: source.id,
        sharedProjectId: source.project ?? f.projectId,
        streamKey: `${source.id}-stream`,
        sourceClass: source.sourceClass ?? ("owner-input" as const),
        byteLength: source.byteLength ?? base.byteLength,
        ...(source.workScope === undefined
          ? {}
          : { workScopeId: source.workScope.workScopeId, workScope: source.workScope }),
        ...(source.copies === undefined
          ? {}
          : { copiedSources: source.copies.map((sourceUnitId) => ({ sourceUnitId })) }),
        ...(source.copiesRecord === undefined
          ? {}
          : { copiedFrom: [{ recordId: source.copiesRecord, revision: 1 }] }),
        ...(source.fragments === undefined
          ? {}
          : {
              fragment: {
                group: Hex.encode(sha256(new TextEncoder().encode(source.id))),
                index: 0,
                count: source.fragments,
              },
            }),
      };
      return {
        accountId: f.actor.accountId,
        sourceUnitId: manifest.sourceUnitId,
        sharedProjectId: manifest.sharedProjectId,
        streamKey: manifest.streamKey,
        rangeFirst: 0,
        rangeLast: 0,
        origin: manifest.origin,
        manifest,
        state: "published" as const,
        byteLength: manifest.byteLength,
        publishedAt: 1,
        publishedTime: sql`clock_timestamp() - ${`${source.ageMs ?? 60_000} milliseconds`}::interval`,
      };
    }),
  );
});

const setRoutine = (
  f: CaptureFixture,
  idempotencyKey: string,
  enabled: boolean,
  schedule: Sc.RoutineSchedule = MIDNIGHT_UTC,
) =>
  f.ledger.control(
    f.actor,
    control({ idempotencyKey, command: { _tag: "set-routine", enabled, schedule } }),
  );

const enableNightly = (f: CaptureFixture) => setRoutine(f, "routine", true);

const runNow = (f: CaptureFixture, idempotencyKey: string) =>
  f.ledger.control(
    f.actor,
    control({ idempotencyKey, command: { _tag: "request-run-now", purpose: "day-dream" } }),
  );

const claimedBy = Effect.fn("SharedContextLedgerTest.claimedBy")(function* (
  f: CaptureFixture,
  env: SharedContextLedger.BoundEnvironment = f.env,
) {
  const result = yield* f.ledger.claim(env, claimRequest);
  if (result._tag !== "claimed")
    throw new Error(`Expected a claimed batch, received ${result._tag}`);
  return result;
});

const publishOutcomes = (
  f: CaptureFixture,
  claim: Claimed,
  outcome: "processed" | "failed",
  idempotencyKey: string,
  env: SharedContextLedger.BoundEnvironment = f.env,
) =>
  f.ledger.publish(
    env,
    publication({
      idempotencyKey,
      batch: {
        _tag: "run-result",
        runId: claim.run.runId,
        claimEpoch: claim.claimEpoch,
        candidates: [],
        outcomes: claim.inputs.map((input) =>
          outcome === "processed"
            ? { input, outcome }
            : { input, outcome, reason: "generation-failed" as const },
        ),
      },
    }),
  );

const allowNextBatch = Effect.fn("SharedContextLedgerTest.allowNextBatch")(function* (
  accountId: string,
) {
  const db = yield* RelayDb.RelayDb;
  yield* db
    .update(Tables.relayScRuns)
    .set({ startedAt: sql`${Tables.relayScRuns.startedAt} - interval '1 day'` })
    .where(eq(Tables.relayScRuns.accountId, accountId));
});

const clearNightlyWitness = Effect.fn("SharedContextLedgerTest.clearNightlyWitness")(function* (
  accountId: string,
) {
  const db = yield* RelayDb.RelayDb;
  yield* db
    .update(Tables.relayScAccountControls)
    .set({ lastNightlyDueKey: null })
    .where(eq(Tables.relayScAccountControls.accountId, accountId));
});

const startNextNight = Effect.fn("SharedContextLedgerTest.startNextNight")(function* (
  accountId: string,
) {
  const db = yield* RelayDb.RelayDb;
  yield* db
    .update(Tables.relayScPasses)
    .set({ nightKey: "UTC:2000-01-01" })
    .where(eq(Tables.relayScPasses.accountId, accountId));
  yield* clearNightlyWitness(accountId);
  yield* allowNextBatch(accountId);
});

const expireLease = Effect.fn("SharedContextLedgerTest.expireLease")(function* (
  accountId: string,
  claim: Claimed,
) {
  const db = yield* RelayDb.RelayDb;
  if (claim.run.state._tag !== "claimed") throw new Error("Expected a claimed run");
  yield* db
    .update(Tables.relayScRuns)
    .set({
      state: { ...claim.run.state, leaseExpiresAt: "1970-01-01T00:00:00.000Z" },
      leaseExpiresAt: "1970-01-01T00:00:00.000Z",
    })
    .where(eq(Tables.relayScRuns.runId, claim.run.runId));
  yield* allowNextBatch(accountId);
});

const inputRowsOf = Effect.fn("SharedContextLedgerTest.inputRowsOf")(function* (accountId: string) {
  const db = yield* RelayDb.RelayDb;
  return yield* db
    .select({
      runId: Tables.relayScRunInputs.runId,
      sourceUnitId: Tables.relayScRunInputs.sourceUnitId,
      outcome: Tables.relayScRunInputs.outcome,
      reason: Tables.relayScRunInputs.outcomeReason,
      detail: Tables.relayScRunInputs.outcomeDetail,
    })
    .from(Tables.relayScRunInputs)
    .where(eq(Tables.relayScRunInputs.accountId, accountId))
    .orderBy(Tables.relayScRunInputs.sourceUnitId, Tables.relayScRunInputs.runId);
});

const runsOf = Effect.fn("SharedContextLedgerTest.runsOf")(function* (accountId: string) {
  const db = yield* RelayDb.RelayDb;
  return yield* db
    .select({
      runId: Tables.relayScRuns.runId,
      dueKey: Tables.relayScRuns.dueKey,
      state: Tables.relayScRuns.state,
    })
    .from(Tables.relayScRuns)
    .where(eq(Tables.relayScRuns.accountId, accountId))
    .orderBy(Tables.relayScRuns.changedAt, Tables.relayScRuns.runId);
});

const passStatesOf = Effect.fn("SharedContextLedgerTest.passStatesOf")(function* (
  accountId: string,
) {
  const db = yield* RelayDb.RelayDb;
  return (yield* db
    .select({ state: Tables.relayScPasses.state })
    .from(Tables.relayScPasses)
    .where(eq(Tables.relayScPasses.accountId, accountId))
    .orderBy(Tables.relayScPasses.requestedAt)).map((row) => row.state);
});

const relayIsoOf = Effect.fn("SharedContextLedgerTest.relayIsoOf")(function* (accountId: string) {
  const db = yield* RelayDb.RelayDb;
  const [head] = yield* db
    .select({ updatedAt: Tables.relayScAccountHeads.updatedAt })
    .from(Tables.relayScAccountHeads)
    .where(eq(Tables.relayScAccountHeads.accountId, accountId));
  if (head === undefined) throw new Error("Expected the account head");
  return head.updatedAt;
});

const isoBefore = (iso: string, ms: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.parse(iso) - ms));

const ids = (inputs: ReadonlyArray<Sc.EvidenceRef>) => inputs.map((input) => input.sourceUnitId);

const nextMidnightUtc = (iso: string) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.parse(iso.slice(0, "YYYY-MM-DD".length)) + DAY_MS));

const linkSecondEnvironment = Effect.fn("SharedContextLedgerTest.linkSecondEnvironment")(function* (
  f: CaptureFixture,
  name: string,
) {
  const envB: SharedContextLedger.BoundEnvironment = {
    accountId: f.actor.accountId,
    environmentId: environmentId(`${name}-env-b`),
    credentialId: `${name}-credential-b`,
    environmentPublicKey: `${name}-env-b-key`,
  };
  yield* seedEnvironment(f.actor.accountId, envB.environmentId, envB.credentialId);
  const created = yield* f.ledger.control(
    f.actor,
    control({
      idempotencyKey: "project-b",
      command: { _tag: "create-shared-project", name: "Project B" },
    }),
  );
  const projectB = created.outcome._tag === "applied" ? created.outcome.refs[0] : undefined;
  if (projectB?._tag !== "shared-project") throw new Error("Expected project B");
  yield* f.ledger.control(
    f.actor,
    control({
      idempotencyKey: "link-b",
      command: {
        _tag: "confirm-project-link",
        environmentId: envB.environmentId,
        localProjectId: "local-b",
        sharedProjectId: projectB.sharedProjectId,
        expectedGeneration: null,
      },
    }),
  );
  return { envB, projectB: projectB.sharedProjectId };
});

const seedLegacyOpenRun = Effect.fn("SharedContextLedgerTest.seedLegacyOpenRun")(function* (
  accountId: string,
) {
  const db = yield* RelayDb.RelayDb;
  yield* db.insert(Tables.relayScRuns).values({
    accountId,
    runId: "legacy-run",
    purpose: "day-dream",
    dueKey: "manual:legacy",
    state: { _tag: "pending", reason: "routine-disabled" },
    changedAt: 1,
  });
  yield* db
    .insert(Tables.relayScRunInputs)
    .values({ accountId, runId: "legacy-run", sourceUnitId: "legacy-input" });
});

it.effect(
  "[control:sc-pass-window] a pass selects captures published 6 days and exactly 7 days before it starts, never 8 days, by the publish time that the relay wrote",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-window");
      const db = yield* RelayDb.RelayDb;
      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* db
        .update(Tables.relayScSources)
        .set({ publishedTime: sql`${Tables.relayScSources.publishedTime} - interval '30 days'` })
        .where(eq(Tables.relayScSources.sourceUnitId, f.manifest.sourceUnitId));
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "source", batch: { _tag: "captured", items: [f.manifest] } }),
      );
      const publishedAt = yield* relayIsoOf(f.actor.accountId);
      const [published] = yield* db
        .select({
          time: sql`to_char(${Tables.relayScSources.publishedTime} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
        })
        .from(Tables.relayScSources)
        .where(eq(Tables.relayScSources.sourceUnitId, f.manifest.sourceUnitId));
      yield* seedPassSources(f, [{ id: "window-6d" }, { id: "window-7d" }, { id: "window-8d" }]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const passStart = yield* relayIsoOf(f.actor.accountId);
      for (const [id, days] of [
        ["window-6d", 6],
        ["window-7d", 7],
        ["window-8d", 8],
      ] as const)
        yield* db
          .update(Tables.relayScSources)
          .set({ publishedTime: isoBefore(passStart, days * DAY_MS) })
          .where(eq(Tables.relayScSources.sourceUnitId, id));
      const claim = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        publishedTime: published?.time,
        claimed: claim._tag === "claimed" ? ids(claim.inputs) : claim._tag,
      }).toEqual({
        publishedTime: publishedAt,
        claimed: [f.manifest.sourceUnitId, "window-6d", "window-7d"],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-too-large-terminal] a capture over 64 KiB, also of unknown class, and a 2-fragment capture get one too-large skip over two nights",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-too-large");
      yield* seedPassSources(f, [
        { id: "fits" },
        { id: "large", byteLength: 70_000 },
        { id: "large-unknown", byteLength: 70_000, sourceClass: "unknown" },
        { id: "split-0", fragments: 2 },
      ]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const night1 = yield* claimedBy(f);
      yield* publishOutcomes(f, night1, "processed", "night-1");
      yield* startNextNight(f.actor.accountId);
      const night2 = yield* f.ledger.claim(f.env, claimRequest);
      const skipped = (yield* inputRowsOf(f.actor.accountId)).filter(
        (row) => row.sourceUnitId !== "fits",
      );
      expect({
        night1: ids(night1.inputs),
        night2: night2._tag,
        skipped: skipped.map(({ sourceUnitId, outcome, reason, detail }) => ({
          sourceUnitId,
          outcome,
          reason,
          detail,
        })),
      }).toEqual({
        night1: ["fits"],
        night2: "nothing-due",
        skipped: [
          { sourceUnitId: "large", outcome: "ineligible", reason: "budget", detail: "too-large" },
          {
            sourceUnitId: "large-unknown",
            outcome: "ineligible",
            reason: "budget",
            detail: "too-large",
          },
          { sourceUnitId: "split-0", outcome: "ineligible", reason: "budget", detail: "too-large" },
        ],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-too-large-only] [control:sc-pass-too-large-wire] a window that holds only a too-large capture gets one skip that the run query and the overview send with detail too-large, and the next night adds no row",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-too-large-only");
      yield* seedPassSources(f, [{ id: "large", byteLength: 70_000 }]);
      yield* enableNightly(f);
      const requested = yield* runNow(f, "run");
      if (requested.outcome._tag !== "run-joined") throw new Error("Expected the wake batch");
      const { runId } = requested.outcome;
      const night1 = yield* f.ledger.claim(f.env, claimRequest);
      const afterNight1 = yield* inputRowsOf(f.actor.accountId);
      const ran = yield* f.ledger.query(f.actor, { _tag: "run", runId });
      const read = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (ran._tag !== "run" || read._tag !== "overview")
        throw new Error("Expected the run and the overview");
      yield* startNextNight(f.actor.accountId);
      const night2 = yield* f.ledger.claim(f.env, claimRequest);
      const afterNight2 = yield* inputRowsOf(f.actor.accountId);
      const skip = { sourceUnitId: "large", outcome: "ineligible", reason: "budget" };
      const wireSkip = [
        {
          input: { sourceUnitId: "large" },
          outcome: "ineligible",
          reason: "budget",
          detail: "too-large",
        },
      ];
      expect({
        night1: night1._tag,
        night2: night2._tag,
        afterNight1: afterNight1.map(({ sourceUnitId, outcome, reason, detail }) => ({
          sourceUnitId,
          outcome,
          reason,
          detail,
        })),
        runQuery: ran.run.inputOutcomes,
        overview: read.overview.runs.find((run) => run.runId === runId)?.inputOutcomes,
        afterNight2: afterNight2.length,
      }).toEqual({
        night1: "nothing-due",
        night2: "nothing-due",
        afterNight1: [{ ...skip, detail: "too-large" }],
        runQuery: wireSkip,
        overview: wireSkip,
        afterNight2: 1,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-done-past-skip-page] a pass whose window holds no fit capture and more too-large captures than one skip page ends as done at its first claim",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-done-past-skips");
      yield* seedPassSources(
        f,
        Array.from({ length: 65 }, (_, index) => ({
          id: `large-${String(index).padStart(2, "0")}`,
          byteLength: 70_000,
        })),
      );
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const claim = yield* f.ledger.claim(f.env, claimRequest);
      const claimedAt = yield* relayIsoOf(f.actor.accountId);
      expect({
        claim,
        passes: yield* passStatesOf(f.actor.accountId),
        skipRows: (yield* inputRowsOf(f.actor.accountId)).length,
      }).toEqual({
        claim: { _tag: "nothing-due", nextDueAt: nextMidnightUtc(claimedAt) },
        passes: [{ _tag: "done" }],
        skipRows: 64,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-newest-first] the first batch after a failed night takes untried captures newest first, and the failed input after them",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-newest");
      const db = yield* RelayDb.RelayDb;
      const untried = Array.from({ length: 40 }, (_, index) => ({
        id: `untried-${String(index).padStart(2, "0")}`,
        ageMs: (2 + index) * 60_000,
      }));
      yield* seedPassSources(f, [{ id: "failed-earlier", ageMs: 60_000 }, ...untried]);
      yield* db.insert(Tables.relayScPasses).values({
        accountId: f.actor.accountId,
        passId: "earlier-pass",
        purpose: "day-dream",
        dueKey: "UTC:2000-01-01",
        nightKey: "UTC:2000-01-01",
        windowFrom: "1999-12-25T00:00:00.000Z",
        windowTo: "2000-01-01T00:00:00.000Z",
        total: 1,
        state: { _tag: "done" },
        requestedAt: "2000-01-01T00:00:00.000Z",
        changedAt: 1,
      });
      yield* db.insert(Tables.relayScRuns).values({
        accountId: f.actor.accountId,
        runId: "earlier-batch",
        purpose: "day-dream",
        dueKey: "UTC:2000-01-01",
        state: { _tag: "published", publishedAt: 1 },
        changedAt: 1,
        passId: "earlier-pass",
      });
      yield* db.insert(Tables.relayScRunInputs).values({
        accountId: f.actor.accountId,
        runId: "earlier-batch",
        sourceUnitId: "failed-earlier",
        outcome: "failed",
        outcomeReason: "generation-failed",
      });
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const first = yield* claimedBy(f);
      yield* publishOutcomes(f, first, "processed", "first");
      yield* allowNextBatch(f.actor.accountId);
      const second = yield* claimedBy(f);
      expect({ first: ids(first.inputs), second: ids(second.inputs) }).toEqual({
        first: untried.slice(0, 32).map((source) => source.id),
        second: ["failed-earlier", ...untried.slice(32).map((source) => source.id)],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-failed-once-per-night] a failed input gets no second attempt on its night, also after Run now, and one attempt on the next night",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-retry");
      yield* seedPassSources(f, [{ id: "fails" }]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const first = yield* claimedBy(f);
      yield* publishOutcomes(f, first, "failed", "first");
      yield* allowNextBatch(f.actor.accountId);
      const sameNight = yield* f.ledger.claim(f.env, claimRequest);
      yield* runNow(f, "run-again");
      const afterRunNow = yield* f.ledger.claim(f.env, claimRequest);
      yield* startNextNight(f.actor.accountId);
      const nextNight = yield* f.ledger.claim(f.env, claimRequest);
      const attempts = (yield* inputRowsOf(f.actor.accountId)).filter(
        (row) => row.sourceUnitId === "fails",
      );
      expect({
        sameNight: sameNight._tag,
        afterRunNow: afterRunNow._tag,
        nextNight: nextNight._tag === "claimed" ? ids(nextNight.inputs) : nextNight._tag,
        attempts: attempts.length,
      }).toEqual({
        sameNight: "nothing-due",
        afterRunNow: "nothing-due",
        nextNight: ["fails"],
        attempts: 2,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-cadence] a claim 10 s after a batch start answers nothing due at the start plus 60 s and reads one data row",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-cadence");
      const db = yield* RelayDb.RelayDb;
      yield* seedPassSources(f, [{ id: "first" }, { id: "second" }]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      yield* claimedBy(f);
      const [start] = yield* db
        .update(Tables.relayScRuns)
        .set({ startedAt: sql`clock_timestamp() - interval '10 seconds'` })
        .where(eq(Tables.relayScRuns.accountId, f.actor.accountId))
        .returning({
          iso: sql`to_char(${Tables.relayScRuns.startedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
        });
      const startIso = yield* decodeIso(start?.iso);
      const { result, rows } = yield* dataRowsOf(f.ledger.claim(f.env, claimRequest));
      expect({ result, rows }).toEqual({
        result: { _tag: "nothing-due", nextDueAt: isoBefore(startIso, -60_000) },
        rows: 1,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-daily-cap] after 60 batch starts in 24 hours a claim answers nothing due 24 hours after the first start",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-daily-cap");
      const db = yield* RelayDb.RelayDb;
      yield* seedPassSources(f, [{ id: "waiting" }]);
      yield* db.insert(Tables.relayScRuns).values(
        Array.from({ length: 60 }, (_, index) => ({
          accountId: f.actor.accountId,
          runId: `capped-${String(index).padStart(2, "0")}`,
          purpose: "day-dream" as const,
          dueKey: `followup:capped:${index}`,
          state: { _tag: "published", publishedAt: 1 } as const,
          changedAt: 1,
          startedAt: sql`date_trunc('milliseconds', clock_timestamp()) - interval '23 hours' + ${`${index * 20} minutes`}::interval`,
        })),
      );
      const [first] = yield* db
        .select({
          iso: sql`to_char(min(${Tables.relayScRuns.startedAt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
        })
        .from(Tables.relayScRuns)
        .where(eq(Tables.relayScRuns.accountId, f.actor.accountId));
      const firstIso = yield* decodeIso(first?.iso);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      expect(yield* f.ledger.claim(f.env, claimRequest)).toEqual({
        _tag: "nothing-due",
        nextDueAt: isoBefore(firstIso, -DAY_MS),
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-stop-no-progress] a cancelled-only batch makes no progress and stops its pass so the next claim starts no batch",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-stop");
      yield* seedPassSources(
        f,
        Array.from({ length: 33 }, (_, index) => ({
          id: `stop-${String(index).padStart(2, "0")}`,
          ageMs: (1 + index) * 60_000,
        })),
      );
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const cancelled = yield* claimedBy(f);
      // Publish all 32 inputs as cancelled (e.g. deleted before settlement) -> zero terminal progress stops the pass.
      const db = yield* RelayDb.RelayDb;
      yield* db
        .update(Tables.relayScSources)
        .set({ state: "deleted", deletedAt: 99 })
        .where(
          and(
            eq(Tables.relayScSources.accountId, f.actor.accountId),
            inArray(
              Tables.relayScSources.sourceUnitId,
              cancelled.inputs.map((i) => i.sourceUnitId),
            ),
          ),
        );
      yield* publishOutcomes(f, cancelled, "processed", "cancelled-batch");
      yield* allowNextBatch(f.actor.accountId);
      const next = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        next: next._tag,
        runs: (yield* runsOf(f.actor.accountId)).length,
        passes: yield* passStatesOf(f.actor.accountId),
      }).toEqual({
        next: "nothing-due",
        runs: 1,
        passes: [{ _tag: "stopped", reason: "no-progress" }],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-replaced] the next night's pass fails the inputs of an expired batch with timeout and cancels that batch",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-replaced");
      yield* seedPassSources(f, [{ id: "held" }]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const expired = yield* claimedBy(f);
      yield* expireLease(f.actor.accountId, expired);
      yield* startNextNight(f.actor.accountId);
      const next = yield* claimedBy(f);
      const runs = yield* runsOf(f.actor.accountId);
      expect({
        nextIsNewBatch: next.run.runId !== expired.run.runId,
        next: ids(next.inputs),
        expired: runs.find((run) => run.runId === expired.run.runId)?.state,
        expiredInputs: (yield* inputRowsOf(f.actor.accountId))
          .filter((row) => row.runId === expired.run.runId)
          .map(({ outcome, reason }) => ({ outcome, reason })),
        passes: yield* passStatesOf(f.actor.accountId),
      }).toEqual({
        nextIsNewBatch: true,
        next: ["held"],
        expired: { _tag: "cancelled", remainingInputs: 0 },
        expiredInputs: [{ outcome: "failed", reason: "timeout" }],
        passes: [{ _tag: "stopped", reason: "replaced" }, { _tag: "running" }],
      });
    }).pipe(Effect.provide(testLayer)),
);

const uniqueViolationOf = (error: unknown): string | null => {
  if (SqlError.isSqlError(error))
    return error.reason._tag === "UniqueViolation" ? error.reason.constraint : null;
  if (Cause.isCause(error)) return uniqueViolationOf(Cause.squash(error));
  return Predicate.hasProperty(error, "cause") ? uniqueViolationOf(error.cause) : null;
};

it.effect(
  "[control:sc-pass-second-running-refused] a nightly claim whose new pass meets a second running pass fails on the one-running-pass index and keeps neither pass",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-second-running");
      const db = yield* RelayDb.RelayDb;
      yield* enableNightly(f);
      yield* clearNightlyWitness(f.actor.accountId);
      yield* db.$client.unsafe(
        `CREATE FUNCTION sc_race_running_pass() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF pg_trigger_depth() = 1 THEN INSERT INTO relay_sc_passes (account_id, pass_id, purpose, due_key, night_key, window_from, window_to, total, state, requested_at, changed_at) VALUES (NEW.account_id, 'raced-pass', NEW.purpose, 'raced', NEW.night_key, NEW.window_from, NEW.window_to, 0, '{"_tag":"running"}', NEW.requested_at, NEW.changed_at); END IF; RETURN NEW; END $$`,
      );
      yield* db.$client.unsafe(
        "CREATE TRIGGER sc_race_running_pass BEFORE INSERT ON relay_sc_passes FOR EACH ROW EXECUTE FUNCTION sc_race_running_pass()",
      );
      const claim = yield* f.ledger.claim(f.env, claimRequest).pipe(
        Effect.match({
          onSuccess: (result) => result._tag,
          onFailure: (error) =>
            error._tag === "SharedContextLedgerPersistenceError"
              ? { operation: error.operation, uniqueIndex: uniqueViolationOf(error.cause) }
              : error._tag,
        }),
      );
      expect({ claim, passes: yield* passStatesOf(f.actor.accountId) }).toEqual({
        claim: { operation: "start-pass", uniqueIndex: "idx_relay_sc_passes_running" },
        passes: [],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-reclaim-scoped] an environment that takes over an expired batch gets only inputs of projects it links, and the others go back to the pool",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-reclaim");
      const db = yield* RelayDb.RelayDb;
      const { envB, projectB } = yield* linkSecondEnvironment(f, "pass-reclaim");
      yield* seedPassSources(f, [
        { id: "a1" },
        { id: "a2" },
        { id: "a3" },
        { id: "b1", project: projectB },
      ]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const byA = yield* claimedBy(f);
      yield* db.insert(Tables.relayScSuppressions).values({
        accountId: f.actor.accountId,
        suppressionId: "suppress-a3",
        recordId: "suppressed-memory",
        recordRevision: 1,
        unitIds: ["a3"],
        claimFingerprint: "0".repeat(64),
        state: "active",
        changedAt: 1,
      });
      yield* expireLease(f.actor.accountId, byA);
      const byB = yield* claimedBy(f, envB);
      const lateA = yield* publishOutcomes(f, byA, "processed", "late-a");
      const afterTakeover = yield* inputRowsOf(f.actor.accountId);
      yield* publishOutcomes(f, byB, "processed", "b", envB);
      yield* allowNextBatch(f.actor.accountId);
      const againA = yield* claimedBy(f);
      expect({
        byA: ids(byA.inputs),
        byB: ids(byB.inputs),
        bIsNewBatch: byB.run.runId !== byA.run.runId,
        expired: (yield* runsOf(f.actor.accountId)).find((run) => run.runId === byA.run.runId)
          ?.state,
        expiredInputs: afterTakeover
          .filter((row) => row.runId === byA.run.runId)
          .map(({ sourceUnitId, outcome, reason }) => ({ sourceUnitId, outcome, reason })),
        lateA: lateA.items.map((item) => item.result),
        againA: ids(againA.inputs),
      }).toEqual({
        byA: ["a1", "a2", "a3"],
        byB: ["b1"],
        bIsNewBatch: true,
        expired: { _tag: "cancelled", remainingInputs: 0 },
        expiredInputs: [{ sourceUnitId: "a3", outcome: "ineligible", reason: "suppressed" }],
        lateA: [{ _tag: "rejected", reason: "stale-claim" }],
        againA: ["a1", "a2"],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-no-backlog-copy] a batch holds 32 selected and 64 skip rows at most over its life, also when another environment claims two skip pages and after a takeover, and no claim copies the backlog into a run",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-no-copy");
      const { envB, projectB } = yield* linkSecondEnvironment(f, "pass-no-copy");
      yield* seedPassSources(f, [
        ...Array.from({ length: 100 }, (_, index) => ({
          id: `large-${String(index).padStart(3, "0")}`,
          byteLength: 70_000,
        })),
        ...Array.from({ length: 150 }, (_, index) => ({
          id: `fit-${String(index).padStart(3, "0")}`,
        })),
        ...Array.from({ length: 130 }, (_, index) => ({
          id: `b-large-${String(index).padStart(3, "0")}`,
          byteLength: 70_000,
          project: projectB,
        })),
      ]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      yield* f.ledger.claim(envB, claimRequest);
      yield* f.ledger.claim(envB, claimRequest);
      const claim = yield* claimedBy(f);
      yield* expireLease(f.actor.accountId, claim);
      const takeover = yield* claimedBy(f);
      const rows = yield* inputRowsOf(f.actor.accountId);
      const batchOf = (runId: string) => {
        const held = rows.filter((row) => row.runId === runId);
        return {
          selected: held.filter((row) => row.outcome === null).length,
          skipped: held.filter((row) => row.detail === "too-large").length,
        };
      };
      expect({
        selected: claim.inputs.length,
        takeover: {
          sameBatch: takeover.run.runId === claim.run.runId,
          inputs: takeover.inputs.length,
        },
        batches: (yield* runsOf(f.actor.accountId)).map((run) => batchOf(run.runId)),
      }).toEqual({
        selected: 32,
        takeover: { sameBatch: true, inputs: 32 },
        batches: [
          { selected: 0, skipped: 64 },
          { selected: 0, skipped: 64 },
          { selected: 32, skipped: 64 },
        ],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-claim-writes-nothing] a claim for another environment's work and a claim after the pass is done keep the head revision",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-writes-nothing");
      const { envB } = yield* linkSecondEnvironment(f, "pass-writes-nothing");
      yield* seedPassSources(f, [{ id: "a-work" }]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      yield* f.ledger.claim(envB, claimRequest);
      yield* seedPassSources(f, [{ id: "a-late" }]);
      const headBeforeB = (yield* f.ledger.binding(f.env, null)).head;
      const forB = yield* f.ledger.claim(envB, claimRequest);
      const headAfterB = (yield* f.ledger.binding(f.env, null)).head;
      const byA = yield* claimedBy(f);
      yield* publishOutcomes(f, byA, "processed", "a");
      yield* allowNextBatch(f.actor.accountId);
      yield* f.ledger.claim(f.env, claimRequest);
      const headBeforeDone = (yield* f.ledger.binding(f.env, null)).head;
      const afterDone = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        forB: forB._tag,
        headAfterB: headAfterB - headBeforeB,
        afterDone: afterDone._tag,
        headAfterDone: (yield* f.ledger.binding(f.env, null)).head - headBeforeDone,
      }).toEqual({
        forB: "nothing-due",
        headAfterB: 0,
        afterDone: "nothing-due",
        headAfterDone: 0,
      });
    }).pipe(Effect.provide(testLayer)),
);

type AccountSize = "small" | "large";

const seedAccountSize = Effect.fn("SharedContextLedgerTest.seedAccountSize")(function* (
  f: CaptureFixture,
  size: AccountSize,
) {
  const [sources, records, runs] = size === "small" ? [60, 150, 50] : [600, 500, 500];
  const db = yield* RelayDb.RelayDb;
  yield* seedPassSources(f, [
    ...Array.from({ length: 40 }, (_, index) => ({
      id: `recent-${String(index).padStart(3, "0")}`,
      ageMs: (1 + index) * 60_000,
    })),
    ...Array.from({ length: sources - 40 }, (_, index) => ({
      id: `old-${String(index).padStart(3, "0")}`,
      ageMs: 9 * DAY_MS,
    })),
  ]);
  yield* seedRecords(f.actor.accountId, [
    seedRecord(uuidAt(0), projectBody("accepted-plan", f.projectId, "plan"), f.projectId, "active"),
    ...Array.from({ length: records - 1 }, (_, index) =>
      seedRecord(
        uuidAt(index + 1),
        scopedBody("memory", f.projectId, `memory ${index}`),
        f.projectId,
        index % 3 === 0 ? "active" : index % 3 === 1 ? "superseded" : "deleted",
      ),
    ),
  ]);
  yield* db.insert(Tables.relayScRuns).values(
    Array.from({ length: runs }, (_, index) => ({
      accountId: f.actor.accountId,
      runId: `older-run-${String(index).padStart(3, "0")}`,
      purpose: "day-dream" as const,
      dueKey: `manual:older-${index}`,
      state: { _tag: "published", publishedAt: 1 } as const,
      changedAt: 1,
      startedAt: sql`clock_timestamp() - interval '3 days'`,
    })),
  );
});

const claimRowsAt = Effect.fn("SharedContextLedgerTest.claimRowsAt")(function* (size: AccountSize) {
  const f = yield* setupCapture(`pass-claim-rows-${size}`);
  yield* seedAccountSize(f, size);
  yield* enableNightly(f);
  yield* runNow(f, "run");
  const { result, rows } = yield* dataRowsOf(f.ledger.claim(f.env, claimRequest));
  return {
    rows,
    claimed: result._tag === "claimed" ? result.inputs.length : result._tag,
    plans: result._tag === "claimed" ? result.contextRecords.length : 0,
  };
});

interface PlanNode {
  readonly "Actual Rows": number;
  readonly "Actual Loops": number;
  readonly "Rows Removed by Filter"?: number;
  readonly "Rows Removed by Join Filter"?: number;
  readonly "Rows Removed by Index Recheck"?: number;
  readonly Plans?: ReadonlyArray<PlanNode>;
}

const PlanNode: Schema.Codec<PlanNode> = Schema.Struct({
  "Actual Rows": Schema.Number,
  "Actual Loops": Schema.Number,
  "Rows Removed by Filter": Schema.optionalKey(Schema.Number),
  "Rows Removed by Join Filter": Schema.optionalKey(Schema.Number),
  "Rows Removed by Index Recheck": Schema.optionalKey(Schema.Number),
  Plans: Schema.optionalKey(Schema.Array(Schema.suspend((): Schema.Codec<PlanNode> => PlanNode))),
});

const decodeExplained = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({ "QUERY PLAN": Schema.Tuple([Schema.Struct({ Plan: PlanNode })]) }),
  ]),
);

const tuplesOf = (node: PlanNode): number =>
  node["Actual Loops"] *
    ((node.Plans === undefined ? node["Actual Rows"] : 0) +
      (node["Rows Removed by Filter"] ?? 0) +
      (node["Rows Removed by Join Filter"] ?? 0) +
      (node["Rows Removed by Index Recheck"] ?? 0)) +
  (node.Plans ?? []).reduce((sum, child) => sum + tuplesOf(child), 0);

const planTuplesOf = Effect.fn("SharedContextLedgerTest.planTuplesOf")(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
  tables: ReadonlyArray<string>,
) {
  const tuples = yield* Ref.make<ReadonlyArray<readonly [string, number]>>([]);
  const explain: Statement.Transformer = (statement, sql) => {
    const [text, params] = statement.compile();
    if (!text.startsWith("select ") || !tables.some((table) => text.includes(` from "${table}" `)))
      return Effect.succeed(statement);
    return sql.unsafe(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, params).withoutTransform.pipe(
      Effect.flatMap(decodeExplained),
      Effect.flatMap(
        ([
          {
            "QUERY PLAN": [{ Plan }],
          },
        ]) => Ref.update(tuples, (all) => [...all, [text, tuplesOf(Plan)] as const]),
      ),
      Effect.as(statement),
      Effect.orDie,
    );
  };
  const result = yield* read.pipe(Effect.provideService(Statement.CurrentTransformer, explain));
  return { result, tuples: yield* Ref.get(tuples) };
});

const claimRunTuplesAt = Effect.fn("SharedContextLedgerTest.claimRunTuplesAt")(function* (
  size: AccountSize,
) {
  const f = yield* setupCapture(`pass-run-tuples-${size}`);
  const db = yield* RelayDb.RelayDb;
  yield* seedAccountSize(f, size);
  yield* enableNightly(f);
  yield* runNow(f, "run");
  yield* db.$client.unsafe("ANALYZE");
  const { result, tuples } = yield* planTuplesOf(f.ledger.claim(f.env, claimRequest), [
    getTableName(Tables.relayScRuns),
  ]);
  return { claimed: result._tag === "claimed" ? result.inputs.length : result._tag, tuples };
});

it.effect(
  "[control:sc-pass-runs-work-bounded] the run reads of a claim, the pace reads before and under the lock among them, read the same plan tuples for 50 and 500 runs",
  () =>
    Effect.gen(function* () {
      const small = yield* claimRunTuplesAt("small");
      const large = yield* claimRunTuplesAt("large");
      expect({ claimed: small.claimed, large }).toEqual({ claimed: 32, large: small });
    }).pipe(Effect.provide(testLayer)),
);

const takeoverRowsAt = Effect.fn("SharedContextLedgerTest.takeoverRowsAt")(function* (
  size: AccountSize,
) {
  const f = yield* setupCapture(`pass-takeover-rows-${size}`);
  const sources = size === "small" ? 60 : 600;
  yield* seedPassSources(f, [{ id: "fit" }]);
  yield* enableNightly(f);
  yield* runNow(f, "run");
  const expired = yield* claimedBy(f);
  yield* seedPassSources(
    f,
    Array.from({ length: sources - 1 }, (_, index) => ({
      id: `large-${String(index).padStart(3, "0")}`,
      byteLength: 70_000,
    })),
  );
  yield* expireLease(f.actor.accountId, expired);
  const claim = yield* dataRowsOf(claimedBy(f));
  const { runId } = claim.result.run;
  const renew = yield* dataRowsOf(
    f.ledger.renewClaim(f.env, { runId, claimEpoch: claim.result.claimEpoch }),
  );
  const hydrate = yield* dataRowsOf(
    f.ledger.hydrate(f.env, { refs: [{ _tag: "run", runId }], sourceBodies: "bounded" }),
  );
  return {
    inputs: claim.result.run.inputCount,
    rows: { claim: claim.rows, renew: renew.rows, hydrate: hydrate.rows },
  };
});

it.effect(
  "[control:sc-pass-claim-reads-bounded] a claim reads the same data rows for 60 and 600 sources, 50 and 500 records and 50 and 500 runs, and a takeover claim, its renewal and its hydrate read the same data rows for 60 and 600 sources",
  () =>
    Effect.gen(function* () {
      const small = yield* claimRowsAt("small");
      const large = yield* claimRowsAt("large");
      const smallTakeover = yield* takeoverRowsAt("small");
      const largeTakeover = yield* takeoverRowsAt("large");
      expect({
        small: small.claimed,
        plans: small.plans,
        large,
        takeoverInputs: smallTakeover.inputs,
        largeTakeover,
      }).toEqual({
        small: 32,
        plans: 48,
        large: small,
        takeoverInputs: 1,
        largeTakeover: smallTakeover,
      });
    }).pipe(Effect.provide(testLayer)),
);

const runNowRowsAt = Effect.fn("SharedContextLedgerTest.runNowRowsAt")(function* (
  size: AccountSize,
) {
  const f = yield* setupCapture(`runnow-rows-${size}`);
  yield* seedAccountSize(f, size);
  yield* enableNightly(f);
  const start = yield* dataRowsOf(runNow(f, "start"));
  const join = yield* dataRowsOf(runNow(f, "join"));
  return {
    rows: { start: start.rows, join: join.rows },
    joinedStartedBatch:
      start.result.outcome._tag === "run-joined" &&
      join.result.outcome._tag === "run-joined" &&
      join.result.outcome.runId === start.result.outcome.runId,
  };
});

it.effect(
  "[control:sc-runnow-reads-bounded] a Run now that starts a pass and one that joins it read the same data rows for 60 and 600 sources, 50 and 500 records and 50 and 500 runs",
  () =>
    Effect.gen(function* () {
      const small = yield* runNowRowsAt("small");
      const large = yield* runNowRowsAt("large");
      expect({ joined: small.joinedStartedBatch, large }).toEqual({ joined: true, large: small });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-runnow-empty] Run now with an empty pool ends its pass as done at the first claim and publishes the wake batch with 0 inputs",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-runnow-empty");
      yield* enableNightly(f);
      const requested = yield* runNow(f, "run");
      if (requested.outcome._tag !== "run-joined") throw new Error("Expected a wake batch");
      const claim = yield* f.ledger.claim(f.env, claimRequest);
      const claimedAt = yield* relayIsoOf(f.actor.accountId);
      const { head } = yield* f.ledger.binding(f.env, null);
      const wake = yield* f.ledger.query(f.actor, { _tag: "run", runId: requested.outcome.runId });
      expect({
        claim,
        passes: yield* passStatesOf(f.actor.accountId),
        wake:
          wake._tag === "run"
            ? { state: wake.run.state, inputCount: wake.run.inputCount }
            : wake._tag,
      }).toEqual({
        claim: { _tag: "nothing-due", nextDueAt: nextMidnightUtc(claimedAt) },
        passes: [{ _tag: "done" }],
        wake: { state: { _tag: "published", publishedAt: head }, inputCount: 0 },
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-runnow-join] Run now during a pass with no open batch adds one pending wake batch to that pass, also after the pass published a batch, and the next Run now joins that batch",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-runnow-join");
      const db = yield* RelayDb.RelayDb;
      const { projectB } = yield* linkSecondEnvironment(f, "pass-runnow-join");
      yield* seedPassSources(f, [{ id: "b-work", project: projectB }]);
      yield* enableNightly(f);
      yield* clearNightlyWitness(f.actor.accountId);
      const nightly = yield* f.ledger.claim(f.env, claimRequest);
      const first = yield* runNow(f, "first");
      const second = yield* runNow(f, "second");
      const passes = yield* db
        .select({
          passId: Tables.relayScPasses.passId,
          joinedRequests: Tables.relayScPasses.joinedRequests,
        })
        .from(Tables.relayScPasses)
        .where(eq(Tables.relayScPasses.accountId, f.actor.accountId));
      const batches = yield* db
        .select({
          runId: Tables.relayScRuns.runId,
          passId: Tables.relayScRuns.passId,
          joinedRequests: Tables.relayScRuns.joinedRequests,
        })
        .from(Tables.relayScRuns)
        .where(eq(Tables.relayScRuns.accountId, f.actor.accountId));
      const g = yield* setupCapture("pass-runnow-join-after-batch");
      yield* seedPassSources(
        g,
        Array.from({ length: 33 }, (_, index) => ({ id: `fit-${String(index).padStart(2, "0")}` })),
      );
      yield* enableNightly(g);
      yield* runNow(g, "start");
      const published = yield* claimedBy(g);
      yield* publishOutcomes(g, published, "processed", "published");
      const afterBatch = yield* runNow(g, "after-batch");
      const pending = (yield* runsOf(g.actor.accountId)).filter(
        (run) => run.state._tag === "pending",
      );
      const [gPass] = yield* db
        .select({ passId: Tables.relayScPasses.passId })
        .from(Tables.relayScPasses)
        .where(eq(Tables.relayScPasses.accountId, g.actor.accountId));
      const passId = passes[0]?.passId;
      const wake = batches[0]?.runId;
      const pendingWake = { _tag: "pending", reason: "no-eligible-environment" };
      const joined = { _tag: "run-joined", runId: wake, state: pendingWake, passId };
      expect({
        nightly: nightly._tag,
        first: first.outcome,
        second: second.outcome,
        passes,
        batches,
        afterBatch: afterBatch.outcome,
        pending: pending.length,
      }).toEqual({
        nightly: "nothing-due",
        first: joined,
        second: joined,
        passes: [{ passId, joinedRequests: 2 }],
        batches: [{ runId: wake, passId, joinedRequests: 1 }],
        afterBatch: {
          _tag: "run-joined",
          runId: pending[0]?.runId,
          state: pendingWake,
          passId: gPass?.passId,
        },
        pending: 1,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-cancelled-not-attempt] an input cancelled when day dream turns off is selected again by a Run now pass on the same night",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-cancelled");
      const db = yield* RelayDb.RelayDb;
      yield* seedPassSources(f, [{ id: "held" }]);
      yield* enableNightly(f);
      yield* runNow(f, "first");
      const first = yield* claimedBy(f);
      yield* setRoutine(f, "off", false);
      yield* setRoutine(f, "on", true);
      yield* runNow(f, "again");
      yield* allowNextBatch(f.actor.accountId);
      const again = yield* f.ledger.claim(f.env, claimRequest);
      const nights = yield* db
        .select({ nightKey: Tables.relayScPasses.nightKey })
        .from(Tables.relayScPasses)
        .where(eq(Tables.relayScPasses.accountId, f.actor.accountId));
      expect({
        first: ids(first.inputs),
        again: again._tag === "claimed" ? ids(again.inputs) : again._tag,
        passes: nights.length,
        nightKeys: new Set(nights.map((row) => row.nightKey)).size,
      }).toEqual({ first: ["held"], again: ["held"], passes: 2, nightKeys: 1 });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-turnoff] turning day dream off cancels the running pass, its claimed batch and a legacy open run, and gives their unresolved inputs cancelled with reason disabled",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-turnoff");
      yield* seedPassSources(f, [{ id: "held" }]);
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const batch = yield* claimedBy(f);
      yield* seedLegacyOpenRun(f.actor.accountId);
      yield* setRoutine(f, "off", false);
      const states = new Map(
        (yield* runsOf(f.actor.accountId)).map((run) => [run.runId, run.state]),
      );
      expect({
        passes: yield* passStatesOf(f.actor.accountId),
        runs: states.size,
        batch: states.get(batch.run.runId),
        legacy: states.get("legacy-run"),
        inputs: (yield* inputRowsOf(f.actor.accountId)).map(
          ({ sourceUnitId, outcome, reason }) => ({ sourceUnitId, outcome, reason }),
        ),
      }).toEqual({
        passes: [{ _tag: "cancelled" }],
        runs: 2,
        batch: { _tag: "cancelled", remainingInputs: 1 },
        legacy: { _tag: "cancelled", remainingInputs: 1 },
        inputs: [
          { sourceUnitId: "held", outcome: "cancelled", reason: "disabled" },
          { sourceUnitId: "legacy-input", outcome: "cancelled", reason: "disabled" },
        ],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-turn-on-witness] day dream turned on after the slot of that day cancels a legacy open run and starts no pass before the next slot, and Run now still starts one at once",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-turn-on");
      yield* seedPassSources(f, [{ id: "recent" }]);
      yield* seedLegacyOpenRun(f.actor.accountId);
      yield* enableNightly(f);
      const turnedOnAt = yield* relayIsoOf(f.actor.accountId);
      const legacy = (yield* runsOf(f.actor.accountId)).find(
        (run) => run.runId === "legacy-run",
      )?.state;
      const nightly = yield* f.ledger.claim(f.env, claimRequest);
      const passesBeforeRunNow = yield* passStatesOf(f.actor.accountId);
      yield* runNow(f, "run");
      const manual = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        legacy,
        nightly,
        passesBeforeRunNow,
        manual: manual._tag === "claimed" ? ids(manual.inputs) : manual._tag,
      }).toEqual({
        legacy: { _tag: "cancelled", remainingInputs: 1 },
        nightly: { _tag: "nothing-due", nextDueAt: nextMidnightUtc(turnedOnAt) },
        passesBeforeRunNow: [],
        manual: ["recent"],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-turn-on-stale-runnow] turning day dream on stops a Run now pass of an earlier night, so no batch takes a capture from its old window before the next slot",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-turn-on-stale");
      const db = yield* RelayDb.RelayDb;
      yield* runNow(f, "while-off");
      const requestedAt = yield* relayIsoOf(f.actor.accountId);
      yield* db
        .update(Tables.relayScPasses)
        .set({
          nightKey: "UTC:2000-01-01",
          windowFrom: isoBefore(requestedAt, 20 * DAY_MS),
          windowTo: isoBefore(requestedAt, 13 * DAY_MS),
        })
        .where(eq(Tables.relayScPasses.accountId, f.actor.accountId));
      yield* seedPassSources(f, [{ id: "old", ageMs: 15 * DAY_MS }]);
      yield* enableNightly(f);
      const turnedOnAt = yield* relayIsoOf(f.actor.accountId);
      const claim = yield* f.ledger.claim(f.env, claimRequest);
      expect({ claim, passes: yield* passStatesOf(f.actor.accountId) }).toEqual({
        claim: { _tag: "nothing-due", nextDueAt: nextMidnightUtc(turnedOnAt) },
        passes: [{ _tag: "stopped", reason: "replaced" }],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pass-schedule-change] a time zone change after the slot of that day while day dream is on starts no second pass on that date",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pass-schedule-change");
      yield* seedPassSources(f, [{ id: "fails" }]);
      yield* enableNightly(f);
      yield* clearNightlyWitness(f.actor.accountId);
      const night = yield* claimedBy(f);
      yield* publishOutcomes(f, night, "failed", "night");
      yield* allowNextBatch(f.actor.accountId);
      yield* setRoutine(f, "zone", true, { localTime: "00:00", timeZone: "Atlantic/Reykjavik" });
      const changedAt = yield* relayIsoOf(f.actor.accountId);
      const afterChange = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        afterChange,
        passes: yield* passStatesOf(f.actor.accountId),
        attempts: (yield* inputRowsOf(f.actor.accountId)).length,
      }).toEqual({
        afterChange: { _tag: "nothing-due", nextDueAt: nextMidnightUtc(changedAt) },
        passes: [{ _tag: "done" }],
        attempts: 1,
      });
    }).pipe(Effect.provide(testLayer)),
);

type RecordsQuery = Extract<Sc.AccountQuery, { readonly _tag: "records" }>;
interface RecordsPage {
  readonly records: ReadonlyArray<Sc.SharedRecord>;
  readonly next: Sc.RecordId | null;
}
type SeedState = "active" | "superseded" | "deleted";
interface SeedRecord {
  readonly record: Sc.SharedRecord;
  readonly project: Sc.SharedProjectId | null;
  readonly state: SeedState;
}

const uuidAt = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const SCOPED_KINDS = ["memory", "correction", "review-item"] as const;
const PROJECT_KINDS = ["accepted-plan", "plan-proposal", "progress", "working-snapshot"] as const;

const scopedBody = (
  kind: (typeof SCOPED_KINDS)[number],
  project: Sc.SharedProjectId | null,
  text: string,
): typeof Sc.SharedRecordBody.Encoded => {
  const scope =
    project === null
      ? ({ _tag: "personal" } as const)
      : ({ _tag: "project", sharedProjectId: project } as const);
  switch (kind) {
    case "memory":
      return { _tag: kind, scope, claim: text, basis: "owner-input", evidence: [] };
    case "correction":
      return { _tag: kind, scope, statement: text, supersedes: null };
    case "review-item":
      return {
        _tag: kind,
        reason: "uncertain-scope",
        scope,
        candidate: text,
        sources: [],
        contests: null,
      };
  }
};

const projectBody = (
  kind: (typeof PROJECT_KINDS)[number],
  project: Sc.SharedProjectId,
  text: string,
): typeof Sc.SharedRecordBody.Encoded => {
  switch (kind) {
    case "accepted-plan":
      return {
        _tag: kind,
        sharedProjectId: project,
        items: [{ key: "a", text }],
        fromProposal: null,
      };
    case "plan-proposal":
      return {
        _tag: kind,
        sharedProjectId: project,
        baseAccepted: null,
        items: [{ key: "a", text }],
        evidence: [],
      };
    case "progress":
      return {
        _tag: kind,
        sharedProjectId: project,
        planItemKey: "a",
        state: "in-progress",
        evidenceClass: "agent-self-report",
        evidence: [],
      };
    case "working-snapshot":
      return {
        _tag: kind,
        workScope: {
          workScopeId: `work-${text}`,
          sharedProjectId: project,
          environmentId: "seed-env",
          threadId: null,
          branch: "main",
          label: text,
        },
        summary: text,
        covers: [],
        gaps: [],
        acceptedPlan: null,
      };
  }
};

const seedRecord = (
  recordId: string,
  body: typeof Sc.SharedRecordBody.Encoded,
  project: Sc.SharedProjectId | null,
  state: SeedState,
): SeedRecord => ({
  record: decodeRecord({
    recordId,
    revision: 1,
    changedAt: 1,
    author: { _tag: "routine", runId: "seed-run", claimEpoch: 1 },
    body,
  }),
  project,
  state,
});

const seedRecords = Effect.fn("SharedContextLedgerTest.seedRecords")(function* (
  accountId: string,
  seed: ReadonlyArray<SeedRecord>,
) {
  if (seed.length === 0) return;
  const db = yield* RelayDb.RelayDb;
  yield* db.insert(Tables.relayScRecords).values(
    seed.map(({ record, project, state }) => ({
      accountId,
      recordId: record.recordId,
      kind: record.body._tag,
      revision: record.revision,
      sharedProjectId: project,
      body: state === "deleted" ? null : record.body,
      author: record.author,
      state,
      changedAt: record.changedAt,
    })),
  );
});

const dataRowsOf = Effect.fn("SharedContextLedgerTest.dataRowsOf")(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
) {
  const dataRows = yield* PgliteRelayDb.WireDataRows;
  const before = yield* Ref.get(dataRows);
  const result = yield* read;
  return { result, rows: (yield* Ref.get(dataRows)) - before };
});

const recordsPageRows = Effect.fn("SharedContextLedgerTest.recordsPageRows")(function* (
  count: number,
  limit: number,
) {
  const f = yield* setupCapture(`records-rows-${count}-${limit}`);
  yield* seedRecords(
    f.actor.accountId,
    Array.from({ length: count }, (_, index) =>
      seedRecord(
        uuidAt(index),
        scopedBody("memory", f.projectId, `memory ${index}`),
        f.projectId,
        "active",
      ),
    ),
  );
  const { result, rows } = yield* dataRowsOf(
    f.ledger.query(f.actor, {
      _tag: "records",
      sharedProjectId: null,
      kinds: [],
      after: null,
      limit,
    }),
  );
  if (result._tag !== "records") throw new Error(`Expected records, received ${result._tag}`);
  return { count, limit, rows, records: result.records.length, next: result.next };
});

it.effect(
  "[control:sc-records-reads-bounded] a records page reads at most min(limit, 500) + 1 record rows",
  () =>
    Effect.gen(function* () {
      const empty = yield* recordsPageRows(0, 50);
      const pages = [];
      for (const [count, limit] of [
        [49, 50],
        [50, 50],
        [51, 50],
        [500, 50],
        [502, 1000],
      ] as const) {
        const page = yield* recordsPageRows(count, limit);
        pages.push({ ...page, rows: page.rows - empty.rows });
      }
      expect({ empty: [empty.records, empty.next], pages }).toEqual({
        empty: [0, null],
        pages: [
          { count: 49, limit: 50, rows: 49, records: 49, next: null },
          { count: 50, limit: 50, rows: 50, records: 50, next: null },
          { count: 51, limit: 50, rows: 51, records: 50, next: uuidAt(49) },
          { count: 500, limit: 50, rows: 51, records: 50, next: uuidAt(49) },
          { count: 502, limit: 1000, rows: 501, records: 500, next: uuidAt(499) },
        ],
      });
    }).pipe(Effect.provide(testLayer)),
);

const oldRecordsFilter = (seed: ReadonlyArray<SeedRecord>, query: RecordsQuery): RecordsPage => {
  const records = seed
    .filter(
      (item) =>
        item.state === "active" &&
        (query.sharedProjectId === null ||
          item.project === null ||
          item.project === query.sharedProjectId) &&
        (query.kinds.length === 0 || query.kinds.includes(item.record.body._tag)) &&
        (query.after === null || item.record.recordId > query.after),
    )
    .map((item) => item.record)
    .sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0));
  const page = records.slice(0, Math.min(query.limit, 500));
  return {
    records: page,
    next: records.length > page.length ? (page.at(-1)?.recordId ?? null) : null,
  };
};

const walkRecords = <E>(
  filter: Pick<RecordsQuery, "sharedProjectId" | "kinds">,
  limit: number,
  read: (query: RecordsQuery) => Effect.Effect<RecordsPage, E>,
) =>
  Effect.gen(function* () {
    const pages: RecordsPage[] = [];
    let after: Sc.RecordId | null = null;
    do {
      const page: RecordsPage = yield* read({ _tag: "records", ...filter, after, limit });
      pages.push(page);
      after = page.next;
    } while (after !== null && pages.length <= 1000);
    return pages;
  });

it.effect(
  "[control:sc-records-keyset-equivalent] keyset pages match the old filter over both scopes, every kind and the limit edges",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("records-keyset");
      const other = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "other-project",
          command: { _tag: "create-shared-project", name: "Other project" },
        }),
      );
      const otherRef = other.outcome._tag === "applied" ? other.outcome.refs[0] : undefined;
      if (otherRef?._tag !== "shared-project") throw new Error("Expected the other project");
      const projects = [f.projectId, otherRef.sharedProjectId];
      const shapes = [
        ...SCOPED_KINDS.flatMap((kind) =>
          [null, ...projects].map((project) => ({
            project,
            body: (text: string) => scopedBody(kind, project, text),
          })),
        ),
        ...PROJECT_KINDS.flatMap((kind) =>
          projects.map((project) => ({
            project,
            body: (text: string) => projectBody(kind, project, text),
          })),
        ),
      ];
      const states = ["active", "superseded", "active", "deleted"] as const;
      const total = shapes.length * states.length;
      const seed = shapes.flatMap((shape, shapeIndex) =>
        states.map((state, stateIndex) => {
          const index = shapeIndex * states.length + stateIndex;
          return seedRecord(
            uuidAt((index * 37) % total),
            shape.body(`record ${index}`),
            shape.project,
            state,
          );
        }),
      );
      yield* seedRecords(f.actor.accountId, seed);
      const kindSets: ReadonlyArray<ReadonlyArray<Sc.SharedRecordKind>> = [
        [],
        ...[...SCOPED_KINDS, ...PROJECT_KINDS].map((kind) => [kind]),
        ["memory", "plan-proposal"],
      ];
      const projectFilters = [
        null,
        ...projects,
        yield* decodeSharedProjectId("project-without-records"),
      ];
      const readLedger = (query: RecordsQuery) =>
        f.ledger.query(f.actor, query).pipe(
          Effect.map((result): RecordsPage => {
            if (result._tag !== "records") throw new Error(`Expected records, got ${result._tag}`);
            return { records: result.records, next: result.next };
          }),
        );
      const actual: Record<string, ReadonlyArray<RecordsPage>> = {};
      const expected: Record<string, ReadonlyArray<RecordsPage>> = {};
      for (const sharedProjectId of projectFilters) {
        for (const kinds of kindSets) {
          const filter = { sharedProjectId, kinds };
          const all = oldRecordsFilter(seed, {
            _tag: "records",
            ...filter,
            after: null,
            limit: 500,
          });
          const matching = all.records.length;
          const limits = new Set([1, matching - 1, matching, matching + 1, 501]);
          for (const limit of [...limits].filter((value) => value > 0)) {
            const key = `${sharedProjectId ?? "any"}/${kinds.join("+") || "all"}/${limit}`;
            actual[key] = yield* walkRecords(filter, limit, readLedger);
            expected[key] = yield* walkRecords(filter, limit, (query) =>
              Effect.succeed(oldRecordsFilter(seed, query)),
            );
          }
        }
      }
      const count = (key: string) => expected[key]?.flatMap((page) => page.records).length;
      expect({
        pagesAtLimitOne: expected["any/all/1"]?.length,
        active: count("any/all/501"),
        accountScopeUnderProjectFilter: count("project-without-records/all/501"),
      }).toEqual({ pagesAtLimitOne: 34, active: 34, accountScopeUnderProjectFilter: 6 });
      expect(actual).toEqual(expected);
    }).pipe(Effect.provide(testLayer)),
);

const recordIdsRows = Effect.fn("SharedContextLedgerTest.recordIdsRows")(function* (count: number) {
  const f = yield* setupCapture(`record-ids-rows-${count}`);
  const other = yield* setupCapture(`record-ids-other-${count}`);
  const states: ReadonlyArray<SeedState> = ["active", "superseded", "deleted"];
  yield* seedRecords(
    f.actor.accountId,
    Array.from({ length: count }, (_, index) =>
      seedRecord(
        uuidAt(index),
        scopedBody("memory", f.projectId, `memory ${index}`),
        f.projectId,
        states[index] ?? "active",
      ),
    ),
  );
  yield* seedRecords(other.actor.accountId, [
    seedRecord(uuidAt(count), scopedBody("memory", null, "other account"), null, "active"),
  ]);
  const read = (recordIds: ReadonlyArray<string>) =>
    dataRowsOf(
      f.ledger.query(f.actor, {
        _tag: "record-ids",
        recordIds: recordIds.map((recordId) => Sc.RecordId.make(recordId)),
      }),
    );
  const missing = yield* read([uuidAt(count + 1)]);
  const asked = [0, 1, 2, 3, count, count + 1].map(uuidAt);
  const { result, rows } = yield* read([...asked, ...asked]);
  const capped = yield* read(
    Array.from({ length: Sc.RECORD_IDS_LIMIT }, (_, index) => uuidAt(index)),
  );
  if (result._tag !== "records" || capped.result._tag !== "records")
    throw new Error(`Expected records, received ${result._tag}`);
  return {
    count,
    recordRows: rows - missing.rows,
    records: result.records.map((record) => record.recordId),
    next: result.next,
    cappedRecordRows: capped.rows - missing.rows,
  };
});

it.effect(
  "[control:sc-record-ids-reads-bounded] a record-ids query reads only the asked active records of the account, at most one row for each id",
  () =>
    Effect.gen(function* () {
      const small = yield* recordIdsRows(50);
      const large = yield* recordIdsRows(500);
      const expected = {
        recordRows: 2,
        records: [uuidAt(0), uuidAt(3)],
        next: null,
        cappedRecordRows: Sc.RECORD_IDS_LIMIT - 2,
      };
      expect([small, large]).toEqual([
        { count: 50, ...expected },
        { count: 500, ...expected },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

const SEED_EPOCH_MS = Date.UTC(2026, 0, 1);
const HOUR_MS = 3_600_000;
const seedIso = (offsetMs: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(SEED_EPOCH_MS + offsetMs));

interface SeededPass {
  readonly passId: string;
  readonly state: Sc.PassState;
  readonly atMs: number;
  readonly batches: number;
  readonly wake: boolean;
}

const SEEDED_BATCH_INPUTS = [
  { sourceUnitId: "unit-processed", outcome: "processed" },
  { sourceUnitId: "unit-failed", outcome: "failed", outcomeReason: "generation-failed" },
  {
    sourceUnitId: "unit-skipped",
    outcome: "ineligible",
    outcomeReason: "budget",
    outcomeDetail: "too-large",
  },
  { sourceUnitId: "unit-cancelled", outcome: "cancelled", outcomeReason: "disabled" },
  { sourceUnitId: "unit-held" },
] as const;

const batchIdOf = (passId: string, index: number) =>
  `${passId}-batch-${String(index).padStart(3, "0")}`;

const seedPasses = Effect.fn("SharedContextLedgerTest.seedPasses")(function* (
  accountId: string,
  passes: ReadonlyArray<SeededPass>,
) {
  const db = yield* RelayDb.RelayDb;
  yield* db.insert(Tables.relayScPasses).values(
    passes.map((pass) => ({
      accountId,
      passId: pass.passId,
      purpose: "day-dream" as const,
      dueKey: `manual:${pass.passId}`,
      nightKey: "UTC:2026-01-01",
      windowFrom: seedIso(pass.atMs - 7 * DAY_MS),
      windowTo: seedIso(pass.atMs),
      total: 40,
      state: pass.state,
      joinedRequests: 1,
      requestedAt: seedIso(pass.atMs),
      changedAt: 1,
    })),
  );
  const batchIds = passes.flatMap((pass) =>
    Array.from({ length: pass.batches }, (_, index) => ({
      pass,
      runId: batchIdOf(pass.passId, index),
      requestedAt: seedIso(pass.atMs + (index + 1) * 1000),
    })),
  );
  yield* db.insert(Tables.relayScRuns).values([
    ...batchIds.map(({ pass, runId, requestedAt }) => ({
      accountId,
      runId,
      purpose: "day-dream" as const,
      dueKey: `followup:${runId}`,
      state: { _tag: "published", publishedAt: 1 } as const,
      changedAt: 1,
      requestedAt,
      passId: pass.passId,
    })),
    ...passes
      .filter((pass) => pass.wake)
      .map((pass) => ({
        accountId,
        runId: `${pass.passId}-wake`,
        purpose: "day-dream" as const,
        dueKey: `manual:${pass.passId}`,
        state: { _tag: "pending", reason: "no-eligible-environment" } as const,
        changedAt: 1,
        requestedAt: seedIso(pass.atMs + (pass.batches + 1) * 1000),
        passId: pass.passId,
      })),
  ]);
  if (batchIds.length > 0)
    yield* db
      .insert(Tables.relayScRunInputs)
      .values(
        batchIds.flatMap(({ runId }) =>
          SEEDED_BATCH_INPUTS.map((input) => ({ accountId, runId, ...input })),
        ),
      );
});

const OVERVIEW_TABLES = [
  ["records", 50, 500],
  ["deletions", 50, 500],
  ["runs", 50, 500],
  ["deleted projects", 50, 500],
  ["unresolved run inputs", 50, 500],
  ["other accounts' sync cursors", 50, 500],
  ["passes", 50, 500],
  ["batches per pass", 5, 50],
  ["batches per pass while Day dream is on", 5, 50],
] as const;

const overviewWith = Effect.fn("SharedContextLedgerTest.overviewWith")(function* (
  table: (typeof OVERVIEW_TABLES)[number][0],
  count: number,
) {
  const f = yield* setupCapture(`overview-${table.replaceAll(" ", "-")}-${count}`);
  const db = yield* RelayDb.RelayDb;
  const accountId = f.actor.accountId;
  switch (table) {
    case "records":
      yield* seedRecords(accountId, [
        ...Array.from({ length: count }, (_, index) =>
          index % 2 === 0
            ? seedRecord(
                uuidAt(index),
                scopedBody("review-item", f.projectId, `review ${index}`),
                f.projectId,
                "active",
              )
            : seedRecord(
                uuidAt(index),
                projectBody("plan-proposal", f.projectId, `proposal ${index}`),
                f.projectId,
                "active",
              ),
        ),
        seedRecord(
          uuidAt(count),
          scopedBody("review-item", f.projectId, "resolved"),
          f.projectId,
          "superseded",
        ),
      ]);
      break;
    case "deletions":
      yield* db.insert(Tables.relayScSharedProjects).values(
        Array.from({ length: count / 2 }, (_, index) => ({
          accountId,
          sharedProjectId: `deleted-project-${index * 2 + 1}`,
          name: `Deleted project ${index * 2 + 1}`,
          deletedAt: 1,
          changedAt: 1,
        })),
      );
      yield* db.insert(Tables.relayScDeletions).values(
        Array.from({ length: count }, (_, index) => ({
          accountId,
          deletionId: `deletion-${String(index).padStart(4, "0")}`,
          scope:
            index % 2 === 0
              ? { _tag: "record" as const, recordId: uuidAt(index) }
              : { _tag: "shared-project" as const, sharedProjectId: `deleted-project-${index}` },
          state: "purged" as const,
          changedAt: index + 1,
        })),
      );
      break;
    case "runs":
      yield* db.insert(Tables.relayScRuns).values(
        Array.from({ length: count }, (_, index) => ({
          accountId,
          runId: `run-${String(index).padStart(4, "0")}`,
          purpose: "day-dream" as const,
          dueKey: `manual:seed-${index}`,
          state: { _tag: "cancelled", remainingInputs: 0 } as const,
          changedAt: 1,
          requestedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 0, 1) + index * 1000)),
        })),
      );
      break;
    case "deleted projects":
      yield* db.insert(Tables.relayScSharedProjects).values(
        Array.from({ length: count }, (_, index) => ({
          accountId,
          sharedProjectId: `deleted-project-${index}`,
          name: `Deleted project ${index}`,
          deletedAt: 1,
          changedAt: 1,
        })),
      );
      break;
    case "unresolved run inputs":
      yield* db.insert(Tables.relayScRuns).values({
        accountId,
        runId: "run-with-backlog",
        purpose: "day-dream",
        dueKey: "followup:seed",
        state: { _tag: "pending", reason: "no-eligible-environment" },
        changedAt: 1,
        requestedAt: "2026-01-01T00:00:00.000Z",
      });
      yield* db.insert(Tables.relayScRunInputs).values(
        Array.from({ length: count + 2 }, (_, index) => ({
          accountId,
          runId: "run-with-backlog",
          sourceUnitId: `unit-${String(index).padStart(4, "0")}`,
          ...(index < 2
            ? { outcome: "ineligible" as const, outcomeReason: "echo-origin" as const }
            : {}),
        })),
      );
      break;
    case "other accounts' sync cursors":
      yield* db.insert(Tables.relayScEnvironmentSync).values(
        Array.from({ length: count }, (_, index) => ({
          accountId: `other-account-${index}`,
          environmentId: f.env.environmentId,
          bindingId: f.env.credentialId,
          epoch: 1,
          revision: index + 1,
          receivedAt: "2026-01-01T00:00:00.000Z",
        })),
      );
      yield* f.ledger.binding(f.env, cursorOf(yield* f.ledger.binding(f.env, null)));
      break;
    case "passes":
      yield* seedPasses(
        accountId,
        Array.from({ length: count }, (_, index) => ({
          passId: `pass-${String(index).padStart(4, "0")}`,
          state: { _tag: "done" } as const,
          atMs: index * HOUR_MS,
          batches: 1,
          wake: false,
        })),
      );
      break;
    case "batches per pass":
    case "batches per pass while Day dream is on":
      if (table === "batches per pass while Day dream is on") yield* enableNightly(f);
      yield* seedPasses(
        accountId,
        Array.from({ length: 4 }, (_, index) => ({
          passId: `pass-${index}`,
          state: index === 3 ? ({ _tag: "running" } as const) : ({ _tag: "done" } as const),
          atMs: index * HOUR_MS,
          batches: count,
          wake: index === 3,
        })),
      );
      break;
  }
  const { result, rows } = yield* dataRowsOf(f.ledger.query(f.actor, { _tag: "overview" }));
  if (result._tag !== "overview") throw new Error(`Expected the overview, received ${result._tag}`);
  const overview = result.overview;
  const batchesPerPass = overview.passes?.map((pass) => ({
    passId: pass.passId,
    batches: pass.batches,
    outcomes: pass.outcomes,
    openBatch: pass.openBatch,
  }));
  const nextBatchAt = overview.passes?.[0]?.nextBatchAt;
  return {
    rows,
    shape: {
      records: { reviewItems: overview.reviewItems, planProposals: overview.planProposals },
      deletions: {
        shown: overview.deletions.length,
        newest: [overview.deletions[0]?.deletionId, overview.deletions[0]?.label],
        labelled: overview.deletions.filter((deletion) => deletion.label !== undefined).length,
        omitted: overview.omitted?.deletions,
      },
      runs: {
        shown: overview.runs.length,
        newest: overview.runs[0]?.runId,
        older: overview.olderRunCount,
        olderWithoutPass: overview.olderRunCountWithoutPass,
      },
      "deleted projects": { projects: overview.sharedProjects.map((project) => project.name) },
      "unresolved run inputs": {
        inputCount: overview.runs[0]?.inputCount,
        outcomes: overview.runs[0]?.inputOutcomes,
      },
      "other accounts' sync cursors": {
        synced: overview.environments.map((environment) => environment.sync?.revision),
      },
      passes: {
        shown: overview.passes?.length,
        newest: overview.passes?.[0],
        oldestShown: overview.passes?.at(-1)?.passId,
      },
      "batches per pass": { passes: batchesPerPass, nextBatchAt },
      "batches per pass while Day dream is on": {
        passes: batchesPerPass,
        nextBatchAt: nextBatchAt === overview.readAt ? "the overview read time" : nextBatchAt,
      },
    }[table],
  };
});

const eachOutcome = (count: number) => ({
  processed: count,
  failed: count,
  ineligible: count,
  cancelled: count,
});

const passesWithBatches = (batches: number, wakeReason: Sc.RunPendingReason) => [
  {
    passId: "pass-3",
    batches: batches + 1,
    outcomes: eachOutcome(batches),
    openBatch: { runId: "pass-3-wake", state: { _tag: "pending", reason: wakeReason } },
  },
  ...["pass-2", "pass-1", "pass-0"].map((passId) => ({
    passId,
    batches,
    outcomes: eachOutcome(batches),
    openBatch: undefined,
  })),
];

const newestDonePass = (index: number) => {
  const passId = `pass-${String(index).padStart(4, "0")}`;
  return {
    passId,
    purpose: "day-dream",
    dueKey: `manual:${passId}`,
    state: { _tag: "done" },
    requestedAt: seedIso(index * HOUR_MS),
    total: 40,
    outcomes: eachOutcome(1),
    batches: 1,
    joinedRequests: 1,
  };
};

it.effect(
  "[control:sc-overview-reads-bounded] the overview reads the same rows from each growing table at a small and a large size, passes and batches per pass among them",
  () =>
    Effect.gen(function* () {
      const skippedOutcomes = ["unit-0000", "unit-0001"].map((sourceUnitId) => ({
        input: { sourceUnitId },
        outcome: "ineligible",
        reason: "echo-origin",
      }));
      const results = [];
      for (const [table, smallCount, largeCount] of OVERVIEW_TABLES) {
        const small = yield* overviewWith(table, smallCount);
        const large = yield* overviewWith(table, largeCount);
        results.push({
          table,
          extraRowsWhenLarge: large.rows - small.rows,
          small: small.shape,
          large: large.shape,
        });
      }
      expect(results).toEqual([
        {
          table: "records",
          extraRowsWhenLarge: 0,
          small: { reviewItems: 25, planProposals: 25 },
          large: { reviewItems: 250, planProposals: 250 },
        },
        {
          table: "deletions",
          extraRowsWhenLarge: 0,
          small: {
            shown: 50,
            newest: ["deletion-0049", "Deleted project 49"],
            labelled: 25,
            omitted: 0,
          },
          large: {
            shown: 50,
            newest: ["deletion-0499", "Deleted project 499"],
            labelled: 25,
            omitted: 450,
          },
        },
        {
          table: "runs",
          extraRowsWhenLarge: 0,
          small: { shown: 20, newest: "run-0049", older: 30, olderWithoutPass: 30 },
          large: { shown: 20, newest: "run-0499", older: 480, olderWithoutPass: 480 },
        },
        {
          table: "deleted projects",
          extraRowsWhenLarge: 0,
          small: { projects: ["overview-deleted-projects-50"] },
          large: { projects: ["overview-deleted-projects-500"] },
        },
        {
          table: "unresolved run inputs",
          extraRowsWhenLarge: 0,
          small: { inputCount: 52, outcomes: skippedOutcomes },
          large: { inputCount: 502, outcomes: skippedOutcomes },
        },
        {
          table: "other accounts' sync cursors",
          extraRowsWhenLarge: 0,
          small: { synced: [4] },
          large: { synced: [4] },
        },
        {
          table: "passes",
          extraRowsWhenLarge: 0,
          small: { shown: 20, newest: newestDonePass(49), oldestShown: "pass-0030" },
          large: { shown: 20, newest: newestDonePass(499), oldestShown: "pass-0480" },
        },
        {
          table: "batches per pass",
          extraRowsWhenLarge: 0,
          small: { passes: passesWithBatches(5, "routine-disabled"), nextBatchAt: undefined },
          large: { passes: passesWithBatches(50, "routine-disabled"), nextBatchAt: undefined },
        },
        {
          table: "batches per pass while Day dream is on",
          extraRowsWhenLarge: 0,
          small: {
            passes: passesWithBatches(5, "no-eligible-environment"),
            nextBatchAt: "the overview read time",
          },
          large: {
            passes: passesWithBatches(50, "no-eligible-environment"),
            nextBatchAt: "the overview read time",
          },
        },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-overview-hides-waiting-batch] the overview leaves out a pass batch that waits, keeps a published batch with its pass id, and counts the older runs with and without a pass",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("overview-waiting-batch");
      const db = yield* RelayDb.RelayDb;
      const accountId = f.actor.accountId;
      yield* db.insert(Tables.relayScRuns).values(
        Array.from({ length: 3 }, (_, index) => ({
          accountId,
          runId: `legacy-${index}`,
          purpose: "day-dream" as const,
          dueKey: `manual:legacy-${index}`,
          state: { _tag: "cancelled", remainingInputs: 0 } as const,
          changedAt: 1,
          requestedAt: seedIso(index * 1000 - DAY_MS),
        })),
      );
      yield* seedPasses(accountId, [
        { passId: "pass-done", state: { _tag: "done" }, atMs: 0, batches: 22, wake: false },
        {
          passId: "pass-running",
          state: { _tag: "running" },
          atMs: HOUR_MS,
          batches: 1,
          wake: true,
        },
      ]);
      const result = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (result._tag !== "overview") throw new Error("Expected the account overview");
      const { overview } = result;
      expect({
        runs: overview.runs.map((run) => [run.runId, run.passId ?? null, run.state._tag]),
        olderRunCount: overview.olderRunCount,
        olderRunCountWithoutPass: overview.olderRunCountWithoutPass,
        passes: overview.passes?.map((pass) => [
          pass.passId,
          pass.state._tag,
          pass.openBatch?.runId ?? null,
        ]),
      }).toEqual({
        runs: [
          ["pass-running-batch-000", "pass-running", "published"],
          ...Array.from({ length: 19 }, (_, index) => [
            batchIdOf("pass-done", 21 - index),
            "pass-done",
            "published",
          ]),
        ],
        olderRunCount: 6,
        olderRunCountWithoutPass: 3,
        passes: [
          ["pass-running", "running", "pass-running-wake"],
          ["pass-done", "done", null],
        ],
      });
    }).pipe(Effect.provide(testLayer)),
);

const queriedPassId = Schema.decodeSync(Sc.DayDreamPassId)("pass-queried");

const passQueryAt = Effect.fn("SharedContextLedgerTest.passQueryAt")(function* (
  batches: number,
  routine: "off" | "on",
) {
  const f = yield* setupCapture(`pass-query-${batches}-routine-${routine}`);
  const db = yield* RelayDb.RelayDb;
  const accountId = f.actor.accountId;
  if (routine === "on") yield* enableNightly(f);
  yield* seedPasses(accountId, [
    { passId: "pass-other", state: { _tag: "done" }, atMs: 0, batches, wake: false },
    { passId: "pass-queried", state: { _tag: "running" }, atMs: HOUR_MS, batches, wake: true },
  ]);
  const firstBatch = and(
    eq(Tables.relayScRuns.accountId, accountId),
    eq(Tables.relayScRuns.runId, batchIdOf("pass-queried", 0)),
  );
  yield* db
    .update(Tables.relayScRuns)
    .set({ startedAt: sql`clock_timestamp() - interval '10 seconds'` })
    .where(firstBatch);
  const [started] = yield* db
    .select({
      ms: sql<number>`floor(extract(epoch FROM ${Tables.relayScRuns.startedAt}) * 1000)::float8`,
    })
    .from(Tables.relayScRuns)
    .where(firstBatch);
  if (started === undefined) throw new Error("Expected the started batch");
  const { result, rows } = yield* dataRowsOf(
    f.ledger.query(f.actor, { _tag: "pass", passId: queriedPassId }),
  );
  return { result, rows, startedMs: started.ms };
});

const seededLine = (index: number) => ({
  runId: batchIdOf("pass-queried", index),
  dueKey: `followup:${batchIdOf("pass-queried", index)}`,
  requestedAt: seedIso(HOUR_MS + (index + 1) * 1000),
  state: { _tag: "published", publishedAt: 1 },
  inputCount: SEEDED_BATCH_INPUTS.length,
  outcomes: eachOutcome(1),
});

it.effect(
  "[control:sc-pass-query-bounded] the pass query returns one line for each batch, beside those lines it reads the same data rows for 5 and 50 batches, and it gives the next batch time only while Day dream is on",
  () =>
    Effect.gen(function* () {
      const small = yield* passQueryAt(5, "off");
      const waiting = { _tag: "pending", reason: "routine-disabled" };
      expect(small.result).toEqual({
        _tag: "pass",
        pass: {
          passId: "pass-queried",
          purpose: "day-dream",
          dueKey: "manual:pass-queried",
          state: { _tag: "running" },
          requestedAt: seedIso(HOUR_MS),
          total: 40,
          outcomes: eachOutcome(5),
          batches: 6,
          joinedRequests: 1,
          openBatch: { runId: "pass-queried-wake", state: waiting },
        },
        batches: [
          {
            runId: "pass-queried-wake",
            dueKey: "manual:pass-queried",
            requestedAt: seedIso(HOUR_MS + 6000),
            state: waiting,
            inputCount: 0,
            outcomes: eachOutcome(0),
          },
          ...[4, 3, 2, 1, 0].map(seededLine),
        ],
      });
      if (small.result._tag !== "pass") throw new Error("Expected the pass detail");
      const large = yield* passQueryAt(50, "off");
      if (large.result._tag !== "pass") throw new Error("Expected the pass detail");
      expect({
        batches: large.result.pass.batches,
        outcomes: large.result.pass.outcomes,
        lines: large.result.batches.length,
        rowsBesideLines: large.rows - large.result.batches.length,
      }).toEqual({
        batches: 51,
        outcomes: eachOutcome(50),
        lines: 51,
        rowsBesideLines: small.rows - small.result.batches.length,
      });
      const on = yield* passQueryAt(5, "on");
      if (on.result._tag !== "pass") throw new Error("Expected the pass detail");
      expect({
        openBatch: on.result.pass.openBatch,
        nextBatchAt: on.result.pass.nextBatchAt,
      }).toEqual({
        openBatch: {
          runId: "pass-queried-wake",
          state: { _tag: "pending", reason: "no-eligible-environment" },
        },
        nextBatchAt: DateTime.formatIso(
          DateTime.makeUnsafe(on.startedMs + DAY_DREAM_PACE.minBatchGapMs),
        ),
      });
    }).pipe(Effect.provide(testLayer)),
);

const unmarkedClaimBodies = [
  {
    release: "v0.1.13",
    body: {
      purpose: "day-dream",
      offer: {
        driver: "codex",
        model: "gpt-5.4-mini",
        enforced: ["exact-model", "no-tools", "no-mcp", "no-shell", "no-hooks"],
        bounds: {
          maxInputBytes: 65536,
          maxOutputBytes: 16384,
          timeoutMs: 120000,
          maxParallel: 1,
          maxInputsPerRun: 20,
        },
        qualification: { catalogEntry: "codex:gpt-5.4-mini", evidenceDigest: "0".repeat(64) },
      },
    },
  },
  { release: "v0.1.14", body: { purpose: "day-dream" } },
] as const;
const decodeClaimBody = Schema.decodeEffect(Schema.fromJsonString(Sc.ClaimRequest));
const decodeClockRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ ms: Schema.Number })]),
);

const relayClockMs = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const [row] = yield* decodeClockRows(
    yield* db.$client.unsafe(
      "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms",
    ),
  );
  return row.ms;
});

it.effect(
  "[control:sc-claim-unmarked-nothing-due] a claim without the claim gate marker gets nothing due one day after relay time, reads no account row and logs the missing gate for the canary",
  () => {
    const logs: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logs.push(message);
    });
    return Effect.gen(function* () {
      const f = yield* setupDueRun("claim-unmarked");
      const dataRows = yield* PgliteRelayDb.WireDataRows;
      const dayMs = 24 * 60 * 60 * 1000;
      const head = yield* f.ledger.binding(f.env, null);
      const answers = [];
      for (const { release, body } of unmarkedClaimBodies) {
        const request = yield* decodeClaimBody(JSON.stringify(body));
        const relayBeforeMs = yield* relayClockMs;
        const rowsBefore = yield* Ref.get(dataRows);
        const logsBefore = logs.length;
        const result = yield* f.ledger.claim(f.env, request);
        const rowsRead = (yield* Ref.get(dataRows)) - rowsBefore;
        const relayAfterMs = yield* relayClockMs;
        const dueMs =
          result._tag === "nothing-due" && result.nextDueAt !== undefined
            ? Date.parse(result.nextDueAt) - dayMs
            : Number.NaN;
        answers.push({
          release,
          result: result._tag,
          rowsRead,
          dueOneDayAfterRelayTime: dueMs >= relayBeforeMs && dueMs <= relayAfterMs,
          logs: logs.slice(logsBefore),
        });
      }
      const headAfterUnmarked = (yield* f.ledger.binding(f.env, null)).head;
      const logsBeforeMarked = logs.length;
      const marked = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        answers,
        headAfterUnmarked,
        marked: marked._tag === "claimed" ? marked.inputs : marked._tag,
        markedLogs: logs.slice(logsBeforeMarked),
      }).toEqual({
        answers: unmarkedClaimBodies.map(({ release }) => ({
          release,
          result: "nothing-due",
          rowsRead: 1,
          dueOneDayAfterRelayTime: true,
          logs: [["relay shared context claim without claim gate"]],
        })),
        headAfterUnmarked: head.head,
        marked: [{ sourceUnitId: f.manifest.sourceUnitId }],
        markedLogs: [],
      });
    }).pipe(
      Effect.provide(Layer.merge(testLayer, Logger.layer([logger], { mergeWithExisting: false }))),
    );
  },
);

const cursorOf = (view: Sc.BindingView): Sc.SyncCursor => ({
  epoch: view.epoch,
  revision: view.head,
  changeId: view.headChangeId,
});

const environmentsOf = Effect.fn("SharedContextLedgerTest.environmentsOf")(function* (fixture: {
  readonly ledger: SharedContextLedger.SharedContextLedger["Service"];
  readonly actor: SharedContextLedger.ControlActor;
}) {
  const state = yield* fixture.ledger.query(fixture.actor, { _tag: "overview" });
  if (state._tag !== "overview") throw new Error(`Expected the overview, received ${state._tag}`);
  return state.overview.environments;
});

const syncedRevisions = Effect.fn("SharedContextLedgerTest.syncedRevisions")(function* (fixture: {
  readonly ledger: SharedContextLedger.SharedContextLedger["Service"];
  readonly actor: SharedContextLedger.ControlActor;
}) {
  return (yield* environmentsOf(fixture)).map((environment) =>
    environment.sync === undefined ? "unknown" : environment.sync.revision,
  );
});

const pauseCapture = (idempotencyKey: string) =>
  control({
    idempotencyKey,
    command: { _tag: "set-capture", target: { _tag: "account" }, enabled: false },
  });

const unknownChangeId = Schema.decodeSync(Sc.ChangeId)(uuidAt(999));
const decodeAccountRevision = Schema.decodeSync(Sc.AccountRevision);

const decodeSyncWrites = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ op: Schema.String, statements: Schema.Number })),
);

it.effect(
  "[control:sc-synced-write-rate] ten caught-up pulls store the sync cursor once, each applied revision stores it once more, and a stale lower cursor stores nothing",
  () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      yield* db.$client.unsafe("CREATE TABLE sc_environment_sync_writes (op text NOT NULL)");
      yield* db.$client.unsafe(
        "CREATE FUNCTION sc_log_environment_sync_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO sc_environment_sync_writes VALUES (TG_OP); RETURN NULL; END $$",
      );
      yield* db.$client.unsafe(
        "CREATE TRIGGER sc_environment_sync_write_log AFTER INSERT OR UPDATE OR DELETE ON relay_sc_environment_sync FOR EACH STATEMENT EXECUTE FUNCTION sc_log_environment_sync_write()",
      );
      const writes = db.$client
        .unsafe(
          "SELECT op, count(*)::int AS statements FROM sc_environment_sync_writes GROUP BY op ORDER BY op",
        )
        .pipe(Effect.flatMap(decodeSyncWrites));
      const f = yield* setupCapture("synced-rate");
      const cursor = cursorOf(yield* f.ledger.binding(f.env, null));
      for (let pull = 0; pull < 10; pull += 1) yield* f.ledger.pull(f.env, { cursor, limit: 100 });
      yield* f.ledger.binding(f.env, cursor);
      const caughtUp = yield* writes;
      yield* f.ledger.control(f.actor, pauseCapture("rate-pause"));
      const fetched = yield* f.ledger.pull(f.env, { cursor, limit: 100 });
      if (fetched._tag !== "changes") throw new Error(`Expected changes, received ${fetched._tag}`);
      const applied = {
        epoch: fetched.epoch,
        revision: fetched.through,
        changeId: fetched.throughChangeId,
      };
      for (let pull = 0; pull < 3; pull += 1)
        yield* f.ledger.pull(f.env, { cursor: applied, limit: 100 });
      yield* f.ledger.binding(f.env, applied);
      yield* f.ledger.pull(f.env, { cursor, limit: 100 });
      expect({
        caughtUp,
        afterNextRevision: yield* writes,
        synced: yield* syncedRevisions(f),
      }).toEqual({
        caughtUp: [
          { op: "INSERT", statements: 1 },
          { op: "UPDATE", statements: 1 },
        ],
        afterNextRevision: [
          { op: "INSERT", statements: 2 },
          { op: "UPDATE", statements: 2 },
        ],
        synced: [cursor.revision + 1],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-synced-binding-rows] the overview shows a stored cursor only for the live binding of a bound environment, and binding stores only the head it read",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("synced-binding");
      const db = yield* RelayDb.RelayDb;
      const head = cursorOf(yield* f.ledger.binding(f.env, null));
      for (const cursor of [
        { ...head, changeId: unknownChangeId },
        { ...head, revision: decodeAccountRevision(head.revision + 1) },
        { ...head, revision: decodeAccountRevision(head.revision - 1) },
      ])
        yield* f.ledger.binding(f.env, cursor);
      const offHead = yield* environmentsOf(f);
      const fromMs = yield* relayClockMs;
      yield* f.ledger.binding(f.env, head);
      const toMs = yield* relayClockMs;
      const stored = yield* environmentsOf(f);
      const receivedAt = Date.parse(stored[0]?.sync?.receivedAt ?? "");
      const revokedAt = "2026-01-02T00:00:00.000Z";
      const relinked = { ...f.env, credentialId: `${f.env.credentialId}-relinked` };
      yield* db
        .update(relayEnvironmentCredentials)
        .set({ revokedAt })
        .where(eq(relayEnvironmentCredentials.credentialId, f.env.credentialId));
      yield* db.insert(relayEnvironmentCredentials).values({
        credentialId: relinked.credentialId,
        userId: f.actor.accountId,
        environmentId: relinked.environmentId,
        environmentPublicKey: relinked.environmentPublicKey,
        credentialHash: relinked.credentialId,
        createdAt: revokedAt,
        updatedAt: revokedAt,
      });
      const afterRelink = yield* syncedRevisions(f);
      yield* f.ledger.binding(relinked, head);
      const rebound = yield* syncedRevisions(f);
      const setLinkRevokedAt = (value: string | null) =>
        db
          .update(relayEnvironmentLinks)
          .set({ revokedAt: value })
          .where(eq(relayEnvironmentLinks.environmentId, f.env.environmentId));
      yield* setLinkRevokedAt(revokedAt);
      const revoked = yield* environmentsOf(f);
      yield* setLinkRevokedAt(null);
      yield* db
        .update(relayEnvironmentCredentials)
        .set({ revokedAt })
        .where(eq(relayEnvironmentCredentials.credentialId, relinked.credentialId));
      const relinkRequired = yield* environmentsOf(f);
      expect({
        offHead,
        stored,
        receivedDuringBinding: receivedAt >= fromMs && receivedAt <= toMs,
        afterRelink,
        rebound,
        revoked,
        relinkRequired,
      }).toEqual({
        offHead: [
          {
            environmentId: f.env.environmentId,
            state: "bound",
            bindingId: f.env.credentialId,
            lastSyncedRevision: null,
          },
        ],
        stored: [
          {
            environmentId: f.env.environmentId,
            state: "bound",
            bindingId: f.env.credentialId,
            lastSyncedRevision: null,
            sync: { revision: head.revision, receivedAt: expect.any(String) },
          },
        ],
        receivedDuringBinding: true,
        afterRelink: ["unknown"],
        rebound: [head.revision],
        revoked: [
          { environmentId: f.env.environmentId, state: "revoked", lastSyncedRevision: null },
        ],
        relinkRequired: [
          {
            environmentId: f.env.environmentId,
            state: "relink-required",
            lastSyncedRevision: null,
          },
        ],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-synced-restore-snapshot] after a restore the old epoch cursor reads as unknown, a completed snapshot stores none, the next binding at the snapshot replaces it, and an old epoch binding at the same head keeps it",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("synced-restore");
      const db = yield* RelayDb.RelayDb;
      const earlier = cursorOf(yield* f.ledger.binding(f.env, null));
      yield* f.ledger.control(f.actor, pauseCapture("restore-pause"));
      const latest = cursorOf(yield* f.ledger.binding(f.env, null));
      yield* f.ledger.binding(f.env, latest);
      const beforeRestore = yield* syncedRevisions(f);
      yield* db
        .update(Tables.relayScAccountHeads)
        .set({
          epoch: latest.epoch + 1,
          revision: earlier.revision,
          headChangeId: earlier.changeId,
        })
        .where(eq(Tables.relayScAccountHeads.accountId, f.actor.accountId));
      const afterRestore = yield* syncedRevisions(f);
      const reset = yield* f.ledger.pull(f.env, { cursor: latest, limit: 100 });
      const page = yield* f.ledger.snapshot(f.env, { after: null, limit: 100 });
      const afterSnapshot = yield* syncedRevisions(f);
      yield* f.ledger.binding(f.env, {
        epoch: page.epoch,
        revision: page.revision,
        changeId: page.changeId,
      });
      const afterBinding = yield* syncedRevisions(f);
      yield* f.ledger.binding(f.env, earlier);
      expect({
        beforeRestore,
        afterRestore,
        reset,
        snapshot: [page.epoch, page.revision, page.nextAfter],
        afterSnapshot,
        afterBinding,
        afterOldEpochBinding: yield* syncedRevisions(f),
      }).toEqual({
        beforeRestore: [latest.revision],
        afterRestore: ["unknown"],
        reset: { _tag: "snapshot-required", epoch: latest.epoch + 1, reason: "epoch-changed" },
        snapshot: [latest.epoch + 1, earlier.revision, null],
        afterSnapshot: ["unknown"],
        afterBinding: [earlier.revision],
        afterOldEpochBinding: [earlier.revision],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-synced-table-missing] pull and binding answer as before when the sync cursor table is missing, and log each failed store",
  () => {
    const logs: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logs.push(Array.isArray(message) ? message[0] : message);
    });
    return Effect.gen(function* () {
      const f = yield* setupCapture("synced-missing");
      const db = yield* RelayDb.RelayDb;
      const start = cursorOf(yield* f.ledger.binding(f.env, null));
      yield* f.ledger.control(f.actor, pauseCapture("missing-pause"));
      const head = yield* f.ledger.binding(f.env, null);
      yield* db.$client.unsafe("DROP TABLE relay_sc_environment_sync");
      const behind = yield* f.ledger.pull(f.env, { cursor: start, limit: 100 });
      const caughtUp = yield* f.ledger.pull(f.env, { cursor: cursorOf(head), limit: 100 });
      const probed = yield* f.ledger.binding(f.env, cursorOf(head));
      expect({
        behind:
          behind._tag === "changes"
            ? { through: behind.through, refs: behind.entries.map((entry) => entry.ref) }
            : behind._tag,
        caughtUp,
        probed,
        logs,
      }).toEqual({
        behind: { through: head.head, refs: [{ _tag: "controls" }] },
        caughtUp: {
          _tag: "changes",
          epoch: head.epoch,
          entries: [],
          through: head.head,
          throughChangeId: head.headChangeId,
          head: head.head,
          headChangeId: head.headChangeId,
        },
        probed: head,
        logs: Array.from({ length: 3 }, () => "relay shared context sync cursor not stored"),
      });
    }).pipe(
      Effect.provide(Layer.merge(testLayer, Logger.layer([logger], { mergeWithExisting: false }))),
    );
  },
);

it.effect.each([
  {
    action: "disable",
    name: "[control:sc-db-run-state-disable] rejects malformed stored run state before disabling routines",
  },
  {
    action: "revoke",
    name: "[control:sc-db-run-state-revoke] rejects malformed stored run state before revoking environments",
  },
] as const)("$name", ({ action }) =>
  Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;
    for (const malformed of [false, true]) {
      const f = yield* setupClaimedRun(`parse-run-${action}-${malformed ? "null" : "valid"}`);
      const before = yield* f.ledger.query(f.actor, { _tag: "run", runId: f.claim.run.runId });
      if (malformed) {
        yield* db
          .update(Tables.relayScRuns)
          .set({ state: sql`'null'::jsonb` })
          .where(eq(Tables.relayScRuns.accountId, f.actor.accountId));
      }
      const operation =
        action === "disable"
          ? f.ledger.control(
              f.actor,
              control({
                idempotencyKey: "disable",
                command: {
                  _tag: "set-routine",
                  enabled: false,
                  schedule: { localTime: "02:00", timeZone: "UTC" },
                },
              }),
            )
          : f.ledger.revokeEnvironment({
              accountId: f.actor.accountId,
              environmentId: f.env.environmentId,
            });
      if (malformed) {
        const failure = yield* Effect.flip(operation);
        expect(failure._tag).toBe("SharedContextLedgerPersistenceError");
        if (failure._tag !== "SharedContextLedgerPersistenceError")
          throw new Error("Expected stored run parsing failure");
        expect(failure.operation).toBe("parse-run");
        yield* db
          .update(Tables.relayScRuns)
          .set({ state: f.claim.run.state })
          .where(eq(Tables.relayScRuns.accountId, f.actor.accountId));
        expect(yield* f.ledger.query(f.actor, { _tag: "run", runId: f.claim.run.runId })).toEqual(
          before,
        );
        const overview = yield* f.ledger.query(f.actor, { _tag: "overview" });
        if (overview._tag !== "overview") throw new Error("Expected preserved account state");
        expect({
          enabled: overview.overview.controls.routine.enabled,
          links: overview.overview.links.map((link) => link.state),
        }).toEqual({ enabled: true, links: ["active"] });
      } else {
        yield* operation;
        const result = yield* f.ledger.query(f.actor, { _tag: "run", runId: f.claim.run.runId });
        if (result._tag !== "run") throw new Error("Expected cancelled valid run");
        expect({ state: result.run.state, outcomes: result.run.inputOutcomes }).toEqual({
          state: { _tag: "cancelled", remainingInputs: 1 },
          outcomes: [
            {
              input: { sourceUnitId: f.manifest.sourceUnitId },
              outcome: "cancelled",
              reason: action === "disable" ? "disabled" : "link-revoked",
            },
          ],
        });
      }
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-pending-reason-current] a waiting run follows the current routine after day dream turns on",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("pending-reason");
      const requested = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "run",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      if (requested.outcome._tag !== "run-joined") throw new Error("Expected a waiting run");
      const ref = { _tag: "run", runId: requested.outcome.runId } as const;
      const before = yield* f.ledger.binding(f.env, null);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      const pulled = yield* f.ledger.pull(f.env, {
        cursor: { epoch: before.epoch, revision: before.head, changeId: before.headChangeId },
        limit: 100,
      });
      const hydrated = yield* f.ledger.hydrate(f.env, { refs: [ref], sourceBodies: "bounded" });
      const queried = yield* f.ledger.query(f.actor, ref);
      expect({
        requested: requested.outcome.state,
        pulled: pulled._tag === "changes" ? pulled.entries.map((entry) => entry.ref) : [],
        hydrated: hydrated.entities.map(({ entity }) =>
          entity._tag === "run" ? entity.run.state : entity._tag,
        ),
        queried: queried._tag === "run" ? queried.run.state : queried._tag,
      }).toEqual({
        requested: { _tag: "pending", reason: "routine-disabled" },
        pulled: [{ _tag: "controls" }, ref],
        hydrated: [{ _tag: "pending", reason: "no-eligible-environment" }],
        queried: { _tag: "pending", reason: "no-eligible-environment" },
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-overview-due-now] shows a due night with no claim, and drops it once an environment claims",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("due-now");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "00:00", timeZone: "UTC" },
          },
        }),
      );
      yield* clearNightlyWitness(f.actor.accountId);
      const waiting = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (waiting._tag !== "overview") throw new Error("Expected the account overview");
      const day = waiting.overview.dueNow?.dueKey.slice("UTC:".length) ?? "missing";
      expect(waiting.overview.dueNow).toEqual({
        dueKey: `UTC:${day}`,
        dueAt: `${day}T00:00:00.000Z`,
      });
      yield* f.ledger.claim(f.env, claimRequest);
      const started = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (started._tag !== "overview") throw new Error("Expected the account overview");
      expect({
        dueNow: started.overview.dueNow,
        runs: started.overview.runs.map((run) => run.dueKey),
      }).toEqual({ dueNow: undefined, runs: [] });
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  {
    name: "the daily cap holds the nightly start",
    hold: Effect.fn("SharedContextLedgerTest.capHold")(function* (f: CaptureFixture) {
      const db = yield* RelayDb.RelayDb;
      yield* db.insert(Tables.relayScRuns).values(
        Array.from({ length: DAY_DREAM_PACE.maxBatchesPerDay }, (_, index) => ({
          accountId: f.actor.accountId,
          runId: `capped-${String(index).padStart(2, "0")}`,
          purpose: "day-dream" as const,
          dueKey: `followup:capped:${index}`,
          state: { _tag: "published", publishedAt: 1 } as const,
          changedAt: 1,
          startedAt: sql`date_trunc('milliseconds', clock_timestamp()) - interval '23 hours' + ${`${index * 20} minutes`}::interval`,
        })),
      );
      yield* enableNightly(f);
      yield* clearNightlyWitness(f.actor.accountId);
    }),
    claim: "nothing-due",
  },
  {
    name: "a Run now batch is held at the daily time",
    hold: Effect.fn("SharedContextLedgerTest.batchHold")(function* (f: CaptureFixture) {
      yield* enableNightly(f);
      yield* runNow(f, "run");
      yield* claimedBy(f);
      yield* clearNightlyWitness(f.actor.accountId);
      yield* allowNextBatch(f.actor.accountId);
    }),
    claim: "claimed",
  },
])(
  "[control:sc-overview-due-paced] the overview carries no due night while $name",
  ({ name, hold, claim }) =>
    Effect.gen(function* () {
      const f = yield* setupCapture(`due-paced-${claim}`);
      yield* seedPassSources(f, [{ id: "waiting" }]);
      yield* hold(f);
      const claimed = yield* f.ledger.claim(f.env, claimRequest);
      const read = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (read._tag !== "overview") throw new Error(`Expected the overview for ${name}`);
      expect({ claim: claimed._tag, dueNow: read.overview.dueNow }).toEqual({
        claim,
        dueNow: undefined,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "counts a Run now press that joins an open run, and not a nightly run that joins it",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("joined-requests");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "00:00", timeZone: "UTC" },
          },
        }),
      );
      for (const idempotencyKey of ["run-now-a", "run-now-b"])
        yield* f.ledger.control(
          f.actor,
          control({ idempotencyKey, command: { _tag: "request-run-now", purpose: "day-dream" } }),
        );
      yield* f.ledger.claim(f.env, claimRequest);
      const result = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (result._tag !== "overview") throw new Error("Expected the account overview");
      expect(
        result.overview.runs.map((run) => [run.dueKey.split(":")[0], run.joinedRequests]),
      ).toEqual([["manual", 1]]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-overview-lease-clock] reads the overview at relay time so an expired claim shows as expired",
  () =>
    Effect.gen(function* () {
      const f = yield* setupClaimedRun("lease-clock");
      const leaseState = Effect.gen(function* () {
        const result = yield* f.ledger.query(f.actor, { _tag: "overview" });
        if (result._tag !== "overview") throw new Error("Expected the account overview");
        const [run] = result.overview.runs;
        if (run?.state._tag !== "claimed") throw new Error("Expected the claimed run");
        return Date.parse(run.state.leaseExpiresAt) <= Date.parse(result.overview.readAt ?? "")
          ? "expired"
          : "live";
      });
      const live = yield* leaseState;
      const claimed = f.claim.run.state;
      if (claimed._tag !== "claimed") throw new Error("Expected the claimed run");
      const db = yield* RelayDb.RelayDb;
      yield* db
        .update(Tables.relayScRuns)
        .set({
          state: { ...claimed, leaseExpiresAt: "1970-01-01T00:00:00.000Z" },
          leaseExpiresAt: "1970-01-01T00:00:00.000Z",
        })
        .where(eq(Tables.relayScRuns.accountId, f.actor.accountId));
      expect([live, yield* leaseState]).toEqual(["live", "expired"]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-overview-runs-newest] lists the newest day dream runs first, capped, with a count of older runs",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("runs-newest");
      const db = yield* RelayDb.RelayDb;
      const older = Array.from({ length: 20 }, (_, index) => ({
        accountId: f.actor.accountId,
        runId: `older-${String(index).padStart(2, "0")}`,
        purpose: "day-dream" as const,
        dueKey: `manual:older-${index}`,
        state: { _tag: "cancelled", remainingInputs: 0 } as const,
        changedAt: 1,
        requestedAt: index === 0 ? null : `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
      }));
      yield* db.insert(Tables.relayScRuns).values(older);
      const started: string[] = [];
      for (const attempt of [1, 2]) {
        const requested = yield* f.ledger.control(
          f.actor,
          control({
            idempotencyKey: `run-${attempt}`,
            command: { _tag: "request-run-now", purpose: "day-dream" },
          }),
        );
        if (requested.outcome._tag !== "run-joined") throw new Error("Expected a new run");
        started.push(requested.outcome.runId);
        yield* f.ledger.control(
          f.actor,
          control({
            idempotencyKey: `off-${attempt}`,
            command: {
              _tag: "set-routine",
              enabled: false,
              schedule: { localTime: "02:00", timeZone: "UTC" },
            },
          }),
        );
      }
      const result = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (result._tag !== "overview") throw new Error("Expected the account overview");
      expect({
        runs: result.overview.runs.map((run) => run.runId),
        olderRunCount: result.overview.olderRunCount,
      }).toEqual({
        runs: [
          ...started.toReversed(),
          ...older
            .slice(2)
            .map((run) => run.runId)
            .toReversed(),
        ],
        olderRunCount: 2,
      });
    }).pipe(Effect.provide(testLayer)),
);

const paddedMemory = (projectId: Sc.SharedProjectId, evidence: Sc.EvidenceRef, extra: number) => {
  const memory = (claim: string): Sc.ModelCandidate => ({
    _tag: "memory",
    scope: { _tag: "project", sharedProjectId: projectId },
    claim,
    certainty: "clear",
    evidence: [evidence],
    supersedes: null,
  });
  const overhead = new TextEncoder().encode(stableStringify([memory("")])).byteLength;
  return memory("k".repeat(DAY_DREAM_BOUNDS.maxOutputBytes - overhead + extra));
};

it.effect.each([
  { name: "at the limit", extra: 0, result: "published" },
  { name: "one byte over", extra: 1, result: "integrity-mismatch" },
] as const)(
  "[control:sc-publication-candidate-bytes] limits the candidates of a run result, not its outcomes, $name",
  ({ extra, result }) =>
    Effect.gen(function* () {
      const f = yield* setupClaimedRun(`candidate-bytes-${extra}`);
      const input = { sourceUnitId: f.manifest.sourceUnitId };
      const receipt = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "result",
          batch: {
            _tag: "run-result",
            runId: f.claim.run.runId,
            claimEpoch: f.claim.claimEpoch,
            candidates: [paddedMemory(f.projectId, input, extra)],
            outcomes: [{ input, outcome: "processed" }],
          },
        }),
      );
      expect(
        receipt.items.map((item) =>
          item.result._tag === "rejected" ? item.result.reason : item.result._tag,
        ),
      ).toEqual([result]);
    }).pipe(Effect.provide(testLayer)),
);

const claimFreshSource = Effect.fn("SharedContextLedgerTest.claimFreshSource")(function* (
  f: CaptureFixture,
  source: { readonly sourceUnitId: string; readonly unit: number; readonly workScopeId?: string },
) {
  const origin = f.manifest.origin;
  if (origin._tag !== "capture") throw new Error("Expected capture provenance");
  const { head } = yield* f.ledger.binding(f.env, null);
  const manifest = sourceManifest({
    ...f.manifest,
    sourceUnitId: source.sourceUnitId,
    range: { first: source.unit, last: source.unit },
    origin: { ...origin, policyRevision: head },
    ...(source.workScopeId === undefined ? {} : { workScopeId: source.workScopeId }),
  });
  yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
  yield* f.ledger.publish(
    f.env,
    publication({
      idempotencyKey: `${source.sourceUnitId}-source`,
      batch: { _tag: "captured", items: [manifest] },
    }),
  );
  yield* allowNextBatch(f.actor.accountId);
  const earlierPassEnd = yield* f.ledger.claim(f.env, claimRequest);
  if (earlierPassEnd._tag !== "nothing-due")
    throw new Error(`Expected the earlier pass to end, received ${earlierPassEnd._tag}`);
  yield* runNow(f, `${source.sourceUnitId}-run`);
  return yield* claimedBy(f);
});

const publishMemories = (
  f: CaptureFixture,
  claimed: Claimed,
  idempotencyKey: string,
  memories: ReadonlyArray<{
    readonly scope: typeof Sc.RecordScope.Encoded;
    readonly claim: string;
  }>,
) =>
  f.ledger.publish(
    f.env,
    publication({
      idempotencyKey,
      batch: {
        _tag: "run-result",
        runId: claimed.run.runId,
        claimEpoch: claimed.claimEpoch,
        candidates: memories.map(({ scope, claim }) => ({
          _tag: "memory" as const,
          scope,
          claim,
          certainty: "clear" as const,
          evidence: claimed.inputs,
          supersedes: null,
        })),
        outcomes: claimed.inputs.map((input) => ({ input, outcome: "processed" as const })),
      },
    }),
  );

it.effect(
  "publishes checked memories while preserving user plans and corrections [control:sc-publication-user-correction] [control:sc-ack-exact-revision] [control:sc-atomic-failure-injection] [control:sc-db-suppression-before-use]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("routine");
      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "source", batch: { _tag: "captured", items: [f.manifest] } }),
      );
      const enabled = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      expect(enabled.outcome._tag).toBe("applied");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "run",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      const claimed = yield* f.ledger.claim(f.env, claimRequest);
      if (claimed._tag !== "claimed") throw new Error("Expected qualified claimed work");
      expect(claimed.inputs).toEqual([{ sourceUnitId: f.manifest.sourceUnitId }]);
      const renewed = yield* f.ledger.renewClaim(f.env, {
        runId: claimed.run.runId,
        claimEpoch: claimed.claimEpoch,
      });
      expect(renewed._tag).toBe("renewed");
      const resultEnvelope = publication({
        idempotencyKey: "result",
        batch: {
          _tag: "run-result",
          runId: claimed.run.runId,
          claimEpoch: claimed.claimEpoch,
          candidates: [
            {
              _tag: "memory",
              scope: { _tag: "project", sharedProjectId: f.projectId },
              claim: f.text,
              certainty: "clear",
              evidence: [{ sourceUnitId: f.manifest.sourceUnitId }],
              supersedes: null,
            },
            {
              _tag: "plan-change",
              sharedProjectId: f.projectId,
              baseAccepted: null,
              items: [{ key: "retention", text: "Verify retained source history" }],
              evidence: [{ sourceUnitId: f.manifest.sourceUnitId }],
            },
          ],
          outcomes: [{ input: { sourceUnitId: f.manifest.sourceUnitId }, outcome: "processed" }],
        },
      });
      const db = yield* RelayDb.RelayDb;
      yield* db.$client.unsafe("SELECT set_config('sc.test_account', $1, false)", [
        f.actor.accountId,
      ]);
      yield* db.$client.unsafe(
        "CREATE FUNCTION sc_fail_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id = current_setting('sc.test_account', true) THEN RAISE EXCEPTION 'sc-test-publication-fault'; END IF; RETURN NEW; END $$",
      );
      const beforeBinding = yield* f.ledger.binding(f.env, null);
      const beforeRun = yield* f.ledger.query(f.actor, { _tag: "run", runId: claimed.run.runId });
      const beforeOverview = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (beforeOverview._tag !== "overview")
        throw new Error("Expected measured publication capacity");
      for (const fault of [
        { table: "relay_sc_record_evidence", event: "INSERT", operation: "write-record-evidence" },
        { table: "relay_sc_run_inputs", event: "UPDATE", operation: "record-run-outcome" },
        { table: "relay_sc_receipts", event: "INSERT", operation: "write-publication-receipt" },
      ]) {
        yield* db.$client.unsafe(
          `CREATE TRIGGER sc_publication_fault AFTER ${fault.event} ON "${fault.table}" FOR EACH ROW EXECUTE FUNCTION sc_fail_publication()`,
        );
        const failure = yield* f.ledger
          .publish(f.env, resultEnvelope)
          .pipe(
            Effect.flip,
            Effect.ensuring(
              db.$client
                .unsafe(`DROP TRIGGER sc_publication_fault ON "${fault.table}"`)
                .pipe(Effect.orDie),
            ),
          );
        if (failure._tag !== "SharedContextLedgerPersistenceError")
          throw new Error("Expected the actual publication SQL boundary failure");
        expect(failure.operation).toBe(fault.operation);
        expect(
          yield* f.ledger.query(f.actor, {
            _tag: "records",
            sharedProjectId: f.projectId,
            kinds: [],
            after: null,
            limit: 100,
          }),
        ).toMatchObject({ _tag: "records", records: [], next: null });
        expect(yield* f.ledger.query(f.actor, { _tag: "run", runId: claimed.run.runId })).toEqual(
          beforeRun,
        );
        expect(yield* f.ledger.binding(f.env, null)).toEqual(beforeBinding);
        const afterOverview = yield* f.ledger.query(f.actor, { _tag: "overview" });
        if (afterOverview._tag !== "overview")
          throw new Error("Expected publication capacity after rollback");
        expect(afterOverview.overview.usage).toEqual(beforeOverview.overview.usage);
        const receipts = yield* db.$client
          .unsafe(
            "SELECT count(*)::int AS count FROM relay_sc_receipts WHERE account_id = $1 AND idempotency_key = $2",
            [f.actor.accountId, resultEnvelope.idempotencyKey],
          )
          .pipe(Effect.flatMap(decodeCountRows));
        expect(receipts).toEqual([{ count: 0 }]);
      }
      const result = yield* f.ledger.publish(f.env, resultEnvelope);
      expect(result.replayed).toBe(false);
      expect(result.items.map((item) => item.result._tag)).toEqual(["published", "proposal"]);
      const records = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: [],
        after: null,
        limit: 100,
      });
      if (records._tag !== "records") throw new Error("Expected structured routine results");
      const memory = records.records.find((record) => record.body._tag === "memory");
      const proposal = records.records.find((record) => record.body._tag === "plan-proposal");
      if (memory === undefined || proposal === undefined)
        throw new Error("Expected memory and proposed work");
      expect(memory.body).toEqual({
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: f.projectId },
        claim: f.text,
        basis: "owner-input",
        evidence: [{ sourceUnitId: f.manifest.sourceUnitId }],
      });
      expect(records.records.filter((record) => record.body._tag === "accepted-plan")).toEqual([]);
      const staleAcceptance = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-stale-plan",
          command: {
            _tag: "decide-proposal",
            sharedProjectId: f.projectId,
            proposal: { recordId: proposal.recordId, revision: proposal.revision + 1 },
            decision: "accept",
          },
        }),
      );
      expect(staleAcceptance.outcome).toEqual({ _tag: "rejected", reason: "stale-revision" });
      expect(
        yield* f.ledger.query(f.actor, {
          _tag: "records",
          sharedProjectId: f.projectId,
          kinds: ["accepted-plan"],
          after: null,
          limit: 100,
        }),
      ).toMatchObject({ _tag: "records", records: [], next: null });
      expect(
        yield* f.ledger.query(f.actor, { _tag: "record", recordId: proposal.recordId }),
      ).toEqual({ _tag: "record", record: proposal });
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-plan",
          command: {
            _tag: "decide-proposal",
            sharedProjectId: f.projectId,
            proposal: { recordId: proposal.recordId, revision: proposal.revision },
            decision: "accept",
          },
        }),
      );
      const plans = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["accepted-plan"],
        after: null,
        limit: 100,
      });
      if (plans._tag !== "records") throw new Error("Expected user-approved goals");
      expect(plans.records.map((record) => ({ body: record.body, author: record.author }))).toEqual(
        [
          {
            body: {
              _tag: "accepted-plan",
              sharedProjectId: f.projectId,
              items: [{ key: "retention", text: "Verify retained source history" }],
              fromProposal: { recordId: proposal.recordId, revision: proposal.revision },
            },
            author: { _tag: "user", accountId: f.actor.accountId },
          },
        ],
      );
      const copy = sourceManifest({
        ...f.manifest,
        sourceUnitId: "routine-copy-1",
        copiedSources: [{ sourceUnitId: f.manifest.sourceUnitId }],
      });
      const copyAgain = sourceManifest({
        ...f.manifest,
        sourceUnitId: "routine-copy-2",
        copiedSources: [{ sourceUnitId: copy.sourceUnitId }],
      });
      for (const manifest of [copy, copyAgain])
        yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "copies",
          batch: { _tag: "captured", items: [copy, copyAgain] },
        }),
      );
      const suppressedUnits = [
        { sourceUnitId: f.manifest.sourceUnitId },
        { sourceUnitId: copy.sourceUnitId },
        { sourceUnitId: copyAgain.sourceUnitId },
      ];
      const forget = yield* f.ledger.query(f.actor, {
        _tag: "forget-preview",
        record: { recordId: memory.recordId, revision: memory.revision },
      });
      if (forget._tag !== "forget-preview") throw new Error("Expected an exact forget preview");
      expect(forget.preview.units).toEqual(suppressedUnits);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "forget",
          command: {
            _tag: "forget-memory",
            record: { recordId: memory.recordId, revision: memory.revision },
            previewDigest: forget.preview.digest,
          },
        }),
      );
      const forgetPreviewAgain = yield* f.ledger.query(f.actor, {
        _tag: "forget-preview",
        record: { recordId: memory.recordId, revision: memory.revision },
      });
      if (forgetPreviewAgain._tag !== "forget-preview")
        throw new Error("Expected a second forget preview");
      const forgetAgain = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "forget-again",
          command: {
            _tag: "forget-memory",
            record: { recordId: memory.recordId, revision: memory.revision },
            previewDigest: forgetPreviewAgain.preview.digest,
          },
        }),
      );
      expect(forgetAgain.outcome).toEqual({ _tag: "rejected", reason: "stale-revision" });
      const forgotten = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (forgotten._tag !== "overview") throw new Error("Expected suppression controls");
      const [suppression] = forgotten.overview.suppressions;
      if (suppression === undefined) throw new Error("Expected durable suppression");
      expect({
        record: suppression.record,
        units: suppression.units,
        state: suppression.state,
      }).toEqual({
        record: { recordId: memory.recordId, revision: memory.revision },
        units: suppressedUnits,
        state: "active",
      });
      yield* db
        .update(Tables.relayScSuppressions)
        .set({ unitIds: sql`'null'::jsonb` })
        .where(eq(Tables.relayScSuppressions.suppressionId, suppression.suppressionId));
      expect((yield* Effect.flip(f.ledger.query(f.actor, { _tag: "overview" })))._tag).toBe(
        "SharedContextLedgerPersistenceError",
      );
      yield* db
        .update(Tables.relayScSuppressions)
        .set({ unitIds: suppressedUnits.map((unit) => unit.sourceUnitId) })
        .where(eq(Tables.relayScSuppressions.suppressionId, suppression.suppressionId));
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "reverse",
          command: {
            _tag: "reverse-suppression",
            suppressionId: suppression.suppressionId,
            expectedChangedAt: suppression.changedAt,
          },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "correction",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "The owner now requires a different claim.",
            supersedes: { recordId: memory.recordId, revision: memory.revision },
          },
        }),
      );
      const current = yield* f.ledger.binding(f.env, null);
      if (f.manifest.origin._tag !== "capture") throw new Error("Expected capture provenance");
      const next = sourceManifest({
        ...f.manifest,
        sourceUnitId: "new-evidence",
        range: { first: 1, last: 1 },
        origin: { ...f.manifest.origin, policyRevision: current.head },
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: next });
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "new-source", batch: { _tag: "captured", items: [next] } }),
      );
      yield* allowNextBatch(f.actor.accountId);
      yield* f.ledger.claim(f.env, claimRequest);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "next-run",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      const nextClaim = yield* f.ledger.claim(f.env, claimRequest);
      if (nextClaim._tag !== "claimed") throw new Error("Expected new input revision");
      expect(nextClaim.inputs).toEqual([{ sourceUnitId: next.sourceUnitId }]);
      const contested = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "contested-result",
          batch: {
            _tag: "run-result",
            runId: nextClaim.run.runId,
            claimEpoch: nextClaim.claimEpoch,
            candidates: [
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: f.text,
                certainty: "clear",
                evidence: [{ sourceUnitId: next.sourceUnitId }],
                supersedes: null,
              },
            ],
            outcomes: [{ input: { sourceUnitId: next.sourceUnitId }, outcome: "processed" }],
          },
        }),
      );
      expect(contested.items.map((item) => item.result._tag)).toEqual(["review"]);
      const reviewed = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["correction", "review-item"],
        after: null,
        limit: 100,
      });
      if (reviewed._tag !== "records")
        throw new Error("Expected preserved correction and linked review");
      const correction = reviewed.records.find((record) => record.body._tag === "correction");
      const review = reviewed.records.find((record) => record.body._tag === "review-item");
      if (correction === undefined || review === undefined)
        throw new Error("Expected both authorities");
      expect(review.body).toEqual({
        _tag: "review-item",
        reason: "correction-dispute",
        scope: { _tag: "project", sharedProjectId: f.projectId },
        candidate: f.text,
        sources: [{ sourceUnitId: next.sourceUnitId }],
        contests: { recordId: correction.recordId, revision: correction.revision },
      });
      const changed = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "change-contested-correction",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "The owner changed the disputed claim.",
            supersedes: { recordId: correction.recordId, revision: correction.revision },
          },
        }),
      );
      expect(changed.outcome._tag).toBe("applied");
      expect(
        yield* f.ledger.query(f.actor, {
          _tag: "records",
          sharedProjectId: f.projectId,
          kinds: ["review-item"],
          after: null,
          limit: 100,
        }),
      ).toMatchObject({ _tag: "records", records: [], next: null });
      const finished = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (finished._tag !== "overview") throw new Error("Expected persisted per-input outcomes");
      expect(
        finished.overview.runs.find((run) => run.runId === nextClaim.run.runId)?.inputOutcomes,
      ).toEqual([
        { input: { sourceUnitId: next.sourceUnitId }, outcome: "processed" },
        {
          input: { sourceUnitId: copy.sourceUnitId },
          outcome: "ineligible",
          reason: "echo-origin",
        },
        {
          input: { sourceUnitId: copyAgain.sourceUnitId },
          outcome: "ineligible",
          reason: "echo-origin",
        },
      ]);
      if (changed.outcome._tag !== "applied") throw new Error("Expected the changed correction");
      const [changedCorrection] = changed.outcome.refs;
      if (changedCorrection?._tag !== "record") throw new Error("Expected the changed correction");
      const projectScope = { _tag: "project", sharedProjectId: f.projectId } as const;
      const narrowed = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "narrow-correction-to-other-work",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "work", sharedProjectId: f.projectId, workScopeId: "other-work" },
            statement: "The other task uses a different claim.",
            supersedes: { recordId: changedCorrection.recordId, revision: 1 },
          },
        }),
      );
      expect(narrowed.outcome._tag).toBe("applied");
      const workClaim = yield* claimFreshSource(f, {
        sourceUnitId: "this-work-evidence",
        unit: 2,
        workScopeId: "this-work",
      });
      const thisWork = {
        _tag: "work",
        sharedProjectId: f.projectId,
        workScopeId: "this-work",
      } as const;
      const workText = "This task keeps its own build flag.";
      const scoped = yield* publishMemories(f, workClaim, "scoped-result", [
        { scope: thisWork, claim: workText },
        { scope: projectScope, claim: f.text },
      ]);
      expect(scoped.items.map((item) => item.result._tag)).toEqual(["published", "published"]);
      const [workMemory, projectMemory] = scoped.items.map((item) => item.result);
      if (workMemory?._tag !== "published" || workMemory.ref._tag !== "record")
        throw new Error("Expected the published work memory");
      if (projectMemory?._tag !== "published" || projectMemory.ref._tag !== "record")
        throw new Error("Expected the published project memory");
      const sameWork = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "same-work-correction",
          command: {
            _tag: "correct-memory",
            scope: thisWork,
            statement: "This task now uses a different build flag.",
            supersedes: { recordId: workMemory.ref.recordId, revision: 1 },
          },
        }),
      );
      expect(sameWork.outcome._tag).toBe("applied");
      const sameWorkClaim = yield* claimFreshSource(f, {
        sourceUnitId: "same-work-evidence",
        unit: 3,
        workScopeId: "this-work",
      });
      const sameWorkDisputed = yield* publishMemories(f, sameWorkClaim, "same-work-result", [
        { scope: thisWork, claim: workText },
      ]);
      expect(sameWorkDisputed.items.map((item) => item.result._tag)).toEqual(["review"]);
      const personal = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "personal-correction",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "personal" },
            statement: "The owner keeps a different claim in every project.",
            supersedes: { recordId: projectMemory.ref.recordId, revision: 1 },
          },
        }),
      );
      expect(personal.outcome._tag).toBe("applied");
      const personalClaim = yield* claimFreshSource(f, {
        sourceUnitId: "personal-evidence",
        unit: 4,
      });
      const disputed = yield* publishMemories(f, personalClaim, "personal-disputed-result", [
        { scope: projectScope, claim: f.text },
      ]);
      expect(disputed.items.map((item) => item.result._tag)).toEqual(["review"]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "skips each fragment of a split capture once as too large, also a late one, and says when the next night is due [control:sc-coverage-late-input] [control:sc-claim-next-due]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("fragments");
      const group = Hex.encode(sha256(new TextEncoder().encode("one immutable observation")));
      const first = sourceManifest({
        ...f.manifest,
        sourceUnitId: "fragment-0",
        fragment: { group, index: 0, count: 2 },
      });
      const second = sourceManifest({
        ...f.manifest,
        sourceUnitId: "fragment-1",
        fragment: { group, index: 1, count: 2 },
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: first });
      const archived = yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "fragment-0", batch: { _tag: "captured", items: [first] } }),
      );
      expect(archived.items).toEqual([
        {
          index: 0,
          result: { _tag: "published", ref: { _tag: "source", sourceUnitId: first.sourceUnitId } },
        },
      ]);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "run",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      expect(yield* f.ledger.claim(f.env, claimRequest)).toEqual({
        _tag: "nothing-due",
        nextDueAt: expect.stringMatching(/T02:00:00\.000Z$/),
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: second });
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "fragment-1", batch: { _tag: "captured", items: [second] } }),
      );
      yield* runNow(f, "run-after-late-fragment");
      const late = yield* f.ledger.claim(f.env, claimRequest);
      expect({
        late: late._tag,
        outcomes: (yield* inputRowsOf(f.actor.accountId)).map(
          ({ sourceUnitId, outcome, reason, detail }) => ({
            sourceUnitId,
            outcome,
            reason,
            detail,
          }),
        ),
      }).toEqual({
        late: "nothing-due",
        outcomes: [first, second].map(({ sourceUnitId }) => ({
          sourceUnitId,
          outcome: "ineligible",
          reason: "budget",
          detail: "too-large",
        })),
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps surviving inputs after one claimed source is deleted [control:sc-publication-partial-deletion]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("partial");
      const survivor = sourceManifest({
        ...f.manifest,
        sourceUnitId: "survivor",
        range: { first: 1, last: 1 },
      });
      for (const manifest of [f.manifest, survivor])
        yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "sources",
          batch: { _tag: "captured", items: [f.manifest, survivor] },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "run",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      const claim = yield* f.ledger.claim(f.env, claimRequest);
      if (claim._tag !== "claimed") throw new Error("Expected both immutable input identities");
      expect(claim.inputs).toEqual([
        { sourceUnitId: f.manifest.sourceUnitId },
        { sourceUnitId: survivor.sourceUnitId },
      ]);
      const scope = { _tag: "source-units", sourceUnitIds: [f.manifest.sourceUnitId] } as const;
      const preview = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
      if (preview._tag !== "deletion-preview")
        throw new Error("Expected the one-source deletion preview");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete",
          command: { _tag: "delete-scope", scope, previewDigest: preview.preview.digest },
        }),
      );
      const result = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "result",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: f.text,
                certainty: "clear",
                evidence: [{ sourceUnitId: survivor.sourceUnitId }],
                supersedes: null,
              },
            ],
            outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" })),
          },
        }),
      );
      expect(result.items.map((item) => item.result._tag)).toEqual(["published"]);
      const finished = yield* f.ledger.query(f.actor, { _tag: "run", runId: claim.run.runId });
      if (finished._tag !== "run") throw new Error("Expected persisted independent outcomes");
      expect(finished.run.inputOutcomes).toEqual([
        {
          input: { sourceUnitId: f.manifest.sourceUnitId },
          outcome: "cancelled",
          reason: "deleted",
        },
        { input: { sourceUnitId: survivor.sourceUnitId }, outcome: "processed" },
      ]);
      const retained = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["memory"],
        after: null,
        limit: 100,
      });
      if (retained._tag !== "records")
        throw new Error("Expected the independently supported memory");
      expect(retained.records.map((record) => record.body)).toEqual([
        {
          _tag: "memory",
          scope: { _tag: "project", sharedProjectId: f.projectId },
          claim: f.text,
          basis: "owner-input",
          evidence: [{ sourceUnitId: survivor.sourceUnitId }],
        },
      ]);
      const [memory] = retained.records;
      if (memory === undefined) throw new Error("Expected the retained memory");
      const ref = { recordId: memory.recordId, revision: memory.revision };
      const forget = yield* f.ledger.query(f.actor, { _tag: "forget-preview", record: ref });
      if (forget._tag !== "forget-preview") throw new Error("Expected a forget preview");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "forget",
          command: { _tag: "forget-memory", record: ref, previewDigest: forget.preview.digest },
        }),
      );
      const evidence = { _tag: "source-units", sourceUnitIds: [survivor.sourceUnitId] } as const;
      const evidencePreview = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: evidence,
      });
      if (evidencePreview._tag !== "deletion-preview")
        throw new Error("Expected the evidence deletion preview");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete-evidence",
          command: {
            _tag: "delete-scope",
            scope: evidence,
            previewDigest: evidencePreview.preview.digest,
          },
        }),
      );
      const forgotten = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (forgotten._tag !== "overview") throw new Error("Expected the suppression");
      const [suppression] = forgotten.overview.suppressions;
      if (suppression === undefined) throw new Error("Expected the active suppression");
      const undo = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "undo-after-delete",
          command: {
            _tag: "reverse-suppression",
            suppressionId: suppression.suppressionId,
            expectedChangedAt: suppression.changedAt,
          },
        }),
      );
      expect(undo.outcome._tag).toBe("applied");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("names a deleted shared project in its History deletion row", () =>
  Effect.gen(function* () {
    const f = yield* setupCapture("deleted-name");
    const scope = { _tag: "shared-project", sharedProjectId: f.projectId } as const;
    const preview = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
    if (preview._tag !== "deletion-preview") throw new Error("Expected a project deletion preview");
    yield* f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "delete-project",
        command: { _tag: "delete-scope", scope, previewDigest: preview.preview.digest },
      }),
    );
    const overview = yield* f.ledger.query(f.actor, { _tag: "overview" });
    if (overview._tag !== "overview") throw new Error("Expected the account overview");
    expect(overview.overview.sharedProjects).toEqual([]);
    expect(overview.overview.deletions.map((deletion) => deletion.label)).toEqual(["deleted-name"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps reviewed imports behind their exact user grant [control:sc-scanreplay-selection-grant]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("import");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "root",
          command: {
            _tag: "set-provider-root",
            environmentId: f.env.environmentId,
            kind: "configured",
            canonicalPath: "/fixture/selected",
            originLabel: "Selected notes",
            layout: "markdown",
            markdownKind: "memory",
            enabled: true,
          },
        }),
      );
      const overview = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (overview._tag !== "overview") throw new Error("Expected granted provider roots");
      const root = overview.overview.controls.providerRoots[0];
      if (root === undefined) throw new Error("Expected the granted root");
      const selection = yield* decodeImportSelection({
        artifactKey: "selected-note",
        revision: f.manifest.contentDigest,
        ranges: [{ first: 0, last: 0 }],
        fingerprint: f.manifest.contentDigest,
        sourceKind: "memory",
      });
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "grant",
          command: {
            _tag: "authorize-import",
            environmentId: f.env.environmentId,
            previewId: "reviewed-preview",
            rootId: root.rootId,
            sharedProjectId: f.projectId,
            selections: [selection],
          },
        }),
      );
      const grants = yield* f.ledger.query(f.actor, {
        _tag: "import-grants",
        environmentId: f.env.environmentId,
        after: null,
        limit: 1,
      });
      if (grants._tag !== "import-grants") throw new Error("Expected account import grants");
      const unrelatedPreview = yield* f.ledger.query(f.actor, {
        _tag: "import-grants",
        environmentId: null,
        after: null,
        limit: 10,
        previewId: Sc.ImportPreviewId.make("unrelated-preview"),
      });
      expect(unrelatedPreview).toEqual({ _tag: "import-grants", grants: [], next: null });
      const grant = grants.grants[0];
      if (grant === undefined) throw new Error("Expected the recorded selection grant");
      expect({
        bindingId: grant.bindingId,
        grantedBy: grant.grantedBy,
        selections: grant.selections,
        next: grants.next,
      }).toEqual({
        bindingId: f.env.credentialId,
        grantedBy: f.actor.accountId,
        selections: [selection],
        next: null,
      });
      const artifact = {
        artifactKey: selection.artifactKey,
        rootId: root.rootId,
        relativePath: "notes.md",
        format: "markdown",
        parserVersion: "selected-markdown-v1",
        byteLength: f.manifest.byteLength,
        revision: selection.revision,
        sourceKind: "memory",
      } satisfies Imports.DiscoveredArtifact;
      const planned = Imports.bindGrant(
        [
          {
            previewId: grant.previewId,
            environmentId: grant.environmentId,
            bindingId: grant.bindingId,
            accountId: grant.grantedBy,
            sharedProjectId: grant.sharedProjectId,
            generation: grant.generation,
            reviewedText: f.text,
            artifact,
            parsed: Imports.parseArtifact(artifact, new TextEncoder().encode(f.text)),
            fingerprint: selection.fingerprint,
          },
        ],
        grant,
      );
      if (planned.kind !== "bound") throw new Error("Expected the immutable reviewed import plan");
      const unit = planned.units[0];
      if (unit === undefined) throw new Error("Expected one selected range");
      const manifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: unit.sourceUnitId,
        sourceClass: "imported-artifact",
        origin: {
          _tag: "import",
          environmentId: grant.environmentId,
          importGrantId: grant.importGrantId,
          previewId: grant.previewId,
          artifactRevision: selection.revision,
          sourceFingerprint: selection.fingerprint,
          importGeneration: grant.generation,
          rootId: root.rootId,
          artifactKey: selection.artifactKey,
        },
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
      const envelope = publication({
        idempotencyKey: "imported",
        batch: { _tag: "imported", importGrantId: grant.importGrantId, items: [manifest] },
      });
      const stored = yield* f.ledger.publish(f.env, envelope);
      expect(stored.items).toEqual([
        {
          index: 0,
          result: {
            _tag: "published",
            ref: { _tag: "source", sourceUnitId: manifest.sourceUnitId },
          },
        },
      ]);
      expect((yield* f.ledger.publish(f.env, envelope)).items).toEqual(stored.items);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "run",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      const claim = yield* f.ledger.claim(f.env, claimRequest);
      if (claim._tag !== "claimed") throw new Error("Expected the selected imported input");
      const result = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "review",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: f.text,
                certainty: "clear",
                evidence: [{ sourceUnitId: manifest.sourceUnitId }],
                supersedes: null,
              },
            ],
            outcomes: [{ input: { sourceUnitId: manifest.sourceUnitId }, outcome: "processed" }],
          },
        }),
      );
      expect(result.items.map((item) => item.result._tag)).toEqual(["review"]);
      const reviews = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: [],
        after: null,
        limit: 100,
      });
      if (reviews._tag !== "records") throw new Error("Expected imported claim review");
      const review = reviews.records[0];
      if (review === undefined) throw new Error("Expected the pending imported claim");
      expect(reviews.records.map((record) => record.body)).toEqual([
        {
          _tag: "review-item",
          reason: "imported-claim",
          scope: { _tag: "project", sharedProjectId: f.projectId },
          candidate: f.text,
          sources: [{ sourceUnitId: manifest.sourceUnitId }],
          contests: null,
        },
      ]);
      const accepted = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-review",
          command: {
            _tag: "resolve-review",
            reviewItem: { recordId: review.recordId, revision: review.revision },
            resolution: "accept-candidate",
          },
        }),
      );
      expect(accepted.outcome._tag).toBe("applied");
      const memories = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["memory"],
        after: null,
        limit: 100,
      });
      if (memories._tag !== "records") throw new Error("Expected explicit user resolution");
      expect(
        memories.records.map((record) => ({ body: record.body, author: record.author })),
      ).toEqual([
        {
          body: {
            _tag: "memory",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            claim: f.text,
            basis: "review-resolved",
            evidence: [{ sourceUnitId: manifest.sourceUnitId }],
          },
          author: { _tag: "user", accountId: f.actor.accountId },
        },
      ]);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "root-off",
          command: {
            _tag: "set-provider-root",
            environmentId: f.env.environmentId,
            kind: root.kind,
            canonicalPath: root.canonicalPath,
            originLabel: root.originLabel,
            enabled: false,
          },
        }),
      );
      expect(yield* Effect.flip(f.ledger.stageChunk(f.env, { ...f.chunk, manifest }))).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "policy",
        }),
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "fences plan-dependent results against the claimed plan baseline [control:sc-publication-plan-baseline]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("plan-baseline");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "routine",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      const addSource = Effect.fn("SharedContextLedgerTest.addPlanSource")(function* (
        index: number,
      ) {
        const manifest = sourceManifest({
          ...f.manifest,
          sourceUnitId: `plan-source-${index}`,
          range: { first: index, last: index },
        });
        yield* allowNextBatch(f.actor.accountId);
        yield* f.ledger.claim(f.env, claimRequest);
        yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
        yield* f.ledger.publish(
          f.env,
          publication({
            idempotencyKey: `source-${index}`,
            batch: { _tag: "captured", items: [manifest] },
          }),
        );
        yield* f.ledger.control(
          f.actor,
          control({
            idempotencyKey: `run-${index}`,
            command: { _tag: "request-run-now", purpose: "day-dream" },
          }),
        );
        const claim = yield* f.ledger.claim(f.env, claimRequest);
        if (claim._tag !== "claimed") throw new Error("Expected the plan source claim");
        return { manifest, claim };
      });
      const propose = Effect.fn("SharedContextLedgerTest.proposePlan")(function* (
        index: number,
        baseAccepted: Sc.RecordRef | null,
        text: string,
      ) {
        const { manifest, claim } = yield* addSource(index);
        const result = yield* f.ledger.publish(
          f.env,
          publication({
            idempotencyKey: `proposal-${index}`,
            batch: {
              _tag: "run-result",
              runId: claim.run.runId,
              claimEpoch: claim.claimEpoch,
              candidates: [
                {
                  _tag: "plan-change",
                  sharedProjectId: f.projectId,
                  baseAccepted,
                  items: [{ key: "same-key", text }],
                  evidence: [{ sourceUnitId: manifest.sourceUnitId }],
                },
              ],
              outcomes: [{ input: { sourceUnitId: manifest.sourceUnitId }, outcome: "processed" }],
            },
          }),
        );
        const item = result.items[0];
        if (item?.result._tag !== "proposal" || item.result.ref._tag !== "record")
          throw new Error("Expected an actual plan proposal");
        const records = yield* f.ledger.query(f.actor, {
          _tag: "records",
          sharedProjectId: f.projectId,
          kinds: ["plan-proposal"],
          after: null,
          limit: 100,
        });
        if (records._tag !== "records") throw new Error("Expected the persisted proposal");
        const id = item.result.ref.recordId;
        const record = records.records.find((record) => record.recordId === id);
        if (record === undefined) throw new Error("Expected the exact proposed revision");
        return { recordId: record.recordId, revision: record.revision };
      });
      const first = yield* propose(0, null, "Original accepted work");
      yield* propose(3, null, "Sibling work on the same baseline");
      const waiting = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (waiting._tag !== "overview") throw new Error("Expected the account overview");
      expect([waiting.overview.reviewItems, waiting.overview.planProposals]).toEqual([0, 2]);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-first",
          command: {
            _tag: "decide-proposal",
            sharedProjectId: f.projectId,
            proposal: first,
            decision: "accept",
          },
        }),
      );
      const records = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["accepted-plan"],
        after: null,
        limit: 100,
      });
      if (records._tag !== "records") throw new Error("Expected accepted work");
      const proposals = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["plan-proposal"],
        after: null,
        limit: 100,
      });
      if (proposals._tag !== "records") throw new Error("Expected open proposals");
      expect(proposals.records.map((record) => record.recordId)).toEqual([]);
      const accepted = records.records[0];
      if (accepted === undefined) throw new Error("Expected the exact accepted baseline");
      const replacement = yield* propose(
        1,
        { recordId: accepted.recordId, revision: accepted.revision },
        "Replacement work with the same key",
      );
      const { manifest, claim } = yield* addSource(2);
      expect(claim.contextRecords).toEqual([accepted]);
      const changed = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "replace",
          command: {
            _tag: "decide-proposal",
            sharedProjectId: f.projectId,
            proposal: replacement,
            decision: "accept",
          },
        }),
      );
      expect(changed.outcome._tag).toBe("applied");
      const result = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "stale-progress",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              {
                _tag: "progress",
                sharedProjectId: f.projectId,
                planItemKey: "same-key",
                state: "done",
                evidenceClass: "observed-check",
                evidence: [{ sourceUnitId: manifest.sourceUnitId }],
              },
            ],
            outcomes: [{ input: { sourceUnitId: manifest.sourceUnitId }, outcome: "processed" }],
          },
        }),
      );
      expect(result.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "expected-revision-conflict" } },
      ]);
      const current = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["accepted-plan", "progress"],
        after: null,
        limit: 100,
      });
      if (current._tag !== "records") throw new Error("Expected current user work");
      expect(current.records.map((record) => record.body)).toEqual([
        {
          _tag: "accepted-plan",
          sharedProjectId: f.projectId,
          items: [{ key: "same-key", text: "Replacement work with the same key" }],
          fromProposal: replacement,
        },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

const PUBLISH_STREAM = "publish-work-stream";
const COVERED_UNITS = 3;

const publishFixtureAt = Effect.fn("SharedContextLedgerTest.publishFixtureAt")(function* (
  size: AccountSize,
) {
  const f = yield* setupCapture(`publish-rows-${size}`);
  const db = yield* RelayDb.RelayDb;
  yield* seedAccountSize(f, size);
  yield* seedPassSources(f, [
    { id: "evidence-memory", ageMs: 1_000 },
    { id: "evidence-progress", ageMs: 2_000 },
  ]);
  const base = yield* encodeSourceManifest(f.manifest);
  if (base.origin._tag !== "capture") throw new Error("Expected a captured source fixture");
  const workScope = {
    workScopeId: "publish-work",
    sharedProjectId: f.projectId,
    environmentId: f.env.environmentId,
    threadId: base.origin.threadId,
    branch: "main",
    label: "Publish work",
  };
  const laterUnits = size === "small" ? 50 : 500;
  const forgottenMemories = size === "small" ? 50 : 500;
  yield* db.insert(Tables.relayScSuppressions).values(
    Array.from({ length: forgottenMemories }, (_, index) => ({
      accountId: f.actor.accountId,
      suppressionId: `forgotten-${index}`,
      recordId: `forgotten-memory-${index}`,
      recordRevision: 1,
      unitIds: [`forgotten-unit-${index}`],
      claimFingerprint: index.toString(16).padStart(64, "0"),
      state: "active" as const,
      changedAt: 1,
    })),
  );
  yield* db.insert(Tables.relayScSources).values(
    Array.from({ length: COVERED_UNITS + laterUnits }, (_, unit) => {
      const manifest = {
        ...base,
        sourceUnitId: `work-${String(unit).padStart(3, "0")}`,
        streamKey: PUBLISH_STREAM,
        range: { first: unit, last: unit },
        workScopeId: workScope.workScopeId,
        workScope,
      };
      return {
        accountId: f.actor.accountId,
        sourceUnitId: manifest.sourceUnitId,
        sharedProjectId: manifest.sharedProjectId,
        streamKey: manifest.streamKey,
        rangeFirst: unit,
        rangeLast: unit,
        origin: manifest.origin,
        manifest,
        state: "published" as const,
        byteLength: manifest.byteLength,
        publishedAt: 1,
        publishedTime: sql`clock_timestamp() - ${`${unit < COVERED_UNITS ? 3_000 + unit : 9 * DAY_MS} milliseconds`}::interval`,
      };
    }),
  );
  yield* enableNightly(f);
  yield* runNow(f, "run");
  return { ...f, workScope, claim: yield* claimedBy(f) };
});

const publishReadsOf = Effect.fn("SharedContextLedgerTest.publishReadsOf")(function* (
  f: Effect.Success<ReturnType<typeof publishFixtureAt>>,
) {
  const memory = (claim: string, supersedes: typeof Sc.RecordRef.Encoded | null) =>
    ({
      _tag: "memory",
      scope: { _tag: "project", sharedProjectId: f.projectId },
      claim,
      certainty: "clear",
      evidence: [{ sourceUnitId: "evidence-memory" }],
      supersedes,
    }) as const;
  const envelope = publication({
    idempotencyKey: "result",
    batch: {
      _tag: "run-result",
      runId: f.claim.run.runId,
      claimEpoch: f.claim.claimEpoch,
      candidates: [
        memory("Keep retained captures for one week.", null),
        memory("Keep retained captures for one week.", null),
        memory("Replace the stored memory.", { recordId: uuidAt(1), revision: 1 }),
        {
          _tag: "working-snapshot",
          workScope: f.workScope,
          summary: "Publish work is in progress.",
          covers: [{ streamKey: PUBLISH_STREAM, throughUnit: COVERED_UNITS - 1 }],
          gaps: [],
        },
        {
          _tag: "progress",
          sharedProjectId: f.projectId,
          planItemKey: "a",
          state: "in-progress",
          evidenceClass: "agent-self-report",
          evidence: [{ sourceUnitId: "evidence-progress" }],
        },
      ],
      outcomes: f.claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
    },
  });
  const { result, rows } = yield* dataRowsOf(
    planTuplesOf(
      f.ledger.publish(f.env, envelope),
      [Tables.relayScRecords, Tables.relayScSources, Tables.relayScRuns].map(getTableName),
    ),
  );
  const refs = result.result.items.map((item) =>
    "ref" in item.result ? stableStringify(item.result.ref) : null,
  );
  return {
    rows,
    tuples: result.tuples,
    results: result.result.items.map((item) => item.result._tag),
    duplicateOfFirst: refs[1] === refs[0],
  };
});

type EchoUse = "disconnected" | "skipped" | "cited";

const echoPublicationAt = Effect.fn("SharedContextLedgerTest.echoPublicationAt")(function* (
  size: AccountSize,
  echo: EchoUse,
) {
  const f = yield* setupCapture(`publish-echo-ancestry-${size}-${echo}`);
  const chain = (size === "small" ? 60 : 600) - 2;
  const chainId = (index: number) => `chain-${String(index).padStart(3, "0")}`;
  yield* seedPassSources(f, [
    { id: "fit" },
    {
      id: "echo",
      sourceClass: "echo",
      ...(echo === "disconnected" ? {} : { copies: [chainId(0)] }),
    },
    ...Array.from({ length: chain }, (_, index) => ({
      id: chainId(index),
      ageMs: 9 * DAY_MS,
      ...(index === chain - 1 ? {} : { copies: [chainId(index + 1)] }),
    })),
  ]);
  yield* enableNightly(f);
  yield* runNow(f, "run");
  const claim = yield* claimedBy(f);
  const { result, rows } = yield* dataRowsOf(
    f.ledger.publish(
      f.env,
      publication({
        idempotencyKey: "result",
        batch: {
          _tag: "run-result",
          runId: claim.run.runId,
          claimEpoch: claim.claimEpoch,
          candidates:
            echo === "cited"
              ? [
                  {
                    _tag: "memory",
                    scope: { _tag: "project", sharedProjectId: f.projectId },
                    claim: "Keep echoed history out.",
                    certainty: "clear",
                    evidence: [{ sourceUnitId: "fit" }, { sourceUnitId: "echo" }],
                    supersedes: null,
                  },
                ]
              : [],
          outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
        },
      }),
    ),
  );
  return { inputs: claim.run.inputCount, rows, items: result.items };
});

const echoPublicationsAt = Effect.fn("SharedContextLedgerTest.echoPublicationsAt")(function* (
  size: AccountSize,
) {
  return {
    disconnected: yield* echoPublicationAt(size, "disconnected"),
    skipped: yield* echoPublicationAt(size, "skipped"),
    cited: yield* echoPublicationAt(size, "cited"),
  };
});

const repeatedSuppressionsAt = Effect.fn("SharedContextLedgerTest.repeatedSuppressionsAt")(
  function* (size: AccountSize) {
    const f = yield* setupCapture(`publish-repeated-suppressions-${size}`);
    const db = yield* RelayDb.RelayDb;
    const scope = { _tag: "project", sharedProjectId: f.projectId } as const;
    const forgottenClaim = "The owner forgot this claim many times.";
    const copiedMemory = uuidAt(2);
    yield* seedPassSources(f, [
      { id: "fit" },
      { id: "forgotten", ageMs: 9 * DAY_MS },
      { id: "copy-of-memory", copiesRecord: copiedMemory, ageMs: 9 * DAY_MS },
    ]);
    const claimFingerprint = Hex.encode(
      sha256(new TextEncoder().encode(stableStringify({ scope, claim: forgottenClaim }))),
    );
    const otherClaim = (index: number) => index.toString(16).padStart(64, "0");
    yield* db.insert(Tables.relayScSuppressions).values(
      Array.from({ length: size === "small" ? 50 : 500 }, (_, index) => [
        {
          suppressionId: `claim-${index}`,
          recordId: uuidAt(1_000 + index),
          unitIds: [`claim-evidence-${index}`],
          claimFingerprint,
        },
        {
          suppressionId: `unit-${index}`,
          recordId: uuidAt(2_000 + index),
          unitIds: ["forgotten", `unit-evidence-${index}`],
          claimFingerprint: otherClaim(index),
        },
        {
          suppressionId: `record-${index}`,
          recordId: copiedMemory,
          unitIds: [`record-evidence-${index}`],
          claimFingerprint: otherClaim(index),
        },
      ])
        .flat()
        .map((suppression) => ({
          ...suppression,
          accountId: f.actor.accountId,
          recordRevision: 1,
          state: "active" as const,
          changedAt: 1,
        })),
    );
    const reversed = yield* Effect.forEach(["claim-0", "unit-0", "record-0"], (suppressionId) =>
      f.ledger
        .control(
          f.actor,
          control({
            idempotencyKey: `reverse-${suppressionId}`,
            command: { _tag: "reverse-suppression", suppressionId, expectedChangedAt: 1 },
          }),
        )
        .pipe(Effect.map((reversal) => reversal.outcome._tag)),
    );
    yield* enableNightly(f);
    yield* runNow(f, "run");
    const claim = yield* claimedBy(f);
    const memory = (text: string, evidence: ReadonlyArray<string>) =>
      ({
        _tag: "memory",
        scope,
        claim: text,
        certainty: "clear",
        evidence: evidence.map((sourceUnitId) => ({ sourceUnitId })),
        supersedes: null,
      }) as const;
    const { result, rows } = yield* dataRowsOf(
      f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "result",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              memory(forgottenClaim, ["fit"]),
              memory("Keep the forgotten source out.", ["fit", "forgotten"]),
              memory("Keep the copied memory out.", ["fit", "copy-of-memory"]),
              memory("Keep fresh history.", ["fit"]),
            ],
            outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
          },
        }),
      ),
    );
    return {
      reversed,
      inputs: ids(claim.inputs),
      rows,
      results: result.items.map((item) =>
        item.result._tag === "rejected" ? item.result.reason : item.result._tag,
      ),
    };
  },
);

const memoryCiting = (f: CaptureFixture, claim: string, evidence: ReadonlyArray<string>) =>
  ({
    _tag: "memory",
    scope: { _tag: "project", sharedProjectId: f.projectId },
    claim,
    certainty: "clear",
    evidence: evidence.map((sourceUnitId) => ({ sourceUnitId })),
    supersedes: null,
  }) as const;

const runResultReadsOf = Effect.fn("SharedContextLedgerTest.runResultReadsOf")(function* (
  f: CaptureFixture,
  candidates: ReadonlyArray<typeof Sc.ModelCandidate.Encoded>,
) {
  yield* enableNightly(f);
  yield* runNow(f, "run");
  const claim = yield* claimedBy(f);
  const { result, rows } = yield* dataRowsOf(
    f.ledger.publish(
      f.env,
      publication({
        idempotencyKey: "result",
        batch: {
          _tag: "run-result",
          runId: claim.run.runId,
          claimEpoch: claim.claimEpoch,
          candidates,
          outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
        },
      }),
    ),
  );
  return {
    inputs: claim.run.inputCount,
    rows,
    results: result.items.map((item) =>
      item.result._tag === "rejected" ? item.result.reason : item.result._tag,
    ),
  };
});

const COPY_HUB_STREAM = "copy-hub-stream";

const copyHubPublicationAt = Effect.fn("SharedContextLedgerTest.copyHubPublicationAt")(function* (
  size: AccountSize,
  reach: "prefix" | "cited",
) {
  const f = yield* setupCapture(`publish-copy-hub-${size}-${reach}`);
  const db = yield* RelayDb.RelayDb;
  const Sources = Tables.relayScSources;
  const leaves = Array.from(
    { length: (size === "small" ? 60 : 600) - 3 },
    (_, index) => `leaf-${String(index).padStart(3, "0")}`,
  );
  yield* seedPassSources(f, [
    { id: "fit" },
    { id: "echo", sourceClass: "echo", copies: ["hub"] },
    { id: "honest-echo", sourceClass: "echo", copies: ["leaf-000"] },
    { id: "hub", sourceClass: "echo", copies: leaves, ageMs: 9 * DAY_MS },
    ...leaves.map((id) => ({ id, ageMs: 9 * DAY_MS })),
  ]);
  const origin = f.manifest.origin;
  if (origin._tag !== "capture") throw new Error("Expected a captured source fixture");
  const workScope = {
    workScopeId: "copy-hub-work",
    sharedProjectId: f.projectId,
    environmentId: f.env.environmentId,
    threadId: origin.threadId,
    branch: "main",
    label: "Copy hub work",
  };
  for (const [sourceUnitId, unit] of [
    ["echo", 0],
    ["fit", 1],
  ] as const)
    yield* db
      .update(Sources)
      .set({
        streamKey: COPY_HUB_STREAM,
        rangeFirst: unit,
        rangeLast: unit,
        manifest: sql`${Sources.manifest} || ${JSON.stringify({
          streamKey: COPY_HUB_STREAM,
          range: { first: unit, last: unit },
          workScopeId: workScope.workScopeId,
          workScope,
        })}::jsonb`,
      })
      .where(and(eq(Sources.accountId, f.actor.accountId), eq(Sources.sourceUnitId, sourceUnitId)));
  return yield* runResultReadsOf(f, [
    reach === "cited"
      ? memoryCiting(f, "Keep copied history out.", ["fit", "echo"])
      : {
          _tag: "working-snapshot",
          workScope,
          summary: "Copy hub work is in progress.",
          covers: [{ streamKey: COPY_HUB_STREAM, throughUnit: 1 }],
          gaps: [],
        },
    memoryCiting(f, "Keep echoed fresh history.", ["fit", "honest-echo"]),
  ]);
});

const copyHubPublicationsAt = Effect.fn("SharedContextLedgerTest.copyHubPublicationsAt")(function* (
  size: AccountSize,
) {
  return {
    prefix: yield* copyHubPublicationAt(size, "prefix"),
    cited: yield* copyHubPublicationAt(size, "cited"),
  };
});

const copyFanPublicationAt = Effect.fn("SharedContextLedgerTest.copyFanPublicationAt")(function* (
  size: AccountSize,
) {
  const f = yield* setupCapture(`publish-copy-fan-${size}`);
  const mids = Array.from({ length: size === "small" ? 4 : 32 }, (_, mid) => ({
    id: `mid-${String(mid).padStart(2, "0")}`,
    leaves: Array.from(
      { length: 32 },
      (_, leaf) => `leaf-${String(mid).padStart(2, "0")}-${String(leaf).padStart(2, "0")}`,
    ),
  }));
  yield* seedPassSources(f, [
    { id: "fit" },
    { id: "fan", sourceClass: "echo", copies: mids.map((mid) => mid.id) },
    { id: "honest-echo", sourceClass: "echo", copies: ["fit"] },
    ...mids.flatMap((mid) => [
      { id: mid.id, sourceClass: "echo" as const, copies: mid.leaves, ageMs: 9 * DAY_MS },
      ...mid.leaves.map((id) => ({ id, ageMs: 9 * DAY_MS })),
    ]),
  ]);
  return yield* runResultReadsOf(f, [
    memoryCiting(f, "Keep fanned history out.", ["fit", "fan"]),
    memoryCiting(f, "Keep echoed fresh history.", ["fit", "honest-echo"]),
  ]);
});

const copyTree = (
  id: string,
  widths: ReadonlyArray<number>,
  source: Omit<PassSource, "id" | "copies">,
): ReadonlyArray<PassSource> => {
  const [width, ...deeper] = widths;
  if (width === undefined) return [{ id, ...source }];
  const children = Array.from({ length: width }, (_, index) => `${id}-${index}`);
  return [
    { id, ...source, copies: children },
    ...children.flatMap((child) => copyTree(child, deeper, { ageMs: 9 * DAY_MS })),
  ];
};

const WIDE_ECHOES = { "three-echoes": [[32], [32], [32]], "deep-echo": [[2, 32]] } as const;

const copyTurnsPublicationAt = Effect.fn("SharedContextLedgerTest.copyTurnsPublicationAt")(
  function* (honest: "a-honest" | "z-honest", wide: keyof typeof WIDE_ECHOES) {
    const f = yield* setupCapture(`publish-copy-turns-${honest}-${wide}`);
    const echoes = WIDE_ECHOES[wide].map((widths, index) => ({ id: `wide-${index}`, widths }));
    yield* seedPassSources(f, [
      { id: "fit" },
      ...echoes.flatMap((echo) => copyTree(echo.id, echo.widths, { sourceClass: "echo" })),
      ...copyTree(honest, [1, 1], { sourceClass: "echo" }),
    ]);
    return yield* runResultReadsOf(f, [
      memoryCiting(f, "Keep wide history out.", ["fit", ...echoes.map((echo) => echo.id)]),
      memoryCiting(f, "Keep honest history.", ["fit", honest]),
    ]);
  },
);

const linkHistoryPublicationAt = Effect.fn("SharedContextLedgerTest.linkHistoryPublicationAt")(
  function* (size: AccountSize) {
    const f = yield* setupCapture(`publish-link-history-${size}`);
    const db = yield* RelayDb.RelayDb;
    const earlierProject = yield* decodeSharedProjectId("earlier-project");
    yield* seedPassSources(f, [
      { id: "fit" },
      { id: "earlier", project: earlierProject, ageMs: 9 * DAY_MS },
    ]);
    yield* db.insert(Tables.relayScProjectLinks).values(
      [
        ...Array.from({ length: size === "small" ? 5 : 50 }, (_, index) => [
          {
            environmentId: f.env.environmentId,
            localProjectId: `earlier-${index}`,
            sharedProjectId: earlierProject,
            state: index % 2 === 0 ? ("unlinked" as const) : ("replaced" as const),
          },
          {
            environmentId: f.env.environmentId,
            localProjectId: `other-${index}`,
            sharedProjectId: `other-project-${index}`,
            state: "active" as const,
          },
        ]).flat(),
        {
          environmentId: "other-environment",
          localProjectId: "earlier",
          sharedProjectId: earlierProject,
          state: "active" as const,
        },
      ].map((link) => ({
        ...link,
        accountId: f.actor.accountId,
        generation: 1,
        captureEnabled: false,
        changedAt: 1,
      })),
    );
    return yield* runResultReadsOf(f, [
      memoryCiting(f, "Keep linked history.", ["fit"]),
      {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Keep unlinked history out.",
        certainty: "clear",
        evidence: [{ sourceUnitId: "fit" }, { sourceUnitId: "earlier" }],
        supersedes: null,
      },
    ]);
  },
);

it.effect(
  "[control:sc-pass-publish-reads-bounded] a run publication reads the same data rows and plan tuples for 60 and 600 sources, 50 and 500 records, 50 and 500 runs, 50 and 500 forgotten memories and 50 and 500 later units of the covered stream, reads the same data rows for 50 and 500 active suppressions of one candidate claim, one read source and one copied memory and keeps each suppressed after one of its suppressions is reversed, reads no copy ancestry behind a skipped echo, reads the same data rows when a covered prefix or a cited echo reaches a copy hub of 57 and 597 sources and for a copy fan of 128 and 1024 sources, refuses each echo whose ancestry passes the copy bounds and publishes beside it a candidate that cites an echo inside them, and publishes a candidate that cites a two-level echo beside one that cites three echoes of 32 sources each, whichever echo sorts first, and beside one that cites an echo of 66 sources, and reads the same data rows for 5 and 50 earlier links of the environment and 5 and 50 active links of other projects, where a project that the environment linked earlier and another environment links now stays out of scope",
  () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const smallFixture = yield* publishFixtureAt("small");
      const largeFixture = yield* publishFixtureAt("large");
      yield* db.$client.unsafe("ANALYZE");
      const small = yield* publishReadsOf(smallFixture);
      const large = yield* publishReadsOf(largeFixture);
      const echoes = yield* echoPublicationsAt("small");
      const largeEchoes = yield* echoPublicationsAt("large");
      const repeated = yield* repeatedSuppressionsAt("small");
      const largeRepeated = yield* repeatedSuppressionsAt("large");
      const hubs = yield* copyHubPublicationsAt("small");
      const largeHubs = yield* copyHubPublicationsAt("large");
      const fan = yield* copyFanPublicationAt("small");
      const largeFan = yield* copyFanPublicationAt("large");
      const honestFirst = yield* copyTurnsPublicationAt("a-honest", "three-echoes");
      const honestLast = yield* copyTurnsPublicationAt("z-honest", "three-echoes");
      const deepBesideHonest = yield* copyTurnsPublicationAt("z-honest", "deep-echo");
      const links = yield* linkHistoryPublicationAt("small");
      const largeLinks = yield* linkHistoryPublicationAt("large");
      const refusedBesideHonest = { inputs: 3, results: ["suppressed-evidence", "published"] };
      expect({
        results: small.results,
        duplicateOfFirst: small.duplicateOfFirst,
        large,
        skippedEcho: echoes.skipped,
        citedEcho: { inputs: echoes.cited.inputs, items: echoes.cited.items },
        largeEchoes,
        repeated: {
          reversed: repeated.reversed,
          inputs: repeated.inputs,
          results: repeated.results,
        },
        largeRepeated,
        hubs: {
          prefix: { inputs: hubs.prefix.inputs, results: hubs.prefix.results },
          cited: { inputs: hubs.cited.inputs, results: hubs.cited.results },
        },
        largeHubs,
        fan: { inputs: fan.inputs, results: fan.results },
        largeFan,
        honestFirst: honestFirst.results,
        honestLast,
        deepBesideHonest: deepBesideHonest.results,
        links: links.results,
        largeLinks,
      }).toEqual({
        results: ["published", "duplicate", "published", "published", "published"],
        duplicateOfFirst: true,
        large: small,
        skippedEcho: { inputs: 2, rows: echoes.disconnected.rows, items: [] },
        citedEcho: {
          inputs: 2,
          items: [{ index: 0, result: { _tag: "rejected", reason: "suppressed-evidence" } }],
        },
        largeEchoes: echoes,
        repeated: {
          reversed: ["applied", "applied", "applied"],
          inputs: ["fit"],
          results: [
            "suppressed-evidence",
            "suppressed-evidence",
            "suppressed-evidence",
            "published",
          ],
        },
        largeRepeated: repeated,
        hubs: { prefix: refusedBesideHonest, cited: refusedBesideHonest },
        largeHubs: hubs,
        fan: refusedBesideHonest,
        largeFan: fan,
        honestFirst: ["suppressed-evidence", "published"],
        honestLast: honestFirst,
        deepBesideHonest: ["published", "published"],
        links: ["published", "out-of-scope"],
        largeLinks: links,
      });
    }).pipe(Effect.provide(testLayer)),
);

const renewRowsAt = Effect.fn("SharedContextLedgerTest.renewRowsAt")(function* (size: AccountSize) {
  const f = yield* setupCapture(`renew-rows-${size}`);
  yield* seedAccountSize(f, size);
  yield* enableNightly(f);
  yield* runNow(f, "run");
  const claim = yield* claimedBy(f);
  const { result, rows } = yield* dataRowsOf(
    f.ledger.renewClaim(f.env, { runId: claim.run.runId, claimEpoch: claim.claimEpoch }),
  );
  return { renewed: result._tag, rows };
});

it.effect(
  "[control:sc-renew-reads-bounded] a claim renewal reads the same data rows for 50 and 500 runs",
  () =>
    Effect.gen(function* () {
      const small = yield* renewRowsAt("small");
      const large = yield* renewRowsAt("large");
      expect({ renewed: small.renewed, large }).toEqual({ renewed: "renewed", large: small });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sc-workscope-rename-relay] a working snapshot publishes with the batch label when its support gives one work scope two labels",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("workscope-rename-relay");
      const origin = f.manifest.origin;
      if (origin._tag !== "capture") throw new Error("Expected a captured source fixture");
      const workScope = {
        workScopeId: "renamed-work",
        sharedProjectId: f.projectId,
        environmentId: f.env.environmentId,
        threadId: origin.threadId,
        branch: "main",
      };
      for (const [unit, label] of ["Task before rename", "Task after rename"].entries()) {
        const manifest = sourceManifest({
          ...f.manifest,
          sourceUnitId: `renamed-${unit}`,
          streamKey: "renamed-stream",
          range: { first: unit, last: unit },
          workScopeId: workScope.workScopeId,
          workScope: { ...workScope, label },
        });
        yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
        yield* f.ledger.publish(
          f.env,
          publication({
            idempotencyKey: `renamed-${unit}`,
            batch: { _tag: "captured", items: [manifest] },
          }),
        );
      }
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const claim = yield* claimedBy(f);
      const result = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "snapshot",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              {
                _tag: "working-snapshot",
                workScope: { ...workScope, label: "Task after rename" },
                summary: "The renamed task continues.",
                covers: [{ streamKey: "renamed-stream", throughUnit: 1 }],
                gaps: [],
              },
            ],
            outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
          },
        }),
      );
      const snapshots = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: f.projectId,
        kinds: ["working-snapshot"],
        after: null,
        limit: 50,
      });
      if (snapshots._tag !== "records") throw new Error("Expected the stored snapshots");
      expect({
        results: result.items.map((item) => item.result._tag),
        outcomes: (yield* inputRowsOf(f.actor.accountId)).map((row) => [
          row.sourceUnitId,
          row.outcome,
        ]),
        labels: snapshots.records.flatMap((record) =>
          record.body._tag === "working-snapshot" ? [record.body.workScope.label] : [],
        ),
      }).toEqual({
        results: ["published"],
        outcomes: [["renamed-1", "processed"]],
        labels: ["Task after rename"],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "rejects a memory whose evidence copies a forgotten source through a copy outside the batch, whose evidence copies a forgotten memory, or whose claim the owner forgot, and publishes one with none of these",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("publish-copy-chain");
      const db = yield* RelayDb.RelayDb;
      const scope = { _tag: "project", sharedProjectId: f.projectId } as const;
      const forgottenClaim = "The owner forgot this claim.";
      yield* seedPassSources(f, [
        { id: "forgotten" },
        { id: "copy-of-forgotten", copies: ["forgotten"], ageMs: 9 * DAY_MS },
        { id: "copy-of-copy", copies: ["copy-of-forgotten"] },
        { id: "copy-of-memory", copiesRecord: uuidAt(2), ageMs: 9 * DAY_MS },
        { id: "fresh", ageMs: 1_000 },
      ]);
      yield* db.insert(Tables.relayScSuppressions).values(
        [
          { recordId: uuidAt(1), unitIds: ["forgotten"], claimFingerprint: "1".repeat(64) },
          { recordId: uuidAt(2), unitIds: ["memory-evidence"], claimFingerprint: "2".repeat(64) },
          {
            recordId: uuidAt(3),
            unitIds: ["claim-evidence"],
            claimFingerprint: Hex.encode(
              sha256(new TextEncoder().encode(stableStringify({ scope, claim: forgottenClaim }))),
            ),
          },
        ].map((suppression) => ({
          ...suppression,
          accountId: f.actor.accountId,
          suppressionId: `suppress-${suppression.recordId}`,
          recordRevision: 1,
          state: "active" as const,
          changedAt: 1,
        })),
      );
      yield* enableNightly(f);
      yield* runNow(f, "run");
      const claim = yield* claimedBy(f);
      const memory = (text: string, evidence: ReadonlyArray<string>) =>
        ({
          _tag: "memory",
          scope,
          claim: text,
          certainty: "clear",
          evidence: evidence.map((sourceUnitId) => ({ sourceUnitId })),
          supersedes: null,
        }) as const;
      const result = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "result",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              memory("Keep the copied source out.", ["fresh", "copy-of-copy"]),
              memory("Keep the copied memory out.", ["fresh", "copy-of-memory"]),
              memory(forgottenClaim, ["fresh"]),
              memory("Keep fresh history.", ["fresh"]),
            ],
            outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
          },
        }),
      );
      expect({
        inputs: ids(claim.inputs),
        results: result.items.map((item) =>
          item.result._tag === "rejected" ? item.result.reason : item.result._tag,
        ),
      }).toEqual({
        inputs: ["fresh"],
        results: ["suppressed-evidence", "suppressed-evidence", "suppressed-evidence", "published"],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "stores user work selection only for its current linked project and permits clear [control:sc-workscope-account-selection]",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("work-selection");
      const db = yield* RelayDb.RelayDb;
      const other = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "other-project",
          command: { _tag: "create-shared-project", name: "Other work" },
        }),
      );
      if (other.outcome._tag !== "applied") throw new Error("Expected another project");
      const otherProject = other.outcome.refs.find((ref) => ref._tag === "shared-project");
      if (otherProject?._tag !== "shared-project")
        throw new Error("Other project reference is missing");
      const scopes = [
        { id: "selected-work", project: f.projectId },
        { id: "other-work", project: otherProject.sharedProjectId },
      ];
      for (const scope of scopes) {
        const snapshot = decodeRecord({
          recordId: scope.id,
          revision: 1,
          changedAt: 1,
          author: { _tag: "routine", runId: "fixture-run", claimEpoch: 1 },
          body: {
            _tag: "working-snapshot",
            workScope: {
              workScopeId: scope.id,
              sharedProjectId: scope.project,
              environmentId: f.env.environmentId,
              threadId: null,
              branch: "main",
              label: scope.id,
            },
            summary: scope.id,
            covers: [],
            gaps: [],
            acceptedPlan: null,
          },
        });
        yield* db.insert(Tables.relayScRecords).values({
          accountId: f.actor.accountId,
          recordId: snapshot.recordId,
          kind: snapshot.body._tag,
          revision: snapshot.revision,
          sharedProjectId: scope.project,
          body: snapshot.body,
          author: snapshot.author,
          state: "active",
          changedAt: snapshot.changedAt,
        });
      }
      const command = {
        _tag: "set-work-scope",
        environmentId: f.env.environmentId,
        localProjectId: "local",
        expectedGeneration: 1,
        workScopeId: "selected-work",
      } satisfies typeof Sc.UserControlCommand.Encoded;
      const rejected = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "wrong-project",
          command: { ...command, workScopeId: "other-work" },
        }),
      );
      expect(rejected.outcome).toEqual({ _tag: "rejected", reason: "not-found" });
      const selected = yield* f.ledger.control(
        f.actor,
        control({ idempotencyKey: "select-work", command }),
      );
      expect(selected.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
      const overview = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (overview._tag !== "overview") throw new Error("Expected current controls");
      expect(overview.overview.controls.workScopeSelections).toEqual([
        {
          environmentId: f.env.environmentId,
          localProjectId: "local",
          sharedProjectId: f.projectId,
          linkGeneration: 1,
          workScopeId: "selected-work",
          label: "selected-work",
          changedAt: selected.accountRevision,
        },
      ]);
      const stale = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "stale-generation",
          command: { ...command, expectedGeneration: 2 },
        }),
      );
      expect(stale.outcome).toEqual({ _tag: "rejected", reason: "link-conflict" });
      const cleared = yield* f.ledger.control(
        f.actor,
        control({ idempotencyKey: "clear-work", command: { ...command, workScopeId: null } }),
      );
      expect(cleared.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
      const after = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (after._tag !== "overview") throw new Error("Expected cleared controls");
      expect(after.overview.controls.workScopeSelections).toEqual([
        {
          environmentId: f.env.environmentId,
          localProjectId: "local",
          sharedProjectId: f.projectId,
          linkGeneration: 1,
          workScopeId: null,
          changedAt: cleared.accountRevision,
        },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

const sourceWorkScopes = Effect.fn("SharedContextLedgerTest.sourceWorkScopes")(function* (
  name: string,
) {
  const f = yield* setupCapture(name);
  const origin = f.manifest.origin;
  if (origin._tag !== "capture") throw new Error("Expected captured source fixture");
  const manifests: Sc.SourceUnitManifest[] = [];
  for (const [index, id] of ["work-a", "work-a", "work-b"].entries()) {
    const threadId = `${id}-thread`;
    const manifest = sourceManifest({
      ...f.manifest,
      sourceUnitId: `${name}-source-${index}`,
      streamKey: `${name}-stream-${index}`,
      origin: { ...origin, threadId },
      workScopeId: id,
      workScope: {
        workScopeId: id,
        sharedProjectId: f.projectId,
        environmentId: f.env.environmentId,
        threadId,
        branch: "main",
        label: `Task ${id}`,
      },
    });
    yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest });
    const published = yield* f.ledger.publish(
      f.env,
      publication({
        idempotencyKey: `${name}-publish-${index}`,
        batch: { _tag: "captured", items: [manifest] },
      }),
    );
    expect(published.items[0]?.result._tag).toBe("published");
    manifests.push(manifest);
  }
  return { ...f, manifests };
});

it.effect(
  "discovers unique source-backed work without snapshots and fences pagination to the current link [control:sc-workscope-source-discovery]",
  () =>
    Effect.gen(function* () {
      const f = yield* sourceWorkScopes("source-choices");
      const query = {
        _tag: "work-scopes",
        environmentId: f.env.environmentId,
        localProjectId: ProjectId.make("local"),
        expectedGeneration: decodeLinkGeneration(1),
        after: null,
        limit: 1,
      } satisfies Sc.AccountQuery;
      const page = yield* f.ledger.query(f.actor, query);
      expect(page._tag).toBe("work-scopes");
      if (page._tag !== "work-scopes") throw new Error("Expected source-backed choices");
      expect(page.scopes.map((scope) => [scope.workScopeId, scope.label])).toEqual([
        ["work-a", "Task work-a"],
      ]);
      expect(page.next).toBe("work-a");
      expect(
        yield* f.ledger.query(f.actor, {
          _tag: "records",
          sharedProjectId: f.projectId,
          kinds: ["working-snapshot"],
          after: null,
          limit: 50,
        }),
      ).toMatchObject({ _tag: "records", records: [], next: null });
      const next = yield* f.ledger.query(f.actor, { ...query, after: page.next });
      expect(next).toMatchObject({
        _tag: "work-scopes",
        scopes: [{ workScopeId: "work-b", label: "Task work-b" }],
        next: null,
      });
      expect(
        yield* f.ledger.query(f.actor, { ...query, expectedGeneration: decodeLinkGeneration(2) }),
      ).toEqual({ _tag: "not-found" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "accepts a user-selected source-only scope and rejects it after its supporting history is deleted [control:sc-workscope-source-selection]",
  () =>
    Effect.gen(function* () {
      const f = yield* sourceWorkScopes("source-selection");
      const command = {
        _tag: "set-work-scope",
        environmentId: f.env.environmentId,
        localProjectId: "local",
        expectedGeneration: 1,
        workScopeId: "work-b",
      } satisfies typeof Sc.UserControlCommand.Encoded;
      const selected = yield* f.ledger.control(
        f.actor,
        control({ idempotencyKey: "choose-source-work", command }),
      );
      expect(selected.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
      const source = f.manifests.find((manifest) => manifest.workScopeId === command.workScopeId);
      if (source === undefined) throw new Error("Expected selected task source");
      const preview = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "source-units", sourceUnitIds: [source.sourceUnitId] },
      });
      if (preview._tag !== "deletion-preview") throw new Error("Expected deletion preview");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete-task-source",
          command: {
            _tag: "delete-scope",
            scope: preview.preview.scope,
            previewDigest: preview.preview.digest,
          },
        }),
      );
      const refused = yield* f.ledger.control(
        f.actor,
        control({ idempotencyKey: "choose-deleted-work", command }),
      );
      expect(refused.outcome).toEqual({ _tag: "rejected", reason: "not-found" });
      const cleared = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "clear-source-work",
          command: { ...command, workScopeId: null },
        }),
      );
      expect(cleared.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["account", "thread-all", "thread-bound"] as const)(
  "[control:sc-recapture-upload-boundary] admits the first new capture after %s deletion without admitting old units",
  (kind) =>
    Effect.gen(function* () {
      const f = yield* setupCapture(`delete-boundary-${kind}`);
      yield* f.ledger.stageChunk(f.env, f.chunk);
      const before = yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "before", batch: { _tag: "captured", items: [f.manifest] } }),
      );
      expect(before.items).toEqual([
        {
          index: 0,
          result: {
            _tag: "published",
            ref: { _tag: "source", sourceUnitId: f.manifest.sourceUnitId },
          },
        },
      ]);
      const scope = decodeDeletionScope(
        kind === "account"
          ? { _tag: "account-archive" }
          : {
              _tag: "thread-history",
              environmentId: f.env.environmentId,
              threadId: "thread",
              throughUnit: kind === "thread-all" ? null : 0,
            },
      );
      const preview = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
      if (preview._tag !== "deletion-preview") throw new Error("Expected deletion preview");
      const deleted = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete",
          command: { _tag: "delete-scope", scope, previewDigest: preview.preview.digest },
        }),
      );
      expect(deleted.outcome._tag).toBe("deletion-accepted");
      const origin = f.manifest.origin;
      if (origin._tag !== "capture") throw new Error("Expected a captured source fixture");
      const fresh = sourceManifest({
        ...f.manifest,
        sourceUnitId: "new-turn",
        streamKey: "new-turn-stream",
        origin: { ...origin, policyRevision: deleted.accountRevision },
      });
      expect(yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: fresh })).toBe(true);
      const after = yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "after", batch: { _tag: "captured", items: [fresh] } }),
      );
      expect(after.items).toEqual([
        {
          index: 0,
          result: { _tag: "published", ref: { _tag: "source", sourceUnitId: fresh.sourceUnitId } },
        },
      ]);
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: fresh.sourceUnitId }),
      ).toEqual({ _tag: "source", source: { manifest: fresh, maskedText: f.text } });
      const stale = sourceManifest({ ...f.manifest, sourceUnitId: "unseen-old-queue" });
      for (const manifest of [stale, { ...f.manifest, origin: fresh.origin }]) {
        expect(yield* Effect.flip(f.ledger.stageChunk(f.env, { ...f.chunk, manifest }))).toEqual(
          new SharedContextLedger.SharedContextUploadRejected({
            accountId: f.actor.accountId,
            reason: "policy",
          }),
        );
      }
      expect(
        yield* f.ledger.query(f.actor, { _tag: "source", sourceUnitId: f.manifest.sourceUnitId }),
      ).toEqual({ _tag: "not-found" });

      if (kind === "thread-bound") {
        const wideThreadId = "w".repeat(4096);
        const wideBoundary = 2147483648;
        const wideManifest = sourceManifest({
          ...f.manifest,
          sourceUnitId: "wide-thread-unit",
          streamKey: "wide-thread-stream",
          origin: {
            ...origin,
            threadId: wideThreadId,
            policyRevision: deleted.accountRevision,
          },
        });
        expect(yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: wideManifest })).toBe(
          true,
        );
        const widePub = yield* f.ledger.publish(
          f.env,
          publication({
            idempotencyKey: "pub-wide-thread",
            batch: { _tag: "captured", items: [wideManifest] },
          }),
        );
        expect(widePub.items[0]?.result._tag).toBe("published");
        const wideScope = decodeDeletionScope({
          _tag: "thread-history",
          environmentId: f.env.environmentId,
          threadId: wideThreadId,
          throughUnit: wideBoundary,
        });
        const widePreview = yield* f.ledger.query(f.actor, {
          _tag: "deletion-preview",
          scope: wideScope,
        });
        if (widePreview._tag !== "deletion-preview")
          throw new Error("Expected wide thread deletion preview");
        expect(widePreview.preview.unitCount).toBe(1);
        const wideDeleted = yield* f.ledger.control(
          f.actor,
          control({
            idempotencyKey: "delete-wide-thread",
            command: {
              _tag: "delete-scope",
              scope: wideScope,
              previewDigest: widePreview.preview.digest,
            },
          }),
        );
        expect(wideDeleted.outcome._tag).toBe("deletion-accepted");
        const staleWide = sourceManifest({
          ...wideManifest,
          sourceUnitId: "wide-thread-stale-upload",
          streamKey: "wide-thread-stale-stream",
        });
        expect(
          yield* Effect.flip(f.ledger.stageChunk(f.env, { ...f.chunk, manifest: staleWide })),
        ).toEqual(
          new SharedContextLedger.SharedContextUploadRejected({
            accountId: f.actor.accountId,
            reason: "policy",
          }),
        );
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-quiet-stage] staging keeps head and snapshot fixed, reflects fresh staged usage in overview, rolls back on failure, and invalidates pre-stage delete previews",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("quiet-stage");
      const db = yield* RelayDb.RelayDb;
      const smallLimit = f.manifest.byteLength * 2;
      yield* db
        .update(Tables.relayScUsage)
        .set({ limitBytes: smallLimit })
        .where(eq(Tables.relayScUsage.accountId, f.actor.accountId));

      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "pub-1", batch: { _tag: "captured", items: [f.manifest] } }),
      );

      const headBefore = yield* f.ledger.binding(f.env, null);
      const snapPage1 = yield* f.ledger.snapshot(f.env, { after: null, limit: 1 });
      if (snapPage1.nextAfter === null) throw new Error("Expected snapshot continuation");
      const snapPosition = {
        epoch: snapPage1.epoch,
        revision: snapPage1.revision,
        changeId: snapPage1.changeId,
      };
      const archivePreview = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "account-archive" },
      });
      if (archivePreview._tag !== "deletion-preview") throw new Error("Expected archive preview");
      const overviewBefore = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (overviewBefore._tag !== "overview") throw new Error("Expected overview before stage");
      expect(overviewBefore.overview.usage.state).toBe("ok");

      const stagedText = "X".repeat(f.manifest.byteLength);
      const stagedBytes = new TextEncoder().encode(stagedText);
      const stagedDigest = decodeContentDigest(Hex.encode(sha256(stagedBytes)));
      const badManifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: "quiet-stage-bad",
        streamKey: "quiet-stage-bad-stream",
        byteLength: stagedBytes.byteLength,
        contentDigest: "0".repeat(64),
        chunks: [{ index: 0, byteLength: stagedBytes.byteLength, digest: stagedDigest }],
      });
      expect(
        yield* Effect.flip(
          f.ledger.stageChunk(f.env, {
            manifest: badManifest,
            index: 0,
            digest: stagedDigest,
            base64: Base64.encode(stagedBytes),
          }),
        ),
      ).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "integrity",
        }),
      );
      const usageAfterFail = yield* db
        .select()
        .from(Tables.relayScUsage)
        .where(eq(Tables.relayScUsage.accountId, f.actor.accountId));
      expect(usageAfterFail[0]?.stagedBytes).toBe(0);

      const secondManifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: "quiet-stage-second",
        streamKey: "quiet-stage-second-stream",
        byteLength: stagedBytes.byteLength,
        contentDigest: stagedDigest,
        chunks: [{ index: 0, byteLength: stagedBytes.byteLength, digest: stagedDigest }],
      });
      const secondChunk = {
        manifest: secondManifest,
        index: 0,
        digest: stagedDigest,
        base64: Base64.encode(stagedBytes),
      };
      // Inject a DB failure after relay_sc_staged_chunks insert so transaction rollback is proven end-to-end.
      yield* db.$client.unsafe(
        `CREATE OR REPLACE FUNCTION fail_usage_once() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           RAISE EXCEPTION 'injected post-chunk usage failure';
         END $$`,
      );
      yield* db.$client.unsafe(
        `CREATE TRIGGER trg_fail_usage_once BEFORE UPDATE ON relay_sc_usage
         FOR EACH ROW EXECUTE FUNCTION fail_usage_once()`,
      );
      const midTxFailure = yield* Effect.flip(f.ledger.stageChunk(f.env, secondChunk));
      expect(midTxFailure._tag).toBe("SharedContextLedgerPersistenceError");
      yield* db.$client.unsafe(`DROP TRIGGER trg_fail_usage_once ON relay_sc_usage`);
      yield* db.$client.unsafe(`DROP FUNCTION fail_usage_once()`);
      const chunksAfterMidTx = yield* db
        .select()
        .from(Tables.relayScStagedChunks)
        .where(
          and(
            eq(Tables.relayScStagedChunks.accountId, f.actor.accountId),
            eq(Tables.relayScStagedChunks.sourceUnitId, secondManifest.sourceUnitId),
          ),
        );
      expect(chunksAfterMidTx).toEqual([]);
      const usageAfterMidTx = yield* db
        .select()
        .from(Tables.relayScUsage)
        .where(eq(Tables.relayScUsage.accountId, f.actor.accountId));
      expect(usageAfterMidTx[0]?.stagedBytes).toBe(0);

      expect(yield* f.ledger.stageChunk(f.env, secondChunk)).toBe(true);
      expect(yield* f.ledger.stageChunk(f.env, secondChunk)).toBe(true);

      const headAfter = yield* f.ledger.binding(f.env, null);
      expect({ revision: headAfter.head, changeId: headAfter.headChangeId }).toEqual({
        revision: headBefore.head,
        changeId: headBefore.headChangeId,
      });

      const drainedRefs: Sc.EntityRef[] = [...snapPage1.refs];
      let nextAfter: Sc.EntityRef | null = snapPage1.nextAfter;
      while (nextAfter !== null) {
        const page: Sc.SnapshotPage = yield* f.ledger.snapshot(f.env, {
          after: nextAfter,
          position: snapPosition,
          limit: 100,
        });
        drainedRefs.push(...page.refs);
        nextAfter = page.nextAfter;
      }
      expect(
        drainedRefs.some(
          (ref) => ref._tag === "source" && ref.sourceUnitId === secondManifest.sourceUnitId,
        ),
      ).toBe(false);

      const overviewAfter = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (overviewAfter._tag !== "overview") throw new Error("Expected overview after stage");
      expect(overviewAfter.overview.revision).toBe(overviewBefore.overview.revision);
      expect(overviewAfter.overview.usage).toEqual({
        storedBytes: f.manifest.byteLength + stagedBytes.byteLength,
        limitBytes: smallLimit,
        state: "uploads-paused",
      });

      const staleDelete = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete-stale-after-stage",
          command: {
            _tag: "delete-scope",
            scope: { _tag: "account-archive" },
            previewDigest: archivePreview.preview.digest,
          },
        }),
      );
      expect(staleDelete.outcome).toEqual({ _tag: "rejected", reason: "stale-preview" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-quiet-lease] renewal keeps head and hydrated run fixed while authoritative lease_expires_at governs resume, takeover, publish and expiry",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("quiet-lease");
      const db = yield* RelayDb.RelayDb;
      const envB: SharedContextLedger.BoundEnvironment = {
        accountId: f.actor.accountId,
        environmentId: environmentId("quiet-lease-env-b"),
        credentialId: "quiet-lease-credential-b",
        environmentPublicKey: "quiet-lease-env-b-key",
      };
      yield* seedEnvironment(f.actor.accountId, envB.environmentId, envB.credentialId);
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "link-b",
          command: {
            _tag: "confirm-project-link",
            environmentId: envB.environmentId,
            localProjectId: "local-b",
            sharedProjectId: f.projectId,
            expectedGeneration: null,
          },
        }),
      );
      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "pub-1", batch: { _tag: "captured", items: [f.manifest] } }),
      );
      yield* enableNightly(f);
      yield* runNow(f, "run-1");

      const claim = yield* claimedBy(f, f.env);
      if (claim.run.state._tag !== "claimed") throw new Error("Expected claimed state");
      const claimTimeLease = claim.run.state.leaseExpiresAt;
      const headAtClaim = yield* f.ledger.binding(f.env, null);
      const snapPage1 = yield* f.ledger.snapshot(f.env, { after: null, limit: 1 });
      const hydratedBefore = yield* f.ledger.hydrate(f.env, {
        refs: [{ _tag: "run", runId: claim.run.runId }],
        sourceBodies: "none",
      });
      const runBefore = hydratedBefore.entities[0];
      if (runBefore === undefined || runBefore.entity._tag !== "run")
        throw new Error("Expected hydrated run");

      const renewed = yield* f.ledger.renewClaim(f.env, {
        runId: claim.run.runId,
        claimEpoch: claim.claimEpoch,
      });
      if (renewed._tag !== "renewed") throw new Error(`Expected renewed, received ${renewed._tag}`);
      const headAfterRenew = yield* f.ledger.binding(f.env, null);
      expect({ revision: headAfterRenew.head, changeId: headAfterRenew.headChangeId }).toEqual({
        revision: headAtClaim.head,
        changeId: headAtClaim.headChangeId,
      });
      if (snapPage1.nextAfter !== null) {
        const snapPage2 = yield* f.ledger.snapshot(f.env, {
          after: snapPage1.nextAfter,
          position: {
            epoch: snapPage1.epoch,
            revision: snapPage1.revision,
            changeId: snapPage1.changeId,
          },
          limit: 100,
        });
        expect(snapPage2.revision).toBe(snapPage1.revision);
      }
      const hydratedAfter = yield* f.ledger.hydrate(f.env, {
        refs: [{ _tag: "run", runId: claim.run.runId }],
        sourceBodies: "none",
      });
      expect(hydratedAfter.entities).toEqual(hydratedBefore.entities);

      const expiredClaimJson = "1970-01-01T00:00:00.000Z";
      yield* db
        .update(Tables.relayScRuns)
        .set({ state: { ...claim.run.state, leaseExpiresAt: expiredClaimJson } })
        .where(eq(Tables.relayScRuns.runId, claim.run.runId));

      const queriedRun = yield* f.ledger.query(f.actor, {
        _tag: "run",
        runId: claim.run.runId,
      });
      if (queriedRun._tag !== "run" || queriedRun.run.state._tag !== "claimed")
        throw new Error("Expected claimed run from query");
      expect(queriedRun.run.state.leaseExpiresAt).toBe(renewed.leaseExpiresAt);

      const overviewMid = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (overviewMid._tag !== "overview") throw new Error("Expected overview");
      const overviewRun = overviewMid.overview.runs.find((r) => r.runId === claim.run.runId);
      if (overviewRun?.state._tag !== "claimed") throw new Error("Expected claimed overview run");
      expect(overviewRun.state.leaseExpiresAt).toBe(renewed.leaseExpiresAt);

      yield* allowNextBatch(f.actor.accountId);
      expect(yield* f.ledger.claim(envB, claimRequest)).toEqual({
        _tag: "held-by-other",
        runId: claim.run.runId,
      });
      const resumed = yield* f.ledger.claim(f.env, claimRequest);
      if (resumed._tag !== "claimed")
        throw new Error(`Expected same-owner resume, received ${resumed._tag}`);
      expect(resumed.run.runId).toBe(claim.run.runId);
      expect(resumed.claimEpoch).toBe(claim.claimEpoch);
      expect(resumed.run.state._tag === "claimed" ? resumed.run.state.leaseExpiresAt : null).toBe(
        renewed.leaseExpiresAt,
      );

      yield* db
        .update(Tables.relayScRuns)
        .set({ leaseExpiresAt: expiredClaimJson })
        .where(eq(Tables.relayScRuns.runId, claim.run.runId));
      yield* allowNextBatch(f.actor.accountId);
      const takeover = yield* f.ledger.claim(envB, claimRequest);
      if (takeover._tag !== "claimed")
        throw new Error(`Expected takeover after T2 expiry, received ${takeover._tag}`);
      expect(takeover.run.runId).toBe(claim.run.runId);
      expect(takeover.claimEpoch).toBe(claim.claimEpoch + 1);
      expect(
        yield* f.ledger.renewClaim(f.env, {
          runId: claim.run.runId,
          claimEpoch: claim.claimEpoch,
        }),
      ).toEqual({ _tag: "fenced", reason: "reassigned" });
      const stalePublish = yield* publishOutcomes(f, claim, "processed", "stale-pub", f.env);
      expect(stalePublish.items[0]?.result).toEqual({ _tag: "rejected", reason: "stale-claim" });

      if (takeover.run.state._tag !== "claimed") throw new Error("Expected takeover claimed");
      const takeoverRenewed = yield* f.ledger.renewClaim(envB, {
        runId: takeover.run.runId,
        claimEpoch: takeover.claimEpoch,
      });
      if (takeoverRenewed._tag !== "renewed") throw new Error("Expected takeover renewal");
      yield* db
        .update(Tables.relayScRuns)
        .set({ state: { ...takeover.run.state, leaseExpiresAt: expiredClaimJson } })
        .where(eq(Tables.relayScRuns.runId, takeover.run.runId));
      const publishedBetween = yield* publishOutcomes(
        f,
        takeover,
        "processed",
        "valid-mid-window-pub",
        envB,
      );
      expect(publishedBetween.items).toEqual([]);
      const finalRun = yield* f.ledger.query(f.actor, { _tag: "run", runId: claim.run.runId });
      expect(finalRun._tag === "run" ? finalRun.run.state._tag : null).toBe("published");
      expect(claimTimeLease).not.toBe(expiredClaimJson);
    }).pipe(Effect.provide(quietTestLayer)),
);

it.effect(
  "[control:sco-s1-quiet-lease-compat] default phase-1 renewal dual-writes state.leaseExpiresAt so pre-S1 relays agree on claim authority during rolling deploy",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("quiet-lease-compat");
      const db = yield* RelayDb.RelayDb;
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "enable-routine-compat",
          command: {
            _tag: "set-routine",
            enabled: true,
            schedule: { localTime: "02:00", timeZone: "UTC" },
          },
        }),
      );
      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-compat",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "run-now-compat",
          command: { _tag: "request-run-now", purpose: "day-dream" },
        }),
      );
      const claim = yield* f.ledger.claim(f.env, { purpose: "day-dream", claimGate: true });
      if (claim._tag !== "claimed" || claim.run.state._tag !== "claimed")
        throw new Error(`Expected claimed batch, received ${claim._tag}`);
      const expiredJsonLease = "1970-01-01T00:00:00.000Z";
      yield* db
        .update(Tables.relayScRuns)
        .set({ state: { ...claim.run.state, leaseExpiresAt: expiredJsonLease } })
        .where(eq(Tables.relayScRuns.runId, claim.run.runId));

      const renewed = yield* f.ledger.renewClaim(f.env, {
        runId: claim.run.runId,
        claimEpoch: claim.claimEpoch,
      });
      if (renewed._tag !== "renewed") throw new Error("Expected compat renewal");

      const [persisted] = yield* db
        .select({
          state: Tables.relayScRuns.state,
          leaseExpiresAt: Tables.relayScRuns.leaseExpiresAt,
        })
        .from(Tables.relayScRuns)
        .where(eq(Tables.relayScRuns.runId, claim.run.runId));
      expect(Date.parse(persisted?.leaseExpiresAt ?? "")).toBe(Date.parse(renewed.leaseExpiresAt));
      expect(persisted?.state._tag === "claimed" ? persisted.state.leaseExpiresAt : null).toBe(
        renewed.leaseExpiresAt,
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-snapshot-resume] snapshot matches stableStringify across all 10 tags, special link IDs, tombstones and omitted staging rows, bounds identity reads and detects visible changes",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("snap-resume");
      const db = yield* RelayDb.RelayDb;

      yield* f.ledger.stageChunk(f.env, f.chunk);
      yield* f.ledger.publish(
        f.env,
        publication({ idempotencyKey: "pub-1", batch: { _tag: "captured", items: [f.manifest] } }),
      );
      const deletedManifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: "snap-tombstone-source",
        streamKey: "snap-tombstone-stream",
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: deletedManifest });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-2",
          batch: { _tag: "captured", items: [deletedManifest] },
        }),
      );
      const stagingManifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: "snap-staging-only",
        streamKey: "snap-staging-only-stream",
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: stagingManifest });

      const delPrev = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "source-units", sourceUnitIds: [deletedManifest.sourceUnitId] },
      });
      if (delPrev._tag !== "deletion-preview") throw new Error("Expected deletion preview");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "del-1",
          command: {
            _tag: "delete-scope",
            scope: { _tag: "source-units", sourceUnitIds: [deletedManifest.sourceUnitId] },
            previewDigest: delPrev.preview.digest,
          },
        }),
      );

      for (const localId of [
        "proj",
        "proj-alpha",
        'proj"quoted\\slash',
        "proj-\u{1F680}-rocket",
        "proj-\uE000-bmp",
      ]) {
        yield* f.ledger.control(
          f.actor,
          control({
            idempotencyKey: `link-${localId}`,
            command: {
              _tag: "confirm-project-link",
              environmentId: f.env.environmentId,
              localProjectId: localId,
              sharedProjectId: f.projectId,
              expectedGeneration: null,
            },
          }),
        );
      }
      yield* seedRecords(f.actor.accountId, [
        seedRecord("rec-1", scopedBody("memory", f.projectId, "m1"), f.projectId, "active"),
        seedRecord('rec-"quote"', scopedBody("memory", f.projectId, "m2"), f.projectId, "active"),
        seedRecord("rec-\u{1F680}", scopedBody("memory", f.projectId, "m3"), f.projectId, "active"),
      ]);
      yield* db.insert(Tables.relayScSuppressions).values({
        accountId: f.actor.accountId,
        suppressionId: "sup-1",
        recordId: "rec-1",
        recordRevision: 1,
        unitIds: [f.manifest.sourceUnitId],
        claimFingerprint: "a".repeat(64),
        state: "active",
        changedAt: 1,
      });
      yield* db.insert(Tables.relayScImportGrants).values({
        accountId: f.actor.accountId,
        importGrantId: "grant-1",
        previewId: "prev-1",
        rootId: "root-1",
        environmentId: f.env.environmentId,
        bindingId: f.env.credentialId,
        sharedProjectId: f.projectId,
        generation: 1,
        selections: [],
        state: "authorized",
        changedAt: 1,
      });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "prop-1",
          batch: {
            _tag: "propose-control",
            proposer: { _tag: "thread-agent", threadId: "t1", driver: "codex" },
            command: {
              _tag: "correct-memory",
              scope: { _tag: "personal" },
              statement: "Keep snapshots ordered.",
              supersedes: null,
            },
          },
        }),
      );
      yield* enableNightly(f);
      yield* runNow(f, "snap-run");

      const drain = (limit: number) =>
        Effect.gen(function* () {
          const all: Sc.EntityRef[] = [];
          const first: Sc.SnapshotPage = yield* f.ledger.snapshot(f.env, { after: null, limit });
          const position = {
            epoch: first.epoch,
            revision: first.revision,
            changeId: first.changeId,
          };
          all.push(...first.refs);
          let after: Sc.EntityRef | null = first.nextAfter;
          while (after !== null) {
            const page: Sc.SnapshotPage = yield* f.ledger.snapshot(f.env, {
              after,
              position,
              limit,
            });
            all.push(...page.refs);
            after = page.nextAfter;
          }
          return { refs: all, position };
        });

      const byOne = yield* drain(1);
      const byHundred = yield* drain(100);
      expect(byOne.refs).toEqual(byHundred.refs);

      const sortedOracle = [...byHundred.refs].toSorted((a, b) => {
        const left = stableStringify(a);
        const right = stableStringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      });
      expect(byHundred.refs).toEqual(sortedOracle);
      expect(new Set(byHundred.refs.map(stableStringify)).size).toBe(byHundred.refs.length);
      expect(new Set(byHundred.refs.map((ref) => ref._tag)).size).toBe(10);
      expect(
        byHundred.refs.some(
          (ref) => ref._tag === "source" && ref.sourceUnitId === stagingManifest.sourceUnitId,
        ),
      ).toBe(false);
      expect(
        byHundred.refs.some(
          (ref) => ref._tag === "source" && ref.sourceUnitId === deletedManifest.sourceUnitId,
        ),
      ).toBe(true);

      yield* seedRecords(
        f.actor.accountId,
        Array.from({ length: 220 }, (_, index) =>
          seedRecord(
            `bulk-rec-${String(index).padStart(4, "0")}`,
            scopedBody("memory", f.projectId, `bulk ${index}`),
            f.projectId,
            "active",
          ),
        ),
      );
      const page1Bounded = yield* dataRowsOf(f.ledger.snapshot(f.env, { after: null, limit: 100 }));
      expect(page1Bounded.result.refs.length).toBe(100);
      expect(page1Bounded.result.nextAfter).not.toBeNull();
      const page2Bounded = yield* dataRowsOf(
        f.ledger.snapshot(f.env, {
          after: page1Bounded.result.nextAfter,
          position: {
            epoch: page1Bounded.result.epoch,
            revision: page1Bounded.result.revision,
            changeId: page1Bounded.result.changeId,
          },
          limit: 100,
        }),
      );
      expect(page2Bounded.result.refs.length).toBe(100);
      // 101 identity rows + small fixed head/controls/env check rows.
      expect(page2Bounded.rows).toBeLessThanOrEqual(115);

      const thirdManifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: "snap-race-publish",
        streamKey: "snap-race-stream",
      });
      yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: thirdManifest });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-race",
          batch: { _tag: "captured", items: [thirdManifest] },
        }),
      );
      const changed = yield* Effect.flip(
        f.ledger.snapshot(f.env, {
          after: page1Bounded.result.nextAfter,
          position: {
            epoch: page1Bounded.result.epoch,
            revision: page1Bounded.result.revision,
            changeId: page1Bounded.result.changeId,
          },
          limit: 100,
        }),
      );
      expect(changed).toEqual(
        new SharedContextLedger.SharedContextSnapshotChanged({ accountId: f.actor.accountId }),
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-suppression-cursor] suppression paging drains 101 tied rows identically to legacy overview, isolates cross-account boundary IDs, handles boundary reversal and returns not-found on missing cursor",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("sup-cursor");
      const other = yield* setupCapture("sup-cursor-other");
      const db = yield* RelayDb.RelayDb;

      const supIds = Array.from({ length: 101 }, (_, i) => `sup-${String(i + 1).padStart(3, "0")}`);
      yield* seedRecords(
        f.actor.accountId,
        supIds.map((id, i) =>
          seedRecord(
            `rec-${id}`,
            scopedBody("memory", f.projectId, `mem ${i}`),
            f.projectId,
            "active",
          ),
        ),
      );
      yield* db.insert(Tables.relayScSuppressions).values(
        supIds.map((suppressionId, i) => ({
          accountId: f.actor.accountId,
          suppressionId,
          recordId: `rec-${suppressionId}`,
          recordRevision: 1,
          unitIds: [f.manifest.sourceUnitId],
          claimFingerprint: String(i).padStart(64, "0"),
          state: "active" as const,
          changedAt: 3,
        })),
      );
      // Same boundary suppressionId in another account must not affect account A's cursor lookup.
      yield* db.insert(Tables.relayScSuppressions).values({
        accountId: other.actor.accountId,
        suppressionId: "sup-050",
        recordId: "other-rec",
        recordRevision: 1,
        unitIds: [other.manifest.sourceUnitId],
        claimFingerprint: "f".repeat(64),
        state: "active",
        changedAt: 1,
      });

      const legacy = yield* f.ledger.query(f.actor, { _tag: "overview", summary: false });
      if (legacy._tag !== "overview") throw new Error("Expected legacy overview");
      expect(legacy.overview.suppressions.length).toBe(101);
      expect(legacy.overview.capabilities).toBeUndefined();
      expect(legacy.overview.omitted?.suppressions).toBeUndefined();

      const summary = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (summary._tag !== "overview") throw new Error("Expected summary overview");
      expect(summary.overview.capabilities).toEqual({
        summary: true,
        suppressionPages: true,
        renameSharedProject: true,
        reviewedPreviewDigest: true,
        batchControl: true,
      });
      expect(summary.overview.suppressions.length).toBe(50);
      expect(summary.overview.omitted?.suppressions).toBe(51);

      const drained: Sc.Suppression[] = [];
      let after: Sc.SuppressionId | null = null;
      const pageSizes: number[] = [];
      for (;;) {
        const page: Sc.AccountQueryResult = yield* f.ledger.query(f.actor, {
          _tag: "suppressions",
          after,
          limit: Sc.OVERVIEW_SUPPRESSION_LIMIT,
        });
        if (page._tag !== "suppressions")
          throw new Error(`Expected suppressions page, received ${page._tag}`);
        drained.push(...page.suppressions);
        pageSizes.push(page.suppressions.length);
        if (page.next === null) break;
        after = page.next;
      }
      expect(pageSizes).toEqual([50, 50, 1]);
      expect(drained).toEqual(legacy.overview.suppressions);

      const boundaryRow = summary.overview.suppressions.at(-1)!;
      const boundaryId = boundaryRow.suppressionId;
      expect(boundaryId).toBe("sup-050");
      const reversed = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "reverse-boundary",
          command: {
            _tag: "reverse-suppression",
            suppressionId: boundaryId,
            expectedChangedAt: boundaryRow.changedAt,
          },
        }),
      );
      expect(reversed.outcome._tag).toBe("applied");

      // Continuation with the boundary's original changedAt MUST reject with not-found rather than repeating sup-001..sup-049.
      const movedBoundary = yield* f.ledger.query(f.actor, {
        _tag: "suppressions",
        after: boundaryId,
        afterChangedAt: boundaryRow.changedAt,
        limit: 50,
      });
      expect(movedBoundary).toEqual({ _tag: "not-found" });

      const refreshedSummary = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (refreshedSummary._tag !== "overview") throw new Error("Expected refreshed summary");
      expect(refreshedSummary.overview.suppressions[0]?.suppressionId).toBe(boundaryId);
      expect(refreshedSummary.overview.suppressions[0]?.state).toBe("reversed");
      expect(refreshedSummary.overview.omitted?.suppressions).toBe(51);

      const missingBoundary = yield* f.ledger.query(f.actor, {
        _tag: "suppressions",
        after: decodeSuppressionId("does-not-exist"),
        limit: 50,
      });
      expect(missingBoundary).toEqual({ _tag: "not-found" });

      const foreignOnlyBoundary = yield* f.ledger.query(other.actor, {
        _tag: "suppressions",
        after: decodeSuppressionId("sup-051"),
        limit: 50,
      });
      expect(foreignOnlyBoundary).toEqual({ _tag: "not-found" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-summary-detail-ledger] overview preserves legacy and summary:false full details while summary:true omits run inputOutcomes and exposes full too-large detail via query(run)",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("summary-detail");
      const db = yield* RelayDb.RelayDb;

      const bigText = "B".repeat(DAY_DREAM_BOUNDS.maxInputBytes + 1);
      const bigBytes = new TextEncoder().encode(bigText);
      const bigDigest = decodeContentDigest(Hex.encode(sha256(bigBytes)));
      const bigManifest = sourceManifest({
        ...f.manifest,
        sourceUnitId: "summary-too-large",
        streamKey: "summary-too-large-stream",
        byteLength: bigBytes.byteLength,
        contentDigest: bigDigest,
        chunks: [{ index: 0, byteLength: bigBytes.byteLength, digest: bigDigest }],
      });
      yield* f.ledger.stageChunk(f.env, {
        manifest: bigManifest,
        index: 0,
        digest: bigDigest,
        base64: Base64.encode(bigBytes),
      });
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-big",
          batch: { _tag: "captured", items: [bigManifest] },
        }),
      );
      yield* enableNightly(f);
      yield* runNow(f, "run-big");
      yield* f.ledger.claim(f.env, claimRequest);

      yield* db.insert(Tables.relayScRuns).values({
        accountId: f.actor.accountId,
        runId: "legacy-failed-run",
        purpose: "day-dream",
        dueKey: "UTC:2026-11-29",
        state: { _tag: "published", publishedAt: 2 },
        joinedRequests: 0,
        claimEpoch: 1,
        claimPlanRefs: [],
        changedAt: 2,
        requestedAt: "2026-11-29T02:00:00.000Z",
        passId: null,
      });
      yield* db.insert(Tables.relayScRunInputs).values([
        {
          accountId: f.actor.accountId,
          runId: "legacy-failed-run",
          sourceUnitId: "legacy-unit-ok",
          outcome: "processed",
          outcomeReason: null,
          outcomeDetail: null,
        },
        {
          accountId: f.actor.accountId,
          runId: "legacy-failed-run",
          sourceUnitId: "legacy-unit-fail",
          outcome: "failed",
          outcomeReason: "generation-failed",
          outcomeDetail: null,
        },
      ]);

      yield* db.insert(Tables.relayScRecords).values({
        accountId: f.actor.accountId,
        recordId: "sum-rec-50",
        revision: 1,
        kind: "memory",
        sharedProjectId: null,
        state: "active",
        author: { _tag: "routine", runId: "legacy-failed-run", claimEpoch: 1 },
        body: {
          _tag: "memory",
          scope: { _tag: "personal" },
          claim: "Older forgotten memory outside 50-item summary window",
          basis: "owner-input",
          evidence: [],
        },
        changedAt: 10,
      });

      yield* db.insert(Tables.relayScSuppressions).values(
        Array.from({ length: 51 }, (_, i) => ({
          accountId: f.actor.accountId,
          suppressionId: `sum-sup-${String(i + 1).padStart(3, "0")}`,
          recordId: `sum-rec-${i}`,
          recordRevision: 1,
          unitIds: [bigManifest.sourceUnitId],
          claimFingerprint: String(i).padStart(64, "0"),
          state: "active" as const,
          changedAt: 10,
        })),
      );

      const defaultOverview = yield* f.ledger.query(f.actor, { _tag: "overview" });
      const explicitLegacy = yield* f.ledger.query(f.actor, { _tag: "overview", summary: false });
      const summaryOverview = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (
        defaultOverview._tag !== "overview" ||
        explicitLegacy._tag !== "overview" ||
        summaryOverview._tag !== "overview"
      )
        throw new Error("Expected all three overview modes");

      expect(defaultOverview.overview.suppressions.length).toBe(51);
      expect(explicitLegacy.overview.suppressions.length).toBe(51);
      expect(defaultOverview.overview.capabilities).toBeUndefined();
      expect(explicitLegacy.overview.capabilities).toBeUndefined();
      expect(defaultOverview.overview.runs[0]?.inputOutcomes).toEqual([
        {
          input: { sourceUnitId: bigManifest.sourceUnitId },
          outcome: "ineligible",
          reason: "budget",
          detail: "too-large",
        },
      ]);
      expect(explicitLegacy.overview.runs[0]?.inputOutcomes).toEqual(
        defaultOverview.overview.runs[0]?.inputOutcomes,
      );

      expect(summaryOverview.overview.capabilities).toEqual({
        summary: true,
        suppressionPages: true,
        renameSharedProject: true,
        reviewedPreviewDigest: true,
        batchControl: true,
      });
      expect(summaryOverview.overview.suppressions.length).toBe(50);
      expect(summaryOverview.overview.omitted?.suppressions).toBe(1);
      expect(summaryOverview.overview.omitted?.runInputs).toBe(3);
      const summaryRun = summaryOverview.overview.runs[0];
      if (summaryRun === undefined) throw new Error("Expected summary run");
      expect(summaryRun.inputOutcomes).toBeUndefined();
      expect(summaryRun.inputCount).toBe(1);
      expect(summaryRun.outcomeCounts).toEqual({
        processed: 0,
        failed: 0,
        ineligible: 1,
        cancelled: 0,
      });
      const legacySummaryRun = summaryOverview.overview.runs.find(
        (run) => run.runId === "legacy-failed-run",
      );
      expect(legacySummaryRun?.inputOutcomes).toBeUndefined();
      expect(legacySummaryRun?.outcomeCounts).toEqual({
        processed: 1,
        failed: 1,
        ineligible: 0,
        cancelled: 0,
      });
      expect(summaryOverview.overview.passes?.[0]?.outcomes).toEqual({
        processed: 0,
        failed: 0,
        ineligible: 1,
        cancelled: 0,
      });

      // Off-window suppression (sum-sup-051) is omitted from summaryOverview.suppressions
      // yet returned alongside the displayed memory by query(records).
      expect(
        summaryOverview.overview.suppressions.some((s) => s.suppressionId === "sum-sup-051"),
      ).toBe(false);
      const recordsWithSuppression = yield* f.ledger.query(f.actor, {
        _tag: "records",
        sharedProjectId: null,
        kinds: ["memory"],
        after: null,
        limit: 50,
      });
      if (recordsWithSuppression._tag !== "records") throw new Error("Expected records");
      expect(recordsWithSuppression.suppressions?.map((s) => s.suppressionId)).toEqual([
        "sum-sup-051",
      ]);

      const runDetail = yield* f.ledger.query(f.actor, { _tag: "run", runId: summaryRun.runId });
      if (runDetail._tag !== "run") throw new Error("Expected run detail");
      expect(runDetail.run.inputOutcomes).toEqual([
        {
          input: { sourceUnitId: bigManifest.sourceUnitId },
          outcome: "ineligible",
          reason: "budget",
          detail: "too-large",
        },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-preview-witness-ledger] account-archive preview caps display at 200 with omitted.derived while digest witnesses all 201 records and rejects tail replacement or legacy digests",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("preview-witness");
      const db = yield* RelayDb.RelayDb;

      yield* seedRecords(
        f.actor.accountId,
        Array.from({ length: 201 }, (_, i) =>
          seedRecord(
            `rec-${String(i).padStart(4, "0")}`,
            scopedBody("memory", f.projectId, `mem ${i}`),
            f.projectId,
            "active",
          ),
        ),
      );
      yield* db
        .update(Tables.relayScUsage)
        .set({ storedBytes: 1_000_000 })
        .where(eq(Tables.relayScUsage.accountId, f.actor.accountId));

      // Legacy callers omitting summary receive complete disclosure (all 201 derived records, no omitted field).
      const legacyPreview = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "account-archive" },
      });
      if (legacyPreview._tag !== "deletion-preview")
        throw new Error("Expected legacy archive preview");
      expect(legacyPreview.preview.derived.length).toBe(201);
      expect(legacyPreview.preview.omitted).toBeUndefined();

      // Capable clients passing summary: true receive the 200-record display cap with explicit omitted.derived and identical digest.
      const preview1 = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "account-archive" },
        summary: true,
      });
      if (preview1._tag !== "deletion-preview") throw new Error("Expected archive preview");
      expect(preview1.preview.derived.length).toBe(200);
      expect(preview1.preview.omitted).toEqual({ derived: 1 });
      expect(preview1.preview.digest).toBe(legacyPreview.preview.digest);

      // Legacy relay digest (without units array) must be rejected with zero deletions.
      const legacyDigest = Hex.encode(
        sha256(
          new TextEncoder().encode(
            stableStringify({
              accountId: f.actor.accountId,
              revision: 4,
              scope: { _tag: "account-archive" },
              unitCount: preview1.preview.unitCount,
              derived: preview1.preview.derived,
            }),
          ),
        ),
      );
      const rejectLegacy = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "reject-legacy-digest",
          command: {
            _tag: "delete-scope",
            scope: { _tag: "account-archive" },
            previewDigest: legacyDigest,
          },
        }),
      );
      expect(rejectLegacy.outcome).toEqual({ _tag: "rejected", reason: "stale-preview" });

      // Replace the hidden 201st record keeping total derived count equal (201) at the same head revision.
      yield* db
        .delete(Tables.relayScRecords)
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, "rec-0200"),
          ),
        );
      yield* seedRecords(f.actor.accountId, [
        seedRecord(
          "rec-0200-replaced",
          scopedBody("memory", f.projectId, "replacement"),
          f.projectId,
          "active",
        ),
      ]);

      const rejectStaleTail = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "reject-stale-tail",
          command: {
            _tag: "delete-scope",
            scope: { _tag: "account-archive" },
            previewDigest: preview1.preview.digest,
          },
        }),
      );
      expect(rejectStaleTail.outcome).toEqual({ _tag: "rejected", reason: "stale-preview" });
      const survivingAfterReject = yield* db
        .select({ recordId: Tables.relayScRecords.recordId })
        .from(Tables.relayScRecords)
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.state, "active"),
          ),
        );
      expect(survivingAfterReject.length).toBe(201);

      const preview2 = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "account-archive" },
      });
      if (preview2._tag !== "deletion-preview") throw new Error("Expected fresh archive preview");
      expect(preview2.preview.digest).not.toBe(preview1.preview.digest);
      const accepted = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-fresh-archive",
          command: {
            _tag: "delete-scope",
            scope: { _tag: "account-archive" },
            previewDigest: preview2.preview.digest,
          },
        }),
      );
      expect(accepted.outcome._tag).toBe("deletion-accepted");
      const survivingAfterDelete = yield* db
        .select({ recordId: Tables.relayScRecords.recordId })
        .from(Tables.relayScRecords)
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.state, "active"),
          ),
        );
      expect(survivingAfterDelete.length).toBe(0);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s1-topic-overflow] Topic paging and set-work-scope preserve JS UTF-16 order and precedence across 511/512/513-byte BMP and supplementary IDs and ignore unrelated projects",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("topic-overflow");
      const db = yield* RelayDb.RelayDb;

      const id511 = `${"a".repeat(504)}\u{1F680}\uE000`; // 504 + 4 + 3 = 511 UTF-8 bytes
      const id512 = `${"a".repeat(505)}\u{1F680}\uE000`; // 505 + 4 + 3 = 512 UTF-8 bytes
      const id513 = `${"a".repeat(506)}\u{1F680}\uE000`; // 506 + 4 + 3 = 513 UTF-8 bytes
      const idOverWins = `${"b".repeat(510)}\u{1F680}`; // 514 UTF-8 bytes (oversized snapshot beats source)
      const idBmp = `z-\uE000-bmp`;
      const idSupp = `z-\u{1F680}-supp`;
      expect(new TextEncoder().encode(id511).byteLength).toBe(511);
      expect(new TextEncoder().encode(id512).byteLength).toBe(512);
      expect(new TextEncoder().encode(id513).byteLength).toBe(513);
      expect(new TextEncoder().encode(idOverWins).byteLength).toBe(514);

      const base = yield* encodeSourceManifest(f.manifest);
      const sourceSpecs = [
        { id: "src-511", stream: "st-511", scopeId: id511, label: "Source 511" },
        { id: "src-512", stream: "st-512", scopeId: id512, label: "Source 512" },
        { id: "src-513", stream: "st-513", scopeId: id513, label: "Source 513" },
        { id: "src-over", stream: "st-over", scopeId: idOverWins, label: "Source Overridden" },
        { id: "src-bmp", stream: "st-bmp", scopeId: idBmp, label: "BMP Topic" },
        { id: "src-supp", stream: "st-supp", scopeId: idSupp, label: "Supp Topic" },
      ] as const;
      yield* db.insert(Tables.relayScSources).values(
        sourceSpecs.map((spec, idx) => {
          const origin =
            base.origin._tag === "capture"
              ? { ...base.origin, threadId: `th-${idx}` }
              : base.origin;
          const manifest = {
            ...base,
            sourceUnitId: spec.id,
            streamKey: spec.stream,
            origin,
            workScopeId: spec.scopeId,
            workScope: {
              workScopeId: spec.scopeId,
              sharedProjectId: f.projectId,
              environmentId: f.env.environmentId,
              threadId: `th-${idx}`,
              branch: "main",
              label: spec.label,
            },
          };
          return {
            accountId: f.actor.accountId,
            sourceUnitId: spec.id,
            sharedProjectId: f.projectId,
            streamKey: spec.stream,
            rangeFirst: 0,
            rangeLast: 0,
            origin: manifest.origin,
            manifest,
            state: "published" as const,
            byteLength: manifest.byteLength,
            publishedAt: 10 + idx,
          };
        }),
      );

      // Oversized covered working-snapshot beats the source candidate for idOverWins.
      yield* seedRecords(f.actor.accountId, [
        seedRecord(
          "snap-over-wins",
          {
            _tag: "working-snapshot",
            workScope: {
              workScopeId: idOverWins,
              sharedProjectId: f.projectId,
              environmentId: f.env.environmentId,
              threadId: "th-snap",
              branch: "feat/over",
              label: "Snapshot Wins Over Source",
            },
            summary: "Snapshot summary",
            covers: [{ streamKey: "st-over", throughUnit: 0 }],
            gaps: [],
            acceptedPlan: null,
          },
          f.projectId,
          "active",
        ),
      ]);

      const drainTopics = Effect.gen(function* () {
        const scopes: Sc.WorkScope[] = [];
        let after: Sc.WorkScopeId | null = null;
        for (;;) {
          const page: Sc.AccountQueryResult = yield* f.ledger.query(f.actor, {
            _tag: "work-scopes",
            environmentId: f.env.environmentId,
            localProjectId: decodeProjectId("local"),
            expectedGeneration: decodeLinkGeneration(1),
            after,
            limit: 1,
          });
          if (page._tag !== "work-scopes")
            throw new Error(`Expected work-scopes, got ${page._tag}`);
          scopes.push(...page.scopes);
          if (page.next === null) return scopes;
          after = page.next;
        }
      });

      const expectedIds = [id511, id512, id513, idOverWins, idBmp, idSupp].toSorted((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      const drained = yield* drainTopics;
      expect(drained.map((s) => s.workScopeId)).toEqual(expectedIds);
      expect(drained.find((s) => s.workScopeId === idOverWins)?.label).toBe(
        "Snapshot Wins Over Source",
      );

      for (const [idx, scopeId] of [id511, id512, id513, idOverWins].entries()) {
        const setRes = yield* f.ledger.control(
          f.actor,
          control({
            idempotencyKey: `set-scope-${idx}`,
            command: {
              _tag: "set-work-scope",
              environmentId: f.env.environmentId,
              localProjectId: "local",
              expectedGeneration: 1,
              workScopeId: scopeId,
            },
          }),
        );
        expect(setRes.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
      }

      // Unrelated project noise (50 vs 500 sources/snapshots) must add 0 WireDataRows to this project's Topic queries.
      const otherProjCreated = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "other-proj",
          command: { _tag: "create-shared-project", name: "Other Topic Project" },
        }),
      );
      if (otherProjCreated.outcome._tag !== "applied") throw new Error("Expected other project");
      const otherProjRef = otherProjCreated.outcome.refs.find((r) => r._tag === "shared-project");
      if (otherProjRef === undefined || otherProjRef._tag !== "shared-project")
        throw new Error("Expected other project ref");
      const otherProjectId = otherProjRef.sharedProjectId;

      const seedOtherNoise = (start: number, count: number) =>
        db.insert(Tables.relayScSources).values(
          Array.from({ length: count }, (_, idx) => {
            const n = start + idx;
            const wid = n % 5 === 0 ? `${"x".repeat(520)}-${n}` : `other-topic-${n}`;
            const origin =
              base.origin._tag === "capture"
                ? { ...base.origin, threadId: `other-th-${n}` }
                : base.origin;
            const manifest = {
              ...base,
              sourceUnitId: `other-src-${n}`,
              sharedProjectId: otherProjectId,
              streamKey: `other-st-${n}`,
              origin,
              workScopeId: wid,
              workScope: {
                workScopeId: wid,
                sharedProjectId: otherProjectId,
                environmentId: f.env.environmentId,
                threadId: `other-th-${n}`,
                branch: "main",
                label: `Other ${n}`,
              },
            };
            return {
              accountId: f.actor.accountId,
              sourceUnitId: manifest.sourceUnitId,
              sharedProjectId: otherProjectId,
              streamKey: manifest.streamKey,
              rangeFirst: 0,
              rangeLast: 0,
              origin: manifest.origin,
              manifest,
              state: "published" as const,
              byteLength: manifest.byteLength,
              publishedAt: 100 + n,
            };
          }),
        );

      yield* seedOtherNoise(0, 50);
      const at50 = yield* dataRowsOf(
        f.ledger.query(f.actor, {
          _tag: "work-scopes",
          environmentId: f.env.environmentId,
          localProjectId: decodeProjectId("local"),
          expectedGeneration: decodeLinkGeneration(1),
          after: null,
          limit: 50,
        }),
      );
      const setAt50 = yield* dataRowsOf(
        f.ledger.control(
          f.actor,
          control({
            idempotencyKey: "set-at-50",
            command: {
              _tag: "set-work-scope",
              environmentId: f.env.environmentId,
              localProjectId: "local",
              expectedGeneration: 1,
              workScopeId: id513,
            },
          }),
        ),
      );

      yield* seedOtherNoise(50, 450);
      const at500 = yield* dataRowsOf(
        f.ledger.query(f.actor, {
          _tag: "work-scopes",
          environmentId: f.env.environmentId,
          localProjectId: decodeProjectId("local"),
          expectedGeneration: decodeLinkGeneration(1),
          after: null,
          limit: 50,
        }),
      );
      const setAt500 = yield* dataRowsOf(
        f.ledger.control(
          f.actor,
          control({
            idempotencyKey: "set-at-500",
            command: {
              _tag: "set-work-scope",
              environmentId: f.env.environmentId,
              localProjectId: "local",
              expectedGeneration: 1,
              workScopeId: id513,
            },
          }),
        ),
      );
      expect(at500.rows).toBe(at50.rows);
      expect(setAt500.rows).toBe(setAt50.rows);
    }).pipe(Effect.provide(testLayer)),
);

const boundedPageActionsAt = Effect.fn("SharedContextLedgerTest.boundedPageActionsAt")(function* (
  noiseCount: number,
) {
  const f = yield* setupCapture(`page-actions-${noiseCount}`);
  const db = yield* RelayDb.RelayDb;

  yield* f.ledger.stageChunk(f.env, f.chunk);
  yield* f.ledger.publish(
    f.env,
    publication({ idempotencyKey: "pub-target", batch: { _tag: "captured", items: [f.manifest] } }),
  );
  const delManifest = sourceManifest({
    ...f.manifest,
    sourceUnitId: "target-del-src",
    streamKey: "target-del-stream",
  });
  yield* f.ledger.stageChunk(f.env, { ...f.chunk, manifest: delManifest });
  yield* f.ledger.publish(
    f.env,
    publication({
      idempotencyKey: "pub-del-target",
      batch: { _tag: "captured", items: [delManifest] },
    }),
  );

  // Target records for each page action.
  const targetMemory = seedRecord(
    "target-mem",
    {
      _tag: "memory",
      scope: { _tag: "project", sharedProjectId: f.projectId },
      basis: "owner-input",
      claim: "Target memory",
      evidence: [{ sourceUnitId: f.manifest.sourceUnitId }],
    },
    f.projectId,
    "active",
  );
  const targetForget = seedRecord(
    "target-forget",
    {
      _tag: "memory",
      scope: { _tag: "project", sharedProjectId: f.projectId },
      basis: "owner-input",
      claim: "Forgettable memory",
      evidence: [{ sourceUnitId: f.manifest.sourceUnitId }],
    },
    f.projectId,
    "active",
  );
  const targetProposal = seedRecord(
    "target-proposal",
    projectBody("plan-proposal", f.projectId, "Adopt bounded reads"),
    f.projectId,
    "active",
  );
  const targetReview = seedRecord(
    "target-review",
    {
      _tag: "review-item",
      reason: "uncertain-conflict",
      scope: { _tag: "project", sharedProjectId: f.projectId },
      candidate: "Review target memory",
      sources: [{ sourceUnitId: f.manifest.sourceUnitId }],
      contests: { recordId: "target-mem", revision: 1 },
    },
    f.projectId,
    "active",
  );
  yield* seedRecords(f.actor.accountId, [targetMemory, targetForget, targetProposal, targetReview]);
  yield* db.insert(Tables.relayScRecordEvidence).values([
    {
      accountId: f.actor.accountId,
      recordId: "target-mem",
      sourceUnitId: f.manifest.sourceUnitId,
    },
    {
      accountId: f.actor.accountId,
      recordId: "target-forget",
      sourceUnitId: f.manifest.sourceUnitId,
    },
  ]);

  // Seed unrelated noise in sources, records, suppressions, deletions, and links.
  const base = yield* encodeSourceManifest(f.manifest);
  yield* db.insert(Tables.relayScSources).values(
    Array.from({ length: noiseCount }, (_, i) => {
      const manifest = {
        ...base,
        sourceUnitId: `noise-src-${String(i).padStart(4, "0")}`,
        streamKey: `noise-stream-${i}`,
      };
      return {
        accountId: f.actor.accountId,
        sourceUnitId: manifest.sourceUnitId,
        sharedProjectId: f.projectId,
        streamKey: manifest.streamKey,
        rangeFirst: 0,
        rangeLast: 0,
        origin: manifest.origin,
        manifest,
        state: "published" as const,
        byteLength: manifest.byteLength,
        publishedAt: 1,
      };
    }),
  );
  yield* seedRecords(
    f.actor.accountId,
    Array.from({ length: noiseCount }, (_, i) =>
      seedRecord(
        `noise-rec-${String(i).padStart(4, "0")}`,
        scopedBody("memory", f.projectId, `noise ${i}`),
        f.projectId,
        "active",
      ),
    ),
  );
  yield* db.insert(Tables.relayScSuppressions).values(
    Array.from({ length: noiseCount }, (_, i) => ({
      accountId: f.actor.accountId,
      suppressionId: `noise-sup-${String(i).padStart(4, "0")}`,
      recordId: `noise-rec-${String(i).padStart(4, "0")}`,
      recordRevision: 1,
      unitIds: [`noise-src-${String(i).padStart(4, "0")}`],
      claimFingerprint: String(i).padStart(64, "0"),
      state: "active" as const,
      changedAt: 5,
    })),
  );
  yield* db.insert(Tables.relayScDeletions).values(
    Array.from({ length: noiseCount }, (_, i) => ({
      accountId: f.actor.accountId,
      deletionId: `noise-del-${String(i).padStart(4, "0")}`,
      scope: { _tag: "source-units" as const, sourceUnitIds: [`noise-deleted-${i}`] },
      state: "active-store-removed" as const,
      changedAt: 2,
    })),
  );

  const overview = yield* dataRowsOf(f.ledger.query(f.actor, { _tag: "overview", summary: true }));
  const supPage1 = yield* f.ledger.query(f.actor, { _tag: "suppressions", after: null, limit: 20 });
  if (supPage1._tag !== "suppressions" || supPage1.next === null)
    throw new Error("Expected suppressions page 1");
  const supPage2 = yield* dataRowsOf(
    f.ledger.query(f.actor, { _tag: "suppressions", after: supPage1.next, limit: 20 }),
  );
  const snapPage1 = yield* dataRowsOf(f.ledger.snapshot(f.env, { after: null, limit: 25 }));
  const snapPage2 = yield* dataRowsOf(
    f.ledger.snapshot(f.env, {
      after: snapPage1.result.nextAfter,
      position: {
        epoch: snapPage1.result.epoch,
        revision: snapPage1.result.revision,
        changeId: snapPage1.result.changeId,
      },
      limit: 25,
    }),
  );
  const forgetPreview = yield* dataRowsOf(
    f.ledger.query(f.actor, {
      _tag: "forget-preview",
      record: { recordId: decodeRecordId("target-forget"), revision: decodeRecordRevision(1) },
    }),
  );
  if (forgetPreview.result._tag !== "forget-preview") throw new Error("Expected forget preview");
  const forgetMemory = yield* dataRowsOf(
    f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "forget-target",
        command: {
          _tag: "forget-memory",
          record: { recordId: "target-forget", revision: 1 },
          previewDigest: forgetPreview.result.preview.digest,
        },
      }),
    ),
  );
  const reverseSup = yield* dataRowsOf(
    f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "reverse-target",
        command: {
          _tag: "reverse-suppression",
          suppressionId: "noise-sup-0000",
          expectedChangedAt: 5,
        },
      }),
    ),
  );
  const resolveReview = yield* dataRowsOf(
    f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "resolve-target",
        command: {
          _tag: "resolve-review",
          reviewItem: { recordId: "target-review", revision: 1 },
          resolution: "keep-current",
        },
      }),
    ),
  );
  const correctMemory = yield* dataRowsOf(
    f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "correct-target",
        command: {
          _tag: "correct-memory",
          scope: { _tag: "project", sharedProjectId: f.projectId },
          supersedes: { recordId: "target-mem", revision: 1 },
          statement: "Corrected target memory",
        },
      }),
    ),
  );
  const decideProposal = yield* dataRowsOf(
    f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "decide-target",
        command: {
          _tag: "decide-proposal",
          proposal: { recordId: "target-proposal", revision: 1 },
          sharedProjectId: f.projectId,
          decision: "accept",
        },
      }),
    ),
  );
  const delPreview = yield* dataRowsOf(
    f.ledger.query(f.actor, {
      _tag: "deletion-preview",
      scope: { _tag: "source-units", sourceUnitIds: [delManifest.sourceUnitId] },
    }),
  );
  if (delPreview.result._tag !== "deletion-preview") throw new Error("Expected deletion preview");
  const delScope = yield* dataRowsOf(
    f.ledger.control(
      f.actor,
      control({
        idempotencyKey: "delete-target-unit",
        command: {
          _tag: "delete-scope",
          scope: { _tag: "source-units", sourceUnitIds: [delManifest.sourceUnitId] },
          previewDigest: delPreview.result.preview.digest,
        },
      }),
    ),
  );
  const freshUpload = sourceManifest({
    ...f.manifest,
    sourceUnitId: "fresh-stage-check",
    streamKey: "fresh-stage-stream",
  });
  const stageCheck = yield* dataRowsOf(
    f.ledger.stageChunk(f.env, { ...f.chunk, manifest: freshUpload }),
  );

  return {
    overview: overview.rows,
    supPage2: supPage2.rows,
    snapPage1: snapPage1.rows,
    snapPage2: snapPage2.rows,
    forgetPreview: forgetPreview.rows,
    forgetMemory: forgetMemory.rows,
    reverseSup: reverseSup.rows,
    resolveReview: resolveReview.rows,
    correctMemory: correctMemory.rows,
    decideProposal: decideProposal.rows,
    delPreview: delPreview.rows,
    delScope: delScope.rows,
    stageCheck: stageCheck.rows,
  };
});

it.effect(
  "[control:sco-s1-bounded-page-actions] every page action, overview, suppressions page, snapshot page and upload check reads equal WireDataRows for 50 and 500 unrelated entities",
  () =>
    Effect.gen(function* () {
      const at50 = yield* boundedPageActionsAt(50);
      const at500 = yield* boundedPageActionsAt(500);
      expect(at500).toEqual(at50);
    }).pipe(Effect.provide(testLayer)),
);

const manifestAtRevision = (
  base: Sc.SourceUnitManifest,
  input: {
    readonly sourceUnitId: string;
    readonly threadId: string;
    readonly policyRevision: number;
    readonly bytes: Uint8Array;
    readonly digest: string;
  },
) => {
  if (base.origin._tag !== "capture") throw new Error("Expected capture manifest");
  return sourceManifest({
    ...base,
    sourceUnitId: input.sourceUnitId,
    streamKey: `${input.sourceUnitId}-stream`,
    origin: {
      ...base.origin,
      threadId: input.threadId,
      policyRevision: input.policyRevision,
    },
    chunks: [{ index: 0, digest: input.digest, byteLength: input.bytes.byteLength }],
    contentDigest: input.digest,
    byteLength: input.bytes.byteLength,
  });
};

it.effect(
  "[control:sco-s2-direct-auth-ledger] direct-only controls enforce account ownership and never enter pendingRequests",
  () =>
    Effect.gen(function* () {
      const a = yield* setupCapture("direct-auth-a");
      const b = yield* setupCapture("direct-auth-b");

      const overviewA = yield* a.ledger.query(a.actor, { _tag: "overview", summary: true });
      if (overviewA._tag !== "overview") throw new Error("Expected overview for account A");
      const projectA = overviewA.overview.sharedProjects[0];
      if (projectA === undefined) throw new Error("Expected project A");
      expect(overviewA.overview.capabilities).toEqual({
        summary: true,
        suppressionPages: true,
        renameSharedProject: true,
        threadCaptureExclusion: true,
        reviewedPreviewDigest: true,
        batchControl: true,
      });

      const crossAccountRename = yield* b.ledger.control(
        b.actor,
        directControl({
          idempotencyKey: "cross-rename",
          command: {
            _tag: "rename-shared-project",
            sharedProjectId: projectA.sharedProjectId,
            name: "Hijacked",
            expectedChangedAt: projectA.changedAt,
          },
        }),
      );
      expect(crossAccountRename.outcome).toEqual({ _tag: "rejected", reason: "not-found" });

      const crossAccountThreadCapture = yield* b.ledger.control(
        b.actor,
        directControl({
          idempotencyKey: "cross-capture",
          command: {
            _tag: "set-thread-capture",
            environmentId: a.env.environmentId,
            threadId: "thread",
            enabled: false,
          },
        }),
      );
      expect(crossAccountThreadCapture.outcome).toEqual({
        _tag: "rejected",
        reason: "unknown-environment",
      });

      const validRename = yield* a.ledger.control(
        a.actor,
        directControl({
          idempotencyKey: "valid-rename",
          command: {
            _tag: "rename-shared-project",
            sharedProjectId: projectA.sharedProjectId,
            name: "Owned rename",
            expectedChangedAt: projectA.changedAt,
          },
        }),
      );
      expect(validRename.outcome).toEqual({
        _tag: "applied",
        refs: [{ _tag: "shared-project", sharedProjectId: projectA.sharedProjectId }],
      });

      const validDisable = yield* a.ledger.control(
        a.actor,
        directControl({
          idempotencyKey: "valid-disable",
          command: {
            _tag: "set-thread-capture",
            environmentId: a.env.environmentId,
            threadId: "thread",
            enabled: false,
          },
        }),
      );
      expect(validDisable.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });

      const afterA = yield* a.ledger.query(a.actor, { _tag: "overview", summary: true });
      if (afterA._tag !== "overview") throw new Error("Expected updated overview A");
      expect(afterA.overview.sharedProjects[0]?.name).toBe("Owned rename");
      expect(afterA.overview.pendingRequests).toEqual([]);
      expect(afterA.overview.excludedThreads).toEqual([
        {
          environmentId: a.env.environmentId,
          threadId: "thread",
          excludedAt: validDisable.accountRevision,
        },
      ]);
    }).pipe(Effect.provide(threadCaptureTestLayer)),
);

it.effect(
  "[control:sco-s2-rename-cas] rename enforces CAS, masks secrets, preserves idempotency and never resurrects deleted projects",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("rename-cas");
      const before = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (before._tag !== "overview") throw new Error("Expected overview");
      const project = before.overview.sharedProjects[0];
      if (project === undefined) throw new Error("Expected project");

      const secret = ["ghp", "123456789012345678901234567890123456"].join("_");
      const [first, second] = yield* Effect.all(
        [
          f.ledger.control(
            f.actor,
            directControl({
              idempotencyKey: "rename-race-1",
              command: {
                _tag: "rename-shared-project",
                sharedProjectId: project.sharedProjectId,
                name: `Alpha ${secret}`,
                expectedChangedAt: project.changedAt,
              },
            }),
          ),
          f.ledger.control(
            f.actor,
            directControl({
              idempotencyKey: "rename-race-2",
              command: {
                _tag: "rename-shared-project",
                sharedProjectId: project.sharedProjectId,
                name: "Beta",
                expectedChangedAt: project.changedAt,
              },
            }),
          ),
        ],
        { concurrency: 2 },
      );

      const outcomes = [first, second];
      const applied = outcomes.filter((item) => item.outcome._tag === "applied");
      const stale = outcomes.filter(
        (item) => item.outcome._tag === "rejected" && item.outcome.reason === "stale-revision",
      );
      expect(applied.length).toBe(1);
      expect(stale.length).toBe(1);

      const winner = applied[0]!;
      const winnerKey = winner === first ? "rename-race-1" : "rename-race-2";
      const winnerName = winner === first ? `Alpha ${secret}` : "Beta";
      const afterRace = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (afterRace._tag !== "overview") throw new Error("Expected post-race overview");
      const renamedProject = afterRace.overview.sharedProjects[0]!;
      expect(renamedProject.name).not.toContain(secret);
      expect(renamedProject.changedAt).toBe(winner.accountRevision);

      const replay = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: winnerKey,
          command: {
            _tag: "rename-shared-project",
            sharedProjectId: project.sharedProjectId,
            name: winnerName,
            expectedChangedAt: project.changedAt,
          },
        }),
      );
      expect(replay).toEqual(winner);

      const conflict = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: winnerKey,
          command: {
            _tag: "rename-shared-project",
            sharedProjectId: project.sharedProjectId,
            name: "Different name with winner key",
            expectedChangedAt: project.changedAt,
          },
        }),
      );
      expect(conflict.outcome).toEqual({ _tag: "rejected", reason: "idempotency-conflict" });

      const preview = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: { _tag: "shared-project", sharedProjectId: project.sharedProjectId },
      });
      if (preview._tag !== "deletion-preview") throw new Error("Expected deletion preview");
      const deleted = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "delete-project",
          command: {
            _tag: "delete-scope",
            scope: { _tag: "shared-project", sharedProjectId: project.sharedProjectId },
            previewDigest: preview.preview.digest,
          },
        }),
      );
      expect(deleted.outcome._tag).toBe("deletion-accepted");

      const afterDelete = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "rename-deleted",
          command: {
            _tag: "rename-shared-project",
            sharedProjectId: project.sharedProjectId,
            name: "Should not resurrect",
            expectedChangedAt: renamedProject.changedAt,
          },
        }),
      );
      expect(afterDelete.outcome).toEqual({ _tag: "rejected", reason: "not-found" });

      const finalOverview = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (finalOverview._tag !== "overview") throw new Error("Expected final overview");
      expect(finalOverview.overview.sharedProjects).toEqual([]);
    }).pipe(Effect.provide(threadCaptureTestLayer)),
);

it.effect(
  "[control:sco-s2-capture-commit] enforces the 500 exclusion cap under race, replay, transaction rollback and re-enable slot release",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("capture-commit");
      const db = yield* RelayDb.RelayDb;

      yield* db.$client.unsafe(
        `INSERT INTO relay_sc_thread_capture_policies (
           account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
         )
         SELECT $1, $2, sc_text_digest('seed-thread-' || g), 'seed-thread-' || g, true, 1, 1
         FROM generate_series(1, 499) AS g`,
        [f.actor.accountId, f.env.environmentId],
      );

      const [r1, r2] = yield* Effect.all(
        [
          f.ledger.control(
            f.actor,
            directControl({
              idempotencyKey: "slot-500-a",
              command: {
                _tag: "set-thread-capture",
                environmentId: f.env.environmentId,
                threadId: "race-thread-a",
                enabled: false,
              },
            }),
          ),
          f.ledger.control(
            f.actor,
            directControl({
              idempotencyKey: "slot-500-b",
              command: {
                _tag: "set-thread-capture",
                environmentId: f.env.environmentId,
                threadId: "race-thread-b",
                enabled: false,
              },
            }),
          ),
        ],
        { concurrency: 2 },
      );

      const applied = [r1, r2].filter((r) => r.outcome._tag === "applied");
      const capacity = [r1, r2].filter(
        (r) => r.outcome._tag === "rejected" && r.outcome.reason === "capacity",
      );
      expect(applied.length).toBe(1);
      expect(capacity.length).toBe(1);

      const winner = applied[0]!;
      const winnerKey = winner === r1 ? "slot-500-a" : "slot-500-b";
      const winnerThread = winner === r1 ? "race-thread-a" : "race-thread-b";
      const replayed = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: winnerKey,
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: winnerThread,
            enabled: false,
          },
        }),
      );
      expect(replayed).toEqual(winner);

      const overviewAt500 = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (overviewAt500._tag !== "overview") throw new Error("Expected overview at 500");
      expect(overviewAt500.overview.excludedThreads?.length).toBe(500);

      // Re-enable one thread so a slot opens, then fail mid-transaction on change-log append.
      const freed = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "free-one-slot",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "seed-thread-1",
            enabled: true,
          },
        }),
      );
      expect(freed.outcome._tag).toBe("applied");

      const headBeforeFail = freed.accountRevision;
      yield* db.$client.unsafe(
        `CREATE OR REPLACE FUNCTION fail_sc_changes_for_commit_test() RETURNS trigger
         LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.account_id = '${f.actor.accountId}' AND NEW.revision = ${headBeforeFail + 1} THEN
             RAISE EXCEPTION 'injected change-log failure';
           END IF;
           RETURN NEW;
         END $$`,
      );
      yield* db.$client.unsafe(
        `CREATE TRIGGER trg_fail_sc_changes_for_commit_test
         BEFORE INSERT ON relay_sc_changes
         FOR EACH ROW EXECUTE FUNCTION fail_sc_changes_for_commit_test()`,
      );

      const failedWrite = yield* Effect.flip(
        f.ledger.control(
          f.actor,
          directControl({
            idempotencyKey: "slot-500-after-free",
            command: {
              _tag: "set-thread-capture",
              environmentId: f.env.environmentId,
              threadId: "post-free-thread",
              enabled: false,
            },
          }),
        ),
      );
      expect(failedWrite._tag).toBe("SharedContextLedgerPersistenceError");

      yield* db.$client.unsafe(
        `DROP TRIGGER trg_fail_sc_changes_for_commit_test ON relay_sc_changes`,
      );
      yield* db.$client.unsafe(`DROP FUNCTION fail_sc_changes_for_commit_test()`);

      const afterRollback = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (afterRollback._tag !== "overview") throw new Error("Expected post-rollback overview");
      expect(afterRollback.overview.revision).toBe(headBeforeFail);
      expect(afterRollback.overview.excludedThreads?.length).toBe(499);
      expect(
        afterRollback.overview.excludedThreads?.some((row) => row.threadId === "post-free-thread"),
      ).toBe(false);

      // Same idempotencyKey now succeeds because the failed attempt rolled back its receipt too.
      const retried = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "slot-500-after-free",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "post-free-thread",
            enabled: false,
          },
        }),
      );
      expect(retried.outcome._tag).toBe("applied");
      const finalOverview = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (finalOverview._tag !== "overview") throw new Error("Expected final overview");
      expect(finalOverview.overview.excludedThreads?.length).toBe(500);
      expect(
        finalOverview.overview.excludedThreads?.some((row) => row.threadId === "post-free-thread"),
      ).toBe(true);
    }).pipe(Effect.provide(threadCaptureTestLayer)),
);

it.effect(
  "[control:sco-s2-capture-sync] thread-policy-only changes advance the controls revision stamp and hydrate only to the target environment",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("capture-sync");
      const envB: SharedContextLedger.BoundEnvironment = {
        accountId: f.actor.accountId,
        environmentId: environmentId("capture-sync-env-b"),
        credentialId: "capture-sync-credential-b",
        environmentPublicKey: "capture-sync-env-b-key",
      };
      yield* seedEnvironment(f.actor.accountId, envB.environmentId, envB.credentialId);

      const beforeBinding = yield* f.ledger.binding(f.env, null);
      const beforeHydrate = yield* f.ledger.hydrate(f.env, {
        refs: [{ _tag: "controls" }],
        sourceBodies: "none",
      });
      const beforeControlsRev = beforeHydrate.entities[0]!.changedAt;

      const disabled = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "disable-shared-thread-id",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "shared-thread-id",
            enabled: false,
          },
        }),
      );
      expect(disabled.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
      expect(disabled.accountRevision).toBeGreaterThan(beforeControlsRev);

      const pulled = yield* f.ledger.pull(f.env, {
        cursor: {
          epoch: beforeBinding.epoch,
          revision: beforeBinding.head,
          changeId: beforeBinding.headChangeId!,
        },
        limit: 10,
      });
      if (pulled._tag !== "changes") throw new Error("Expected changes");
      expect(pulled.entries.some((entry) => entry.ref._tag === "controls")).toBe(true);

      const hydratedA = yield* f.ledger.hydrate(f.env, {
        refs: [{ _tag: "controls" }],
        sourceBodies: "none",
      });
      const hydratedB = yield* f.ledger.hydrate(envB, {
        refs: [{ _tag: "controls" }],
        sourceBodies: "none",
      });

      expect(hydratedA.entities[0]?.changedAt).toBe(disabled.accountRevision);
      expect(hydratedA.entities[0]?.entity._tag).toBe("controls");
      if (hydratedA.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls A");
      expect(hydratedA.entities[0].entity.threadCapturePolicies).toEqual([
        {
          environmentId: f.env.environmentId,
          threadId: "shared-thread-id",
          excluded: true,
          changedAt: disabled.accountRevision,
          lastExcludedAt: disabled.accountRevision,
        },
      ]);

      expect(hydratedB.entities[0]?.changedAt).toBe(disabled.accountRevision);
      if (hydratedB.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls B");
      expect(hydratedB.entities[0].entity.threadCapturePolicies).toBeUndefined();
    }).pipe(Effect.provide(threadCaptureTestLayer)),
);

it.effect(
  "[control:sco-s2-capture-stage-race] relay enforces thread fence on both stageChunk and publish across disable, excluded interval and re-enable",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("capture-stage-race");
      const bytes = new TextEncoder().encode(f.text);
      const digest = Hex.encode(sha256(bytes));
      const beforeDisableRev =
        f.manifest.origin._tag === "capture" ? f.manifest.origin.policyRevision : 1;

      // Stage a unit while enabled, then disable thread capture before publish.
      expect(yield* f.ledger.stageChunk(f.env, f.chunk)).toBe(true);
      const disabled = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "disable-race-thread",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "thread",
            enabled: false,
          },
        }),
      );
      expect(disabled.outcome._tag).toBe("applied");

      const rejectedPublish = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-staged-before-disable",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      expect(rejectedPublish.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "capture-disabled-after-capture" } },
      ]);
      // Replaying the lost reply returns the same rejection without publishing.
      const replayedRejectedPublish = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-staged-before-disable",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      expect(replayedRejectedPublish.replayed).toBe(true);
      expect(replayedRejectedPublish.items).toEqual(rejectedPublish.items);

      // Snapshot must never expose the rejected staged source.
      const snap = yield* f.ledger.snapshot(f.env, { after: null, limit: 100 });
      expect(
        snap.refs.some(
          (ref) => ref._tag === "source" && ref.sourceUnitId === f.manifest.sourceUnitId,
        ),
      ).toBe(false);

      // Staged bytes settle cleanly through the existing thread-history cleanup path.
      const preview = yield* f.ledger.query(f.actor, {
        _tag: "deletion-preview",
        scope: {
          _tag: "thread-history",
          environmentId: f.env.environmentId,
          threadId: decodeThreadId("thread"),
          throughUnit: null,
        },
      });
      if (preview._tag !== "deletion-preview") throw new Error("Expected thread cleanup preview");
      const cleaned = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "cleanup-staged-thread",
          command: {
            _tag: "delete-scope",
            scope: {
              _tag: "thread-history",
              environmentId: f.env.environmentId,
              threadId: "thread",
              throughUnit: null,
            },
            previewDigest: preview.preview.digest,
          },
        }),
      );
      expect(cleaned.outcome._tag).toBe("deletion-accepted");
      const usageAfterClean = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (usageAfterClean._tag !== "overview") throw new Error("Expected cleaned overview");
      expect(usageAfterClean.overview.usage.storedBytes).toBe(0);

      // Exercise disable -> excluded interval -> re-enable on a fresh thread with no deletion tombstone.
      const fenceThread = "thread-reenable-fence";
      const fenceDisabled = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "disable-fence-thread",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: fenceThread,
            enabled: false,
          },
        }),
      );
      expect(fenceDisabled.outcome._tag).toBe("applied");

      // Stage while excluded is rejected immediately.
      const duringExcludedManifest = manifestAtRevision(f.manifest, {
        sourceUnitId: "during-excluded",
        threadId: fenceThread,
        policyRevision: fenceDisabled.accountRevision,
        bytes,
        digest,
      });
      const stageDuringExcluded = yield* Effect.flip(
        f.ledger.stageChunk(f.env, {
          manifest: duringExcludedManifest,
          index: 0,
          digest: duringExcludedManifest.contentDigest,
          base64: Base64.encode(bytes),
        }),
      );
      expect(stageDuringExcluded).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "policy",
          rejection: "capture-disabled-after-capture",
        }),
      );

      // Re-enable the thread at R2; stamps from before exclusion (R0) and during exclusion (R1) still fail.
      const reenabled = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "reenable-fence-thread",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: fenceThread,
            enabled: true,
          },
        }),
      );
      expect(reenabled.outcome._tag).toBe("applied");

      const preExclusionLate = manifestAtRevision(f.manifest, {
        sourceUnitId: "pre-exclusion-late",
        threadId: fenceThread,
        policyRevision: beforeDisableRev,
        bytes,
        digest,
      });
      const excludedIntervalLate = manifestAtRevision(f.manifest, {
        sourceUnitId: "excluded-interval-late",
        threadId: fenceThread,
        policyRevision: fenceDisabled.accountRevision,
        bytes,
        digest,
      });
      for (const staleManifest of [preExclusionLate, excludedIntervalLate]) {
        const stageErr = yield* Effect.flip(
          f.ledger.stageChunk(f.env, {
            manifest: staleManifest,
            index: 0,
            digest: staleManifest.contentDigest,
            base64: Base64.encode(bytes),
          }),
        );
        expect(stageErr).toEqual(
          new SharedContextLedger.SharedContextUploadRejected({
            accountId: f.actor.accountId,
            reason: "policy",
            rejection: "capture-disabled-after-capture",
          }),
        );
        const pubRes = yield* f.ledger.publish(
          f.env,
          publication({
            idempotencyKey: `pub-${staleManifest.sourceUnitId}`,
            batch: { _tag: "captured", items: [staleManifest] },
          }),
        );
        expect(pubRes.items).toEqual([
          { index: 0, result: { _tag: "rejected", reason: "capture-disabled-after-capture" } },
        ]);
      }

      // Duplicate enable with a new idempotencyKey preserves changedAt so queued post-first-enable captures stay valid.
      const duplicateEnable = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "reenable-fence-thread-again",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: fenceThread,
            enabled: true,
          },
        }),
      );
      expect(duplicateEnable.outcome).toEqual({ _tag: "applied", refs: [] });

      // Positive control: a new unit stamped at the first enable revision succeeds even after the second enable.
      const freshAfterEnable = manifestAtRevision(f.manifest, {
        sourceUnitId: "fresh-after-enable",
        threadId: fenceThread,
        policyRevision: reenabled.accountRevision,
        bytes,
        digest,
      });
      expect(
        yield* f.ledger.stageChunk(f.env, {
          manifest: freshAfterEnable,
          index: 0,
          digest: freshAfterEnable.contentDigest,
          base64: Base64.encode(bytes),
        }),
      ).toBe(true);
      const publishedFresh = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "pub-fresh-after-enable",
          batch: { _tag: "captured", items: [freshAfterEnable] },
        }),
      );
      expect(publishedFresh.items).toEqual([
        {
          index: 0,
          result: {
            _tag: "published",
            ref: { _tag: "source", sourceUnitId: freshAfterEnable.sourceUnitId },
          },
        },
      ]);
    }).pipe(Effect.provide(threadCaptureTestLayer)),
);

it.effect(
  "[control:sco-s2-capture-rollback] rolling back the capability flag hides new writes while keeping existing fences and restore hold enforced",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const activeServices = yield* Layer.build(
          SharedContextLedger.layerWith({ threadCaptureExclusion: true }),
        );
        const rolledBackServices = yield* Layer.build(
          SharedContextLedger.layerWith({ threadCaptureExclusion: false }),
        );
        const activeLedger = yield* Effect.serviceOption(
          SharedContextLedger.SharedContextLedger,
        ).pipe(Effect.provide(activeServices));
        const rolledBackLedger = yield* Effect.serviceOption(
          SharedContextLedger.SharedContextLedger,
        ).pipe(Effect.provide(rolledBackServices));
        if (activeLedger._tag !== "Some" || rolledBackLedger._tag !== "Some") {
          throw new Error("Expected both ledger instances");
        }
        const f = yield* setupCapture("capture-rollback").pipe(Effect.provide(activeServices));
        const bytes = new TextEncoder().encode(f.text);
        const digest = Hex.encode(sha256(bytes));

        const disabledActive = yield* activeLedger.value.control(
          f.actor,
          directControl({
            idempotencyKey: "rollback-disable-t1",
            command: {
              _tag: "set-thread-capture",
              environmentId: f.env.environmentId,
              threadId: "thread-active",
              enabled: false,
            },
          }),
        );
        const disabledThenEnabled = yield* activeLedger.value.control(
          f.actor,
          directControl({
            idempotencyKey: "rollback-disable-t2",
            command: {
              _tag: "set-thread-capture",
              environmentId: f.env.environmentId,
              threadId: "thread-reenabled",
              enabled: false,
            },
          }),
        );
        yield* activeLedger.value.control(
          f.actor,
          directControl({
            idempotencyKey: "rollback-enable-t2",
            command: {
              _tag: "set-thread-capture",
              environmentId: f.env.environmentId,
              threadId: "thread-reenabled",
              enabled: true,
            },
          }),
        );

        // After rolling back the write capability flag on the relay:
        const rolledBackOverview = yield* rolledBackLedger.value.query(f.actor, {
          _tag: "overview",
          summary: true,
        });
        if (rolledBackOverview._tag !== "overview")
          throw new Error("Expected rolled-back overview");
        expect(rolledBackOverview.overview.capabilities?.threadCaptureExclusion).toBeUndefined();
        expect(rolledBackOverview.overview.excludedThreads).toEqual([
          {
            environmentId: f.env.environmentId,
            threadId: "thread-active",
            excludedAt: disabledActive.accountRevision,
          },
        ]);

        const blockedWrite = yield* rolledBackLedger.value.control(
          f.actor,
          directControl({
            idempotencyKey: "rollback-new-disable",
            command: {
              _tag: "set-thread-capture",
              environmentId: f.env.environmentId,
              threadId: "thread-new",
              enabled: false,
            },
          }),
        );
        expect(blockedWrite.outcome).toEqual({ _tag: "rejected", reason: "not-enabled" });

        // Both active exclusion and historical re-enabled fence stay enforced on upload.
        for (const [id, threadId, rev] of [
          ["rb-active", "thread-active", disabledActive.accountRevision] as const,
          ["rb-reenabled", "thread-reenabled", disabledThenEnabled.accountRevision] as const,
        ]) {
          const manifest = manifestAtRevision(f.manifest, {
            sourceUnitId: id,
            threadId,
            policyRevision: rev,
            bytes,
            digest,
          });
          const stageErr = yield* Effect.flip(
            rolledBackLedger.value.stageChunk(f.env, {
              manifest,
              index: 0,
              digest: manifest.contentDigest,
              base64: Base64.encode(bytes),
            }),
          );
          expect(stageErr).toEqual(
            new SharedContextLedger.SharedContextUploadRejected({
              accountId: f.actor.accountId,
              reason: "policy",
              rejection: "capture-disabled-after-capture",
            }),
          );
          const pub = yield* rolledBackLedger.value.publish(
            f.env,
            publication({
              idempotencyKey: `pub-${id}`,
              batch: { _tag: "captured", items: [manifest] },
            }),
          );
          expect(pub.items).toEqual([
            { index: 0, result: { _tag: "rejected", reason: "capture-disabled-after-capture" } },
          ]);
        }

        // Hydrate still carries the existing fences so servers keep local capture stopped.
        const hydrated = yield* rolledBackLedger.value.hydrate(f.env, {
          refs: [{ _tag: "controls" }],
          sourceBodies: "none",
        });
        if (hydrated.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls");
        expect(hydrated.entities[0].entity.threadCapturePolicies?.length).toBe(2);

        // Pre-policy backup restore sets recoveryHold, holding uploads before traffic resumes.
        const db = yield* RelayDb.RelayDb;
        yield* db
          .update(Tables.relayScAccountHeads)
          .set({ recoveryHold: "restore-epoch-unverified" })
          .where(eq(Tables.relayScAccountHeads.accountId, f.actor.accountId));
        const holdErr = yield* Effect.flip(rolledBackLedger.value.stageChunk(f.env, f.chunk));
        expect(holdErr).toEqual(
          new SharedContextLedger.SharedContextRecoveryHold({
            accountId: f.actor.accountId,
            reason: "restore-epoch-unverified",
          }),
        );
      }),
    ).pipe(Effect.provide(Layer.merge(PgliteRelayDb.layerMigrated, NodeCrypto.layer))),
);

it.effect(
  "[control:sco-s2-capture-history-size] bounds hydrated controls policies across 1500 historical re-enable cycles while keeping DB fence enforcement complete",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("capture-history-size");
      const db = yield* RelayDb.RelayDb;
      const envB: SharedContextLedger.BoundEnvironment = {
        accountId: f.actor.accountId,
        environmentId: environmentId("capture-history-env-b"),
        credentialId: "capture-history-credential-b",
        environmentPublicKey: "capture-history-env-b-key",
      };
      yield* seedEnvironment(f.actor.accountId, envB.environmentId, envB.credentialId);

      // Seed 3 cycles x 500 distinct historical re-enabled threads (1,500 rows) + 1 active exclusion in env A.
      yield* db.$client.unsafe(
        `INSERT INTO relay_sc_thread_capture_policies (
           account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
         )
         SELECT $1, $2, sc_text_digest('hist-thread-' || g), 'hist-thread-' || g, false, g + 10, g + 5
         FROM generate_series(1, 1500) AS g`,
        [f.actor.accountId, f.env.environmentId],
      );
      yield* db
        .update(Tables.relayScAccountHeads)
        .set({ revision: 2000 })
        .where(eq(Tables.relayScAccountHeads.accountId, f.actor.accountId));

      const activeDisable = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "hist-active-1",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "active-excluded-thread",
            enabled: false,
          },
        }),
      );
      expect(activeDisable.outcome._tag).toBe("applied");

      // Hydrate on env A is bounded: 1 active + THREAD_CAPTURE_RECENT_REENABLES_LIMIT (200) newest re-enables.
      const hydratedA = yield* f.ledger.hydrate(f.env, {
        refs: [{ _tag: "controls" }],
        sourceBodies: "none",
      });
      if (hydratedA.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls A");
      const policiesA = hydratedA.entities[0].entity.threadCapturePolicies ?? [];
      expect(policiesA.length).toBe(1 + THREAD_CAPTURE_RECENT_REENABLES_LIMIT);
      expect(policiesA.filter((row) => row.excluded).length).toBe(1);
      expect(policiesA.some((row) => row.threadId === "hist-thread-1")).toBe(false);
      expect(policiesA.some((row) => row.threadId === "hist-thread-1500")).toBe(true);

      // Env B receives zero policies.
      const hydratedB = yield* f.ledger.hydrate(envB, {
        refs: [{ _tag: "controls" }],
        sourceBodies: "none",
      });
      if (hydratedB.entities[0]?.entity._tag !== "controls") throw new Error("Expected controls B");
      expect(hydratedB.entities[0].entity.threadCapturePolicies).toBeUndefined();

      // Oldest historical thread (hist-thread-1, outside hydrated window) still rejects stale stamp (changed_at=11, last_excluded_at=6).
      const bytes = new TextEncoder().encode(f.text);
      const digest = Hex.encode(sha256(bytes));
      const staleOldest = manifestAtRevision(f.manifest, {
        sourceUnitId: "stale-oldest-hist",
        threadId: "hist-thread-1",
        policyRevision: 10,
        bytes,
        digest,
      });
      const staleErr = yield* Effect.flip(
        f.ledger.stageChunk(f.env, {
          manifest: staleOldest,
          index: 0,
          digest: staleOldest.contentDigest,
          base64: Base64.encode(bytes),
        }),
      );
      expect(staleErr).toEqual(
        new SharedContextLedger.SharedContextUploadRejected({
          accountId: f.actor.accountId,
          reason: "policy",
          rejection: "capture-disabled-after-capture",
        }),
      );

      // Fresh stamp at >= changed_at (11) succeeds for hist-thread-1.
      const freshOldest = manifestAtRevision(f.manifest, {
        sourceUnitId: "fresh-oldest-hist",
        threadId: "hist-thread-1",
        policyRevision: 11,
        bytes,
        digest,
      });
      expect(
        yield* f.ledger.stageChunk(f.env, {
          manifest: freshOldest,
          index: 0,
          digest: freshOldest.contentDigest,
          base64: Base64.encode(bytes),
        }),
      ).toBe(true);

      // Max-width 4,096-byte historical re-enables stay bounded inside the 256 KiB re-enable wire budget.
      yield* db.$client.unsafe(
        `INSERT INTO relay_sc_thread_capture_policies (
           account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at
         )
         SELECT $1, $2, sc_text_digest('wide-' || lpad(g::text, 4, '0') || '-' || repeat('x', 4086)),
                'wide-' || lpad(g::text, 4, '0') || '-' || repeat('x', 4086), false, 3000 + g, 2500 + g
         FROM generate_series(1, 100) AS g`,
        [f.actor.accountId, f.env.environmentId],
      );
      const hydratedWide = yield* f.ledger.hydrate(f.env, {
        refs: [{ _tag: "controls" }],
        sourceBodies: "none",
      });
      if (hydratedWide.entities[0]?.entity._tag !== "controls")
        throw new Error("Expected wide controls");
      const wideReenables = (hydratedWide.entities[0].entity.threadCapturePolicies ?? []).filter(
        (row) => !row.excluded,
      );
      expect(wideReenables.length).toBeLessThan(100);
      expect(
        new TextEncoder().encode(stableStringify(wideReenables)).byteLength,
      ).toBeLessThanOrEqual(256 * 1024);

      // Revoking/unlinking an environment still lets the owner release its existing active exclusion (preserving the durable fence) while blocking new exclusions or unknown threads.
      yield* db
        .update(relayEnvironmentLinks)
        .set({ revokedAt: "2026-11-30T12:00:00.000Z" })
        .where(
          and(
            eq(relayEnvironmentLinks.userId, f.actor.accountId),
            eq(relayEnvironmentLinks.environmentId, f.env.environmentId),
          ),
        );
      const excludeRevoked = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "exclude-revoked-env",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "new-thread-on-revoked-env",
            enabled: false,
          },
        }),
      );
      expect(excludeRevoked.outcome).toEqual({ _tag: "rejected", reason: "unknown-environment" });
      const enableUnknownRevoked = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "enable-unknown-revoked-env",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "never-excluded-thread",
            enabled: true,
          },
        }),
      );
      expect(enableUnknownRevoked.outcome).toEqual({
        _tag: "rejected",
        reason: "unknown-environment",
      });
      const releaseRevoked = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "release-revoked-env-exclusion",
          command: {
            _tag: "set-thread-capture",
            environmentId: f.env.environmentId,
            threadId: "active-excluded-thread",
            enabled: true,
          },
        }),
      );
      expect(releaseRevoked.outcome).toEqual({ _tag: "applied", refs: [{ _tag: "controls" }] });
      const overviewAfterRelease = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (overviewAfterRelease._tag !== "overview") throw new Error("Expected overview");
      expect(overviewAfterRelease.overview.excludedThreads ?? []).toEqual([]);
      // Durable fence row remains in the table with excluded = false.
      const remainingRows = yield* db.$client.unsafe(
        `SELECT excluded, last_excluded_at, changed_at
         FROM relay_sc_thread_capture_policies
         WHERE account_id = $1 AND environment_id = $2 AND thread_id = $3`,
        [f.actor.accountId, f.env.environmentId, "active-excluded-thread"],
      );
      expect(remainingRows).toHaveLength(1);
      expect(remainingRows[0]).toMatchObject({ excluded: false });
    }).pipe(Effect.provide(threadCaptureTestLayer)),
);

it.effect(
  "[control:sco-s3-daydream-context-scope-ledger] claim and resume return only active unsuppressed authorized context within 48 records and 16 KiB",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("s3-context-scope");
      const db = yield* RelayDb.RelayDb;

      // Create second linked project B and unlinked foreign project C.
      const createB = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "s3-ctx-create-b",
          command: { _tag: "create-shared-project", name: "Project B" },
        }),
      );
      if (createB.outcome._tag !== "applied") throw new Error("Expected project B");
      const projectB = createB.outcome.refs.find(
        (ref) => ref._tag === "shared-project",
      )?.sharedProjectId;
      if (projectB === undefined) throw new Error("Missing project B id");
      const localProjectB = decodeProjectId("local-project-b");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "s3-ctx-link-b",
          command: {
            _tag: "confirm-project-link",
            environmentId: f.env.environmentId,
            localProjectId: localProjectB,
            sharedProjectId: projectB,
            expectedGeneration: null,
          },
        }),
      );
      const createForeign = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "s3-ctx-create-foreign",
          command: { _tag: "create-shared-project", name: "Foreign Unlinked Project" },
        }),
      );
      if (createForeign.outcome._tag !== "applied") throw new Error("Expected foreign project");
      const projectForeign = createForeign.outcome.refs.find(
        (ref) => ref._tag === "shared-project",
      )?.sharedProjectId;
      if (projectForeign === undefined) throw new Error("Missing foreign project id");

      const workScopeA: typeof Sc.WorkScope.Encoded = {
        workScopeId: "topic-a",
        sharedProjectId: f.projectId,
        environmentId: f.env.environmentId,
        threadId: "thread-topic-a",
        branch: "feat/topic-a",
        label: "Topic A",
      };
      const workScopeB: typeof Sc.WorkScope.Encoded = {
        workScopeId: "topic-b",
        sharedProjectId: projectB,
        environmentId: f.env.environmentId,
        threadId: "thread-topic-b",
        branch: "feat/topic-b",
        label: "Topic B",
      };
      const workScopeForeign: typeof Sc.WorkScope.Encoded = {
        workScopeId: "topic-foreign",
        sharedProjectId: projectForeign,
        environmentId: f.env.environmentId,
        threadId: "thread-topic-foreign",
        branch: "feat/topic-foreign",
        label: "Topic Foreign",
      };

      yield* seedPassSources(f, [
        { id: "ctx-src-a", project: f.projectId, workScope: workScopeA, ageMs: 60_000 },
        { id: "ctx-src-b", project: projectB, workScope: workScopeB, ageMs: 120_000 },
      ]);

      const planId = uuidAt(1);
      const correctionId = uuidAt(2);
      const snapshotAId = uuidAt(3);
      const snapshotBId = uuidAt(4);
      const foreignSnapshotId = uuidAt(5);
      const suppressedByIdRecordId = uuidAt(6);
      const suppressedByFpRecordId = uuidAt(7);
      const unselectedTopicCorrectionId = uuidAt(8);
      const unselectedTopicMemoryId = uuidAt(9);
      const oversizedPlanBId = uuidAt(190);
      const suppressedFp = Hex.encode(
        sha256(
          new TextEncoder().encode(
            claimFingerprintText(
              { _tag: "project", sharedProjectId: f.projectId },
              "Suppressed by fingerprint",
            ),
          ),
        ),
      );
      yield* seedRecords(f.actor.accountId, [
        seedRecord(
          planId,
          projectBody("accepted-plan", f.projectId, "Plan A"),
          f.projectId,
          "active",
        ),
        seedRecord(
          oversizedPlanBId,
          {
            _tag: "accepted-plan",
            sharedProjectId: projectB,
            items: Array.from({ length: 40 }, (_, index) => ({
              key: `step-${index}`,
              text: `Oversized step ${index}: ${"p".repeat(500)}`,
            })),
            fromProposal: null,
          },
          projectB,
          "active",
        ),
        seedRecord(
          unselectedTopicCorrectionId,
          {
            _tag: "correction",
            scope: {
              _tag: "work",
              sharedProjectId: f.projectId,
              workScopeId: "topic-unselected",
            },
            statement: "Unselected Topic correction must never enter wire context",
            supersedes: null,
          },
          f.projectId,
          "active",
        ),
        seedRecord(
          unselectedTopicMemoryId,
          {
            _tag: "memory",
            scope: {
              _tag: "work",
              sharedProjectId: f.projectId,
              workScopeId: "topic-unselected",
            },
            claim: "Unselected Topic memory must never enter wire context",
            basis: "owner-input",
            evidence: [{ sourceUnitId: "ev-other-topic" }],
          },
          f.projectId,
          "active",
        ),
        seedRecord(
          correctionId,
          {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Always use pnpm",
            supersedes: null,
          },
          f.projectId,
          "active",
        ),
        seedRecord(
          snapshotAId,
          {
            _tag: "working-snapshot",
            workScope: workScopeA,
            summary: "Snapshot for Topic A",
            covers: [],
            gaps: [],
            acceptedPlan: null,
          },
          f.projectId,
          "active",
        ),
        seedRecord(
          snapshotBId,
          {
            _tag: "working-snapshot",
            workScope: workScopeB,
            summary: "Snapshot for Topic B",
            covers: [],
            gaps: [],
            acceptedPlan: null,
          },
          projectB,
          "active",
        ),
        seedRecord(
          foreignSnapshotId,
          {
            _tag: "working-snapshot",
            workScope: workScopeForeign,
            summary: "Foreign snapshot that must never leak",
            covers: [],
            gaps: [],
            acceptedPlan: null,
          },
          projectForeign,
          "active",
        ),
        seedRecord(
          suppressedByIdRecordId,
          scopedBody("memory", f.projectId, "Suppressed by record id"),
          f.projectId,
          "active",
        ),
        seedRecord(
          suppressedByFpRecordId,
          scopedBody("memory", f.projectId, "Suppressed by fingerprint"),
          f.projectId,
          "active",
        ),
        // Excess valid memories (> 48 records and > 16 KiB total).
        ...Array.from({ length: 60 }, (_, index) =>
          seedRecord(
            uuidAt(10 + index),
            scopedBody("memory", f.projectId, `Valid memory ${index}: ${"m".repeat(420)}`),
            f.projectId,
            "active",
          ),
        ),
      ]);
      // Make foreign snapshot strictly newer and mark fingerprint on suppressed memory.
      yield* db
        .update(Tables.relayScRecords)
        .set({ changedAt: 999 })
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, foreignSnapshotId),
          ),
        );
      yield* db
        .update(Tables.relayScRecords)
        .set({ claimFingerprint: suppressedFp })
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, suppressedByFpRecordId),
          ),
        );
      yield* db.insert(Tables.relayScSuppressions).values([
        {
          accountId: f.actor.accountId,
          suppressionId: "sup-ctx-by-id",
          recordId: suppressedByIdRecordId,
          recordRevision: 1,
          unitIds: [],
          claimFingerprint: "1".repeat(64),
          state: "active",
          changedAt: 5,
        },
        {
          accountId: f.actor.accountId,
          suppressionId: "sup-ctx-by-fp",
          recordId: uuidAt(99),
          recordRevision: 1,
          unitIds: [],
          claimFingerprint: suppressedFp,
          state: "active",
          changedAt: 5,
        },
      ]);

      yield* enableNightly(f);
      yield* runNow(f, "ctx-run");
      const firstClaim = yield* claimedBy(f);
      const firstIds = new Set(firstClaim.contextRecords.map((record) => record.recordId));
      const firstBytes = new TextEncoder().encode(
        stableStringify(firstClaim.contextRecords),
      ).byteLength;

      expect(firstClaim.contextRecords.length).toBeLessThanOrEqual(
        DAY_DREAM_CONTEXT_BOUNDS.maxRecords,
      );
      expect(firstBytes).toBeLessThanOrEqual(DAY_DREAM_CONTEXT_BOUNDS.maxBytes);
      expect(firstIds.has(decodeRecordId(planId))).toBe(true);
      expect(firstIds.has(decodeRecordId(oversizedPlanBId))).toBe(true);
      expect(firstIds.has(decodeRecordId(correctionId))).toBe(true);
      expect(firstIds.has(decodeRecordId(snapshotAId))).toBe(true);
      expect(firstIds.has(decodeRecordId(snapshotBId))).toBe(true);
      expect(firstIds.has(decodeRecordId(foreignSnapshotId))).toBe(false);
      expect(firstIds.has(decodeRecordId(unselectedTopicCorrectionId))).toBe(false);
      expect(firstIds.has(decodeRecordId(unselectedTopicMemoryId))).toBe(false);
      expect(firstIds.has(decodeRecordId(suppressedByIdRecordId))).toBe(false);
      expect(firstIds.has(decodeRecordId(suppressedByFpRecordId))).toBe(false);

      // Revoke project B link before resume: resumed claim drops project B's context.
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "s3-ctx-unlink-b",
          command: {
            _tag: "unlink-project",
            environmentId: f.env.environmentId,
            localProjectId: localProjectB,
            expectedGeneration: 1,
          },
        }),
      );
      yield* allowNextBatch(f.actor.accountId);
      const resumed = yield* claimedBy(f);
      const resumedIds = new Set(resumed.contextRecords.map((record) => record.recordId));
      expect(resumedIds.has(decodeRecordId(planId))).toBe(true);
      expect(resumedIds.has(decodeRecordId(snapshotAId))).toBe(true);
      expect(resumedIds.has(decodeRecordId(snapshotBId))).toBe(false);
      expect(resumedIds.has(decodeRecordId(foreignSnapshotId))).toBe(false);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s3-pass-atomic-advance-ledger] terminal failure advances pass atomically, converts worker cancelled/deleted on live sources, handles rollback, replay, and takeover",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("s3-atomic-advance");
      const db = yield* RelayDb.RelayDb;
      yield* seedPassSources(
        f,
        Array.from({ length: 33 }, (_, index) => ({
          id: `adv-${String(index).padStart(2, "0")}`,
          ageMs: (1 + index) * 60_000,
        })),
      );
      yield* enableNightly(f);
      yield* runNow(f, "adv-run");
      const batchA = yield* claimedBy(f);
      expect(batchA.inputs).toHaveLength(32);

      // Inject a rollback mid-publication on relay_sc_runs; state stays claimed/running and outcomes roll back.
      yield* db.$client.unsafe(
        `CREATE OR REPLACE FUNCTION fail_run_publish_once() RETURNS trigger AS $$
         BEGIN RAISE EXCEPTION 'injected run publish rollback'; END;
         $$ LANGUAGE plpgsql`,
      );
      yield* db.$client.unsafe(
        `CREATE TRIGGER trg_fail_run_publish_once BEFORE UPDATE ON relay_sc_runs
         FOR EACH ROW EXECUTE FUNCTION fail_run_publish_once()`,
      );
      const pubPayload = publication({
        idempotencyKey: "adv-pub-a",
        batch: {
          _tag: "run-result",
          runId: batchA.run.runId,
          claimEpoch: batchA.claimEpoch,
          candidates: [],
          outcomes: batchA.inputs.map((input, index) =>
            index === 0
              ? { input, outcome: "cancelled" as const, reason: "deleted" as const }
              : { input, outcome: "failed" as const, reason: "generation-failed" as const },
          ),
        },
      });
      const failedPublish = yield* Effect.exit(f.ledger.publish(f.env, pubPayload));
      yield* db.$client.unsafe(`DROP TRIGGER trg_fail_run_publish_once ON relay_sc_runs`);
      yield* db.$client.unsafe(`DROP FUNCTION fail_run_publish_once()`);
      expect(failedPublish._tag).toBe("Failure");
      expect(yield* passStatesOf(f.actor.accountId)).toEqual([{ _tag: "running" }]);
      expect((yield* inputRowsOf(f.actor.accountId)).every((row) => row.outcome === null)).toBe(
        true,
      );

      // Retry publication: succeeds, rewrites worker cancelled/deleted on live source to failed/invalid-output,
      // and replay with the same idempotency key returns replayed: true without double-advancing.
      const firstPub = yield* f.ledger.publish(f.env, pubPayload);
      const replayedPub = yield* f.ledger.publish(f.env, pubPayload);
      expect(firstPub.replayed).toBe(false);
      expect(replayedPub.replayed).toBe(true);
      expect(yield* passStatesOf(f.actor.accountId)).toEqual([{ _tag: "running" }]);
      const recordedOutcomes = yield* inputRowsOf(f.actor.accountId);
      const firstInputRow = recordedOutcomes.find(
        (row) => row.sourceUnitId === batchA.inputs[0]?.sourceUnitId,
      );
      expect(firstInputRow).toMatchObject({ outcome: "failed", reason: "invalid-output" });

      // Next batch claims the remaining 33rd input instead of stopping the pass.
      yield* allowNextBatch(f.actor.accountId);
      const batchB = yield* claimedBy(f);
      expect(batchB.inputs).toHaveLength(1);
      yield* publishOutcomes(f, batchB, "processed", "adv-pub-b");
      yield* allowNextBatch(f.actor.accountId);
      const afterB = yield* f.ledger.claim(f.env, claimRequest);
      expect(afterB._tag).toBe("nothing-due");
      expect(yield* passStatesOf(f.actor.accountId)).toEqual([{ _tag: "done" }]);

      // Pre-claim oversized skip rows must NOT advance a batch whose claimed inputs all settle cancelled.
      const fSkip = yield* setupCapture("s3-skip-cancelled-barren");
      yield* seedPassSources(fSkip, [
        { id: "skip-too-large", byteLength: 70_000, ageMs: 60_000 },
        { id: "skip-live-one", ageMs: 120_000 },
      ]);
      yield* enableNightly(fSkip);
      yield* runNow(fSkip, "skip-run");
      const skipBatch = yield* claimedBy(fSkip);
      expect(skipBatch.inputs.map((input) => input.sourceUnitId)).toEqual(["skip-live-one"]);
      // Publish all claimed inputs as cancelled (non-deleted worker cancellation after link revocation).
      yield* fSkip.ledger.control(
        fSkip.actor,
        control({
          idempotencyKey: "skip-unlink",
          command: {
            _tag: "unlink-project",
            environmentId: fSkip.env.environmentId,
            localProjectId: decodeProjectId("local"),
            expectedGeneration: 1,
          },
        }),
      );
      const skipPub = yield* fSkip.ledger.publish(
        fSkip.env,
        publication({
          idempotencyKey: "skip-pub-cancelled",
          batch: {
            _tag: "run-result",
            runId: skipBatch.run.runId,
            claimEpoch: skipBatch.claimEpoch,
            candidates: [],
            outcomes: [
              {
                input: { sourceUnitId: "skip-live-one" },
                outcome: "cancelled",
                reason: "link-revoked",
              },
            ],
          },
        }),
      );
      expect(skipPub.items).toEqual([]);
      expect(yield* passStatesOf(fSkip.actor.accountId)).toEqual([
        { _tag: "stopped", reason: "no-progress" },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s3-legacy-correction-ledger] matches scoped, legacy null-fingerprint, and tombstoned supersedes corrections without blocking unrelated memories",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("s3-legacy-corr");
      const db = yield* RelayDb.RelayDb;

      // Create second linked project B to verify scope isolation for equal claim text.
      const createB = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "leg-create-b",
          command: { _tag: "create-shared-project", name: "Project B" },
        }),
      );
      if (createB.outcome._tag !== "applied") throw new Error("Expected project B");
      const projectB = createB.outcome.refs.find(
        (ref) => ref._tag === "shared-project",
      )?.sharedProjectId;
      if (projectB === undefined) throw new Error("Missing project B id");
      yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "leg-link-b",
          command: {
            _tag: "confirm-project-link",
            environmentId: f.env.environmentId,
            localProjectId: decodeProjectId("leg-local-b"),
            sharedProjectId: projectB,
            expectedGeneration: null,
          },
        }),
      );

      yield* seedPassSources(f, [
        { id: "leg-src-a", project: f.projectId, ageMs: 60_000 },
        { id: "leg-src-b", project: projectB, ageMs: 120_000 },
      ]);

      const m1Id = uuidAt(1);
      const m2Id = uuidAt(2);
      const m3Id = uuidAt(3);
      const c1LegacyId = uuidAt(4);
      const c2TombstoneLegacyId = uuidAt(5);
      const c4UnrelatedId = uuidAt(6);
      const fpM1 = Hex.encode(
        sha256(
          new TextEncoder().encode(
            claimFingerprintText({ _tag: "project", sharedProjectId: f.projectId }, "Use yarn"),
          ),
        ),
      );
      const fpM3 = Hex.encode(
        sha256(
          new TextEncoder().encode(
            claimFingerprintText({ _tag: "project", sharedProjectId: f.projectId }, "Use webpack"),
          ),
        ),
      );
      yield* seedRecords(f.actor.accountId, [
        seedRecord(m1Id, scopedBody("memory", f.projectId, "Use yarn"), f.projectId, "superseded"),
        seedRecord(
          m2Id,
          scopedBody("memory", f.projectId, "Old tombstoned claim"),
          f.projectId,
          "deleted",
        ),
        seedRecord(m3Id, scopedBody("memory", f.projectId, "Use webpack"), f.projectId, "active"),
        seedRecord(
          c1LegacyId,
          {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Use pnpm instead of yarn",
            supersedes: m1Id,
          },
          f.projectId,
          "active",
        ),
        seedRecord(
          c2TombstoneLegacyId,
          {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Do not reintroduce deleted convention",
            supersedes: m2Id,
          },
          f.projectId,
          "active",
        ),
        seedRecord(
          c4UnrelatedId,
          {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Use vitest for unit tests",
            supersedes: null,
          },
          f.projectId,
          "active",
        ),
      ]);
      yield* db
        .update(Tables.relayScRecords)
        .set({ claimFingerprint: fpM1 })
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, m1Id),
          ),
        );
      yield* db
        .update(Tables.relayScRecords)
        .set({ claimFingerprint: fpM3 })
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, m3Id),
          ),
        );
      // Explicitly verify legacy corrections keep NULL claim_fingerprint (no backfill).
      yield* db
        .update(Tables.relayScRecords)
        .set({ claimFingerprint: null })
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, c1LegacyId),
          ),
        );

      // Apply a new correct-memory control on M3 -> stores M3's claimFingerprint on the new correction.
      const corr3 = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "leg-corr-m3",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Use vite instead of webpack",
            supersedes: { recordId: decodeRecordId(m3Id), revision: decodeRecordRevision(1) },
          },
        }),
      );
      if (corr3.outcome._tag !== "applied") throw new Error("Expected correction C3");
      const c3Id = corr3.outcome.refs.find((ref) => ref._tag === "record")?.recordId;
      if (c3Id === undefined) throw new Error("Missing C3 id");
      const [c3Row] = yield* db
        .select({ claimFingerprint: Tables.relayScRecords.claimFingerprint })
        .from(Tables.relayScRecords)
        .where(
          and(
            eq(Tables.relayScRecords.accountId, f.actor.accountId),
            eq(Tables.relayScRecords.recordId, c3Id),
          ),
        );
      expect(c3Row?.claimFingerprint).toBe(fpM3);

      yield* enableNightly(f);
      yield* runNow(f, "leg-run");
      const claim = yield* claimedBy(f);
      const srcA = Sc.SourceUnitId.make("leg-src-a");
      const srcB = Sc.SourceUnitId.make("leg-src-b");
      const pub = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "leg-pub",
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: [
              // 0: matches legacy NULL-fingerprint C1 via superseded M1's fingerprint -> review item contesting C1
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: "Use yarn",
                certainty: "clear",
                supersedes: null,
                evidence: [{ sourceUnitId: srcA }],
              },
              // 1: equal claim text in project B (different scope) -> published (NOT blocked!)
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: projectB },
                claim: "Use yarn",
                certainty: "clear",
                supersedes: null,
                evidence: [{ sourceUnitId: srcB }],
              },
              // 2: supersedes tombstoned M2 -> matches legacy C2 via supersedes id -> review item contesting C2
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: "Reintroduced deleted convention",
                certainty: "clear",
                supersedes: { recordId: decodeRecordId(m2Id), revision: decodeRecordRevision(1) },
                evidence: [{ sourceUnitId: srcA }],
              },
              // 3: unrelated memory in project A -> published (NOT blocked by C1/C2/C3/C4!)
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: "Run oxfmt before push",
                certainty: "clear",
                supersedes: null,
                evidence: [{ sourceUnitId: srcA }],
              },
              // 4: matches new fingerprinted C3 -> review item contesting C3
              {
                _tag: "memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                claim: "Use webpack",
                certainty: "clear",
                supersedes: null,
                evidence: [{ sourceUnitId: srcA }],
              },
            ],
            outcomes: claim.inputs.map((input) => ({ input, outcome: "processed" as const })),
          },
        }),
      );
      expect(pub.items.map((item) => item.result._tag)).toEqual([
        "preserved-correction",
        "published",
        "preserved-correction",
        "published",
        "preserved-correction",
      ]);
      expect(
        pub.items.map((item) =>
          item.result._tag === "preserved-correction" ? item.result.correction.recordId : null,
        ),
      ).toEqual([
        decodeRecordId(c1LegacyId),
        null,
        decodeRecordId(c2TombstoneLegacyId),
        null,
        c3Id,
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:sco-s3-reviewed-digest-ledger] binds approval of destructive control requests to reviewedPreviewDigest and enforces localProjectId scope on propose-control",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("s3-reviewed-digest");
      const proposer = {
        _tag: "thread-agent" as const,
        threadId: decodeThreadId("agent-proposer-thread"),
        driver: "claude",
      };

      // Reject account-archive and cross-project proposals when localProjectId is bound.
      const archiveAttempt = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "prop-reject-archive",
          batch: {
            _tag: "propose-control",
            proposer,
            localProjectId: "local",
            command: {
              _tag: "delete-scope",
              scope: { _tag: "account-archive" },
              previewDigest: decodeContentDigest("a".repeat(64)),
            },
          },
        }),
      );
      expect(archiveAttempt.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "out-of-scope" } },
      ]);
      const selfApproveAttempt = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "prop-reject-self-approve",
          batch: {
            _tag: "propose-control",
            proposer,
            localProjectId: "local",
            command: {
              _tag: "decide-control-request",
              requestId: Sc.ControlRequestId.make("req-self"),
              decision: "accept",
            },
          },
        }),
      );
      expect(selfApproveAttempt.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "out-of-scope" } },
      ]);

      // Legacy propose-control without localProjectId must STILL enforce the 6-command AgentProposalCommand allowlist.
      for (const [index, forbiddenCommand] of [
        {
          _tag: "delete-scope" as const,
          scope: { _tag: "account-archive" as const },
          previewDigest: decodeContentDigest("a".repeat(64)),
        },
        {
          _tag: "set-capture" as const,
          target: { _tag: "account" as const },
          enabled: false,
        },
        {
          _tag: "decide-control-request" as const,
          requestId: Sc.ControlRequestId.make("req-legacy-self"),
          decision: "accept" as const,
        },
      ].entries()) {
        const legacyDenied = yield* f.ledger.publish(
          f.env,
          publication({
            idempotencyKey: `prop-legacy-reject-${index}`,
            batch: {
              _tag: "propose-control",
              proposer,
              command: forbiddenCommand,
            },
          }),
        );
        expect(legacyDenied.items).toEqual([
          { index: 0, result: { _tag: "rejected", reason: "out-of-scope" } },
        ]);
      }
      const overviewAfterDenied = yield* f.ledger.query(f.actor, { _tag: "overview" });
      if (overviewAfterDenied._tag !== "overview") throw new Error("Expected overview");
      expect(overviewAfterDenied.overview.pendingRequests).toEqual([]);

      // Preview project deletion (digest A), have agent propose delete-scope with digest A.
      const scope = decodeDeletionScope({ _tag: "shared-project", sharedProjectId: f.projectId });
      const previewA = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
      if (previewA._tag !== "deletion-preview") throw new Error("Expected preview A");
      const digestA = previewA.preview.digest;
      const proposeRes = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "prop-delete-project",
          batch: {
            _tag: "propose-control",
            proposer,
            localProjectId: "local",
            command: {
              _tag: "delete-scope",
              scope,
              previewDigest: digestA,
            },
          },
        }),
      );
      expect(proposeRes.items[0]?.result._tag).toBe("proposal");
      const requestId =
        proposeRes.items[0]?.result._tag === "proposal" &&
        proposeRes.items[0].result.ref._tag === "control-request"
          ? proposeRes.items[0].result.ref.requestId
          : null;
      if (requestId === null) throw new Error("Missing control request id");

      const db = yield* RelayDb.RelayDb;
      // Mutate project so live digest advances to B.
      yield* seedPassSources(f, [{ id: "digest-b-source", ageMs: 60_000 }]);
      yield* db
        .update(Tables.relayScUsage)
        .set({ storedBytes: sql`${Tables.relayScUsage.storedBytes} + ${f.manifest.byteLength}` })
        .where(eq(Tables.relayScUsage.accountId, f.actor.accountId));
      const previewB = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
      if (previewB._tag !== "deletion-preview") throw new Error("Expected preview B");
      const digestB = previewB.preview.digest;
      expect(digestB).not.toBe(digestA);

      // Approving without reviewedPreviewDigest fails with stale-preview (stored digest A is stale).
      const staleNoOverride = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "decide-no-override",
          command: { _tag: "decide-control-request", requestId, decision: "accept" },
        }),
      );
      expect(staleNoOverride.outcome).toEqual({ _tag: "rejected", reason: "stale-preview" });

      // Mutate again to C; approving with reviewedPreviewDigest = B fails stale-preview and leaves request pending.
      yield* seedPassSources(f, [{ id: "digest-c-source", ageMs: 30_000 }]);
      yield* db
        .update(Tables.relayScUsage)
        .set({ storedBytes: sql`${Tables.relayScUsage.storedBytes} + ${f.manifest.byteLength}` })
        .where(eq(Tables.relayScUsage.accountId, f.actor.accountId));
      const staleB = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "decide-stale-b",
          command: { _tag: "decide-control-request", requestId, decision: "accept" },
          reviewedPreviewDigest: digestB,
        }),
      );
      expect(staleB.outcome).toEqual({ _tag: "rejected", reason: "stale-preview" });
      const stillPending = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (stillPending._tag !== "overview") throw new Error("Expected overview");
      expect(stillPending.overview.pendingRequests.some((req) => req.requestId === requestId)).toBe(
        true,
      );

      // Refresh preview after stale-preview rejection -> digest C authorizes the deletion; replay is idempotent, conflict rejects.
      const previewC = yield* f.ledger.query(f.actor, { _tag: "deletion-preview", scope });
      if (previewC._tag !== "deletion-preview") throw new Error("Expected preview C");
      const digestC = previewC.preview.digest;
      expect(digestC).not.toBe(digestB);
      const acceptedC = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "decide-fresh-c",
          command: { _tag: "decide-control-request", requestId, decision: "accept" },
          reviewedPreviewDigest: digestC,
        }),
      );
      expect(acceptedC.outcome._tag).toBe("deletion-accepted");
      const replayedC = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "decide-fresh-c",
          command: { _tag: "decide-control-request", requestId, decision: "accept" },
          reviewedPreviewDigest: digestC,
        }),
      );
      expect(replayedC.outcome).toEqual(acceptedC.outcome);
      const conflictC = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "decide-fresh-c",
          command: { _tag: "decide-control-request", requestId, decision: "accept" },
          reviewedPreviewDigest: digestB,
        }),
      );
      expect(conflictC.outcome).toEqual({ _tag: "rejected", reason: "idempotency-conflict" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:b02-batch-relay] executes mixed batches in one revision, refuses destructive request approvals, preserves cross-store idempotency conflicts, and honors recovery hold and account isolation",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("b02-batch-relay");
      const other = yield* setupCapture("b02-batch-other");
      const db = yield* RelayDb.RelayDb;

      expect(yield* f.ledger.stageChunk(f.env, f.chunk)).toBe(true);
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "seed-source",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );

      const rev1 = decodeRecordId("batch-review-1");
      const rev2 = decodeRecordId("batch-review-2");
      const mem1 = decodeRecordId("batch-memory-1");
      const prop1 = decodeRecordId("batch-proposal-1");
      const seedRecord = (
        recordId: Sc.RecordId,
        body: Sc.SharedRecordBody,
        evidence: ReadonlyArray<Sc.EvidenceRef>,
      ) =>
        Effect.gen(function* () {
          yield* db.insert(Tables.relayScRecords).values({
            accountId: f.actor.accountId,
            recordId,
            kind: body._tag,
            revision: 1,
            sharedProjectId: f.projectId,
            body,
            author: { _tag: "user", accountId: f.actor.accountId },
            claimFingerprint: null,
            state: "active",
            changedAt: 5,
          });
          for (const item of evidence) {
            yield* db.insert(Tables.relayScRecordEvidence).values({
              accountId: f.actor.accountId,
              recordId,
              sourceUnitId: item.sourceUnitId,
            });
          }
        });

      const unitRef = { sourceUnitId: f.manifest.sourceUnitId };
      yield* seedRecord(
        mem1,
        {
          _tag: "memory",
          scope: { _tag: "project", sharedProjectId: f.projectId },
          claim: "Original memory",
          basis: "owner-input",
          evidence: [unitRef],
        },
        [unitRef],
      );
      yield* seedRecord(
        rev1,
        {
          _tag: "review-item",
          scope: { _tag: "project", sharedProjectId: f.projectId },
          reason: "uncertain-conflict",
          candidate: "Accepted candidate memory",
          contests: null,
          sources: [unitRef],
        },
        [unitRef],
      );
      yield* seedRecord(
        rev2,
        {
          _tag: "review-item",
          scope: { _tag: "project", sharedProjectId: f.projectId },
          reason: "uncertain-conflict",
          candidate: "Dismissed candidate memory",
          contests: null,
          sources: [unitRef],
        },
        [unitRef],
      );
      yield* seedRecord(
        prop1,
        {
          _tag: "plan-proposal",
          sharedProjectId: f.projectId,
          baseAccepted: null,
          items: [{ key: Sc.PlanItemKey.make("step-1"), text: "Ship batch triage" }],
          evidence: [unitRef],
        },
        [unitRef],
      );

      const proposer = {
        _tag: "thread-agent" as const,
        threadId: decodeThreadId("batch-proposer-thread"),
        driver: "codex",
      };
      const propose = (idempotencyKey: string, command: Sc.AgentProposalCommand) =>
        f.ledger.publish(
          f.env,
          publication({
            idempotencyKey,
            batch: { _tag: "propose-control", proposer, localProjectId: "local", command },
          }),
        );

      const safeProposal = yield* propose("prop-safe-req", {
        _tag: "correct-memory",
        scope: { _tag: "project", sharedProjectId: f.projectId },
        statement: "Use pnpm workspace scripts.",
        supersedes: null,
      });
      const deleteProposal = yield* propose("prop-delete-req", {
        _tag: "delete-scope",
        scope: { _tag: "source-units", sourceUnitIds: [f.manifest.sourceUnitId] },
        previewDigest: decodeContentDigest("a".repeat(64)),
      });
      const forgetProposal = yield* propose("prop-forget-req", {
        _tag: "forget-memory",
        record: { recordId: mem1, revision: decodeRecordRevision(1) },
        previewDigest: decodeContentDigest("b".repeat(64)),
      });

      const requestIdOf = (receipt: Sc.PublicationReceipt): Sc.ControlRequestId => {
        const first = receipt.items[0]?.result;
        if (first?._tag !== "proposal" || first.ref._tag !== "control-request") {
          throw new Error("Expected proposal control-request ref");
        }
        return first.ref.requestId;
      };
      const safeReqId = requestIdOf(safeProposal);
      const deleteReqId = requestIdOf(deleteProposal);
      const forgetReqId = requestIdOf(forgetProposal);

      const beforeOverview = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (beforeOverview._tag !== "overview") throw new Error("Expected overview");
      const revBefore = beforeOverview.overview.revision;
      const deleteReqChangedAt = beforeOverview.overview.pendingRequests.find(
        (req) => req.requestId === deleteReqId,
      )?.changedAt;
      expect(deleteReqChangedAt).toBeDefined();

      const batchEnvelope = directControl({
        idempotencyKey: "batch-mixed-1",
        command: {
          _tag: "batch-control",
          items: [
            {
              _tag: "resolve-review",
              reviewItem: { recordId: rev1, revision: 1 },
              resolution: "accept-candidate",
            },
            {
              _tag: "resolve-review",
              reviewItem: { recordId: rev1, revision: 1 },
              resolution: "dismiss",
            },
            {
              _tag: "decide-proposal",
              proposal: { recordId: prop1, revision: 1 },
              sharedProjectId: f.projectId,
              decision: "accept",
            },
            {
              _tag: "decide-control-request",
              requestId: safeReqId,
              decision: "accept",
            },
            {
              _tag: "decide-control-request",
              requestId: deleteReqId,
              decision: "accept",
            },
            {
              _tag: "decide-control-request",
              requestId: forgetReqId,
              decision: "accept",
            },
            {
              _tag: "correct-memory",
              scope: { _tag: "project", sharedProjectId: f.projectId },
              statement: "Direct batch correction.",
              supersedes: null,
            },
          ],
        },
      });

      const receipt = yield* f.ledger.control(f.actor, batchEnvelope);
      expect(receipt.accountRevision).toBe(revBefore + 1);
      if (receipt.outcome._tag !== "batch") throw new Error("Expected batch outcome");
      expect(receipt.outcome.items.map((item) => item._tag)).toEqual([
        "applied",
        "rejected",
        "applied",
        "applied",
        "rejected",
        "rejected",
        "applied",
      ]);
      expect(receipt.outcome.items[1]).toEqual({ _tag: "rejected", reason: "stale-revision" });
      expect(receipt.outcome.items[4]).toEqual({
        _tag: "rejected",
        reason: "requires-reviewed-digest",
      });
      expect(receipt.outcome.items[5]).toEqual({
        _tag: "rejected",
        reason: "requires-reviewed-digest",
      });

      const legacyReceiptRows = yield* db
        .select({ key: Tables.relayScReceipts.idempotencyKey })
        .from(Tables.relayScReceipts)
        .where(
          and(
            eq(Tables.relayScReceipts.accountId, f.actor.accountId),
            eq(Tables.relayScReceipts.idempotencyKey, "batch-mixed-1"),
          ),
        );
      expect(legacyReceiptRows).toEqual([]);
      const batchReceiptRows = yield* db
        .select({ key: Tables.relayScBatchReceipts.idempotencyKey })
        .from(Tables.relayScBatchReceipts)
        .where(
          and(
            eq(Tables.relayScBatchReceipts.accountId, f.actor.accountId),
            eq(Tables.relayScBatchReceipts.idempotencyKey, "batch-mixed-1"),
          ),
        );
      expect(batchReceiptRows).toEqual([{ key: "batch-mixed-1" }]);

      expect(yield* f.ledger.control(f.actor, batchEnvelope)).toEqual(receipt);
      const changedPayload = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "batch-mixed-1",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "resolve-review",
                reviewItem: { recordId: rev2, revision: 1 },
                resolution: "dismiss",
              },
            ],
          },
        }),
      );
      expect(changedPayload.outcome).toEqual({ _tag: "rejected", reason: "idempotency-conflict" });
      const singleReuse = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "batch-mixed-1",
          command: {
            _tag: "resolve-review",
            reviewItem: { recordId: rev2, revision: 1 },
            resolution: "dismiss",
          },
        }),
      );
      expect(singleReuse.outcome).toEqual({ _tag: "rejected", reason: "idempotency-conflict" });
      const batchReusingSingleKey = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "enable",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "resolve-review",
                reviewItem: { recordId: rev2, revision: 1 },
                resolution: "dismiss",
              },
            ],
          },
        }),
      );
      expect(batchReusingSingleKey.outcome).toEqual({
        _tag: "rejected",
        reason: "idempotency-conflict",
      });
      const pubReusingBatchKey = yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "batch-mixed-1",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      expect(pubReusingBatchKey.items).toEqual([
        { index: 0, result: { _tag: "rejected", reason: "integrity-mismatch" } },
      ]);

      const afterMixed = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (afterMixed._tag !== "overview") throw new Error("Expected overview");
      expect(
        afterMixed.overview.pendingRequests.find((req) => req.requestId === deleteReqId)?.changedAt,
      ).toBe(deleteReqChangedAt);
      expect(afterMixed.overview.deletions).toEqual([]);
      expect(afterMixed.overview.suppressions).toEqual([]);

      const bulkReject = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "batch-reject-destructive",
          command: {
            _tag: "batch-control",
            items: [
              { _tag: "decide-control-request", requestId: deleteReqId, decision: "reject" },
              { _tag: "decide-control-request", requestId: forgetReqId, decision: "reject" },
            ],
          },
        }),
      );
      if (bulkReject.outcome._tag !== "batch") throw new Error("Expected batch outcome");
      expect(bulkReject.outcome.items.map((item) => item._tag)).toEqual(["applied", "applied"]);
      const afterReject = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (afterReject._tag !== "overview") throw new Error("Expected overview");
      expect(afterReject.overview.pendingRequests).toEqual([]);
      expect(afterReject.overview.deletions).toEqual([]);
      expect(afterReject.overview.suppressions).toEqual([]);

      const crossAccountBatch = yield* other.ledger.control(
        other.actor,
        directControl({
          idempotencyKey: "batch-mixed-1",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "resolve-review",
                reviewItem: { recordId: rev2, revision: 1 },
                resolution: "dismiss",
              },
            ],
          },
        }),
      );
      if (crossAccountBatch.outcome._tag !== "batch") throw new Error("Expected batch outcome");
      expect(crossAccountBatch.outcome.items).toEqual([
        { _tag: "rejected", reason: "stale-revision" },
      ]);

      yield* db
        .update(Tables.relayScBatchReceipts)
        .set({ receipt: sql`'null'::jsonb` })
        .where(
          and(
            eq(Tables.relayScBatchReceipts.accountId, f.actor.accountId),
            eq(Tables.relayScBatchReceipts.idempotencyKey, "batch-mixed-1"),
          ),
        );
      expect((yield* Effect.flip(f.ledger.control(f.actor, batchEnvelope)))._tag).toBe(
        "SharedContextLedgerPersistenceError",
      );

      yield* db
        .update(Tables.relayScAccountHeads)
        .set({ recoveryHold: "restore-epoch-unverified" })
        .where(eq(Tables.relayScAccountHeads.accountId, f.actor.accountId));
      expect(
        (yield* Effect.flip(
          f.ledger.control(
            f.actor,
            directControl({
              idempotencyKey: "batch-under-hold",
              command: {
                _tag: "batch-control",
                items: [
                  {
                    _tag: "resolve-review",
                    reviewItem: { recordId: rev2, revision: 1 },
                    resolution: "dismiss",
                  },
                ],
              },
            }),
          ),
        ))._tag,
      ).toBe("SharedContextRecoveryHold");
      expect(
        (yield* Effect.flip(
          f.ledger.query(f.actor, {
            _tag: "forget-batch-preview",
            records: [{ recordId: mem1, revision: decodeRecordRevision(1) }],
          }),
        ))._tag,
      ).toBe("SharedContextRecoveryHold");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:b02-batch-commit] rolls back records, suppressions, receipt, changes, and head atomically on mid-commit DB failures and succeeds on retry with the same key",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("b02-batch-commit");
      const db = yield* RelayDb.RelayDb;

      for (const target of [
        { table: "relay_sc_batch_receipts", event: "INSERT", key: "atomic-fail-receipt" },
        { table: "relay_sc_changes", event: "INSERT", key: "atomic-fail-changes" },
        { table: "relay_sc_account_heads", event: "UPDATE", key: "atomic-fail-head" },
      ] as const) {
        const before = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
        if (before._tag !== "overview") throw new Error("Expected overview");
        const revBefore = before.overview.revision;

        const fnName = `fail_${target.table}_for_b02_commit`;
        const trgName = `trg_${fnName}`;
        yield* db.$client.unsafe(
          `CREATE OR REPLACE FUNCTION ${fnName}() RETURNS trigger
           LANGUAGE plpgsql AS $$
           BEGIN
             IF NEW.account_id = '${f.actor.accountId}' THEN
               RAISE EXCEPTION 'injected ${target.table} failure';
             END IF;
             RETURN NEW;
           END $$`,
        );
        yield* db.$client.unsafe(
          `CREATE TRIGGER ${trgName}
           BEFORE ${target.event} ON ${target.table}
           FOR EACH ROW EXECUTE FUNCTION ${fnName}()`,
        );

        const envelope = directControl({
          idempotencyKey: target.key,
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "correct-memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                statement: `Atomic check ${target.table}`,
                supersedes: null,
              },
            ],
          },
        });
        const failed = yield* Effect.flip(f.ledger.control(f.actor, envelope));
        expect(failed._tag).toBe("SharedContextLedgerPersistenceError");

        yield* db.$client.unsafe(`DROP TRIGGER ${trgName} ON ${target.table}`);
        yield* db.$client.unsafe(`DROP FUNCTION ${fnName}()`);

        const afterFail = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
        if (afterFail._tag !== "overview") throw new Error("Expected overview");
        expect(afterFail.overview.revision).toBe(revBefore);

        const leakedRecords = yield* f.ledger.query(f.actor, {
          _tag: "records",
          sharedProjectId: f.projectId,
          kinds: ["correction"],
          after: null,
          limit: 50,
        });
        if (leakedRecords._tag !== "records") throw new Error("Expected records");
        expect(
          leakedRecords.records.some(
            (rec) =>
              rec.body._tag === "correction" &&
              rec.body.statement === `Atomic check ${target.table}`,
          ),
        ).toBe(false);

        const retried = yield* f.ledger.control(f.actor, envelope);
        expect(retried.accountRevision).toBe(revBefore + 1);
        expect(retried.outcome._tag).toBe("batch");
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:b02-batch-rollout] omits batchControl capability and rejects batch operations cleanly when relay_sc_batch_receipts is absent while keeping legacy controls working",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("b02-batch-rollout");
      const db = yield* RelayDb.RelayDb;
      yield* db.$client.unsafe(`DROP TABLE relay_sc_batch_receipts`);

      const summary = yield* f.ledger.query(f.actor, { _tag: "overview", summary: true });
      if (summary._tag !== "overview") throw new Error("Expected overview");
      expect(summary.overview.capabilities?.batchControl).toBeUndefined();
      const revBefore = summary.overview.revision;

      const batchRejected = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "rollout-batch-1",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "correct-memory",
                scope: { _tag: "project", sharedProjectId: f.projectId },
                statement: "Must not write without migration",
                supersedes: null,
              },
            ],
          },
        }),
      );
      expect(batchRejected).toEqual({
        actor: f.actor.accountId,
        accountRevision: revBefore,
        outcome: { _tag: "rejected", reason: "not-enabled" },
      });

      const previewRejected = yield* f.ledger.query(f.actor, {
        _tag: "forget-batch-preview",
        records: [{ recordId: decodeRecordId("missing"), revision: decodeRecordRevision(1) }],
      });
      expect(previewRejected).toEqual({ _tag: "not-enabled" });

      const singleOk = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "rollout-single-1",
          command: {
            _tag: "correct-memory",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            statement: "Legacy control still works",
            supersedes: null,
          },
        }),
      );
      expect(singleOk.outcome._tag).toBe("applied");
      expect(singleOk.accountRevision).toBe(revBefore + 1);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:b02-forget-undo] computes union-closure collateral across targets, deduplicates refs, rejects competing forgets, and preserves shared-evidence Undo",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("b02-forget-undo");
      const db = yield* RelayDb.RelayDb;

      const publishSource = (
        id: string,
        text: string,
        copiedFrom: ReadonlyArray<{ readonly recordId: string; readonly revision: number }> = [],
      ) =>
        Effect.gen(function* () {
          const bytes = new TextEncoder().encode(text);
          const digest = Hex.encode(sha256(bytes));
          const manifest = sourceManifest({
            sourceUnitId: id,
            sharedProjectId: f.projectId,
            streamKey: `stream-${id}`,
            range: { first: 0, last: 0 },
            origin: f.manifest.origin,
            sourceClass: "owner-input",
            copiedFrom,
            preferenceScope: "general",
            gaps: [],
            masking: [],
            chunks: [{ index: 0, digest, byteLength: bytes.byteLength }],
            contentDigest: digest,
            byteLength: bytes.byteLength,
          });
          yield* f.ledger.stageChunk(f.env, {
            manifest,
            index: 0,
            digest: manifest.contentDigest,
            base64: Base64.encode(bytes),
          });
          yield* f.ledger.publish(
            f.env,
            publication({
              idempotencyKey: `pub-${id}`,
              batch: { _tag: "captured", items: [manifest] },
            }),
          );
          return manifest.sourceUnitId;
        });

      const u1 = yield* publishSource("b02-u1", "Unit one");
      const u2 = yield* publishSource("b02-u2", "Unit two");
      const uShared = yield* publishSource("b02-u-shared", "Shared unit");

      const m1 = decodeRecordId("b02-m1");
      const m2 = decodeRecordId("b02-m2");
      const m3 = decodeRecordId("b02-m3");
      const uCopy = yield* publishSource("b02-u-copy", "Copied from m1", [
        { recordId: m1, revision: 1 },
      ]);

      const seedMemory = (recordId: Sc.RecordId, claim: string, units: Sc.SourceUnitId[]) =>
        Effect.gen(function* () {
          yield* db.insert(Tables.relayScRecords).values({
            accountId: f.actor.accountId,
            recordId,
            kind: "memory",
            revision: 1,
            sharedProjectId: f.projectId,
            body: {
              _tag: "memory",
              scope: { _tag: "project", sharedProjectId: f.projectId },
              claim,
              basis: "owner-input",
              evidence: units.map((sourceUnitId) => ({ sourceUnitId })),
            },
            author: { _tag: "user", accountId: f.actor.accountId },
            claimFingerprint: null,
            state: "active",
            changedAt: 6,
          });
          for (const sourceUnitId of units) {
            yield* db.insert(Tables.relayScRecordEvidence).values({
              accountId: f.actor.accountId,
              recordId,
              sourceUnitId,
            });
          }
        });

      yield* seedMemory(m1, "Memory one", [u1, uShared]);
      yield* seedMemory(m2, "Memory two", [u2, uShared]);
      yield* seedMemory(m3, "Collateral memory", [u1, u2]);

      const ref1 = { recordId: m1, revision: decodeRecordRevision(1) };
      const ref2 = { recordId: m2, revision: decodeRecordRevision(1) };

      expect(
        yield* f.ledger.query(f.actor, {
          _tag: "forget-batch-preview",
          records: [ref1, { recordId: m1, revision: decodeRecordRevision(2) }],
        }),
      ).toEqual({ _tag: "not-found" });

      const preview = yield* f.ledger.query(f.actor, {
        _tag: "forget-batch-preview",
        records: [ref2, ref1, ref1],
      });
      if (preview._tag !== "forget-batch-preview") throw new Error("Expected forget-batch-preview");
      expect(preview.preview.records).toEqual([ref1, ref2]);
      expect(preview.preview.units).toEqual([
        { sourceUnitId: uCopy },
        { sourceUnitId: uShared },
        { sourceUnitId: u1 },
        { sourceUnitId: u2 },
      ]);
      expect(preview.preview.collateral).toEqual([
        {
          record: { recordId: m3, revision: 1 },
          outcome: "remains-without-evidence",
        },
      ]);

      const badDigest = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "forget-batch-stale-digest",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "forget-memories",
                records: [ref1, ref2],
                previewDigest: decodeContentDigest("f".repeat(64)),
              },
            ],
          },
        }),
      );
      expect(badDigest.outcome).toEqual({
        _tag: "batch",
        items: [{ _tag: "rejected", reason: "stale-preview" }],
      });

      const fresh = yield* f.ledger.query(f.actor, {
        _tag: "forget-batch-preview",
        records: [ref1, ref2],
      });
      if (fresh._tag !== "forget-batch-preview") throw new Error("Expected fresh preview");

      const applied = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "forget-batch-apply",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "forget-memories",
                records: [ref2, ref1, ref1],
                previewDigest: fresh.preview.digest,
              },
              {
                _tag: "forget-memories",
                records: [ref1, ref2],
                previewDigest: fresh.preview.digest,
              },
            ],
          },
        }),
      );
      if (applied.outcome._tag !== "batch") throw new Error("Expected batch outcome");
      expect(applied.outcome.items[0]?._tag).toBe("applied");
      expect(applied.outcome.items[1]).toEqual({ _tag: "rejected", reason: "stale-revision" });

      const overviewAfterForget = yield* f.ledger.query(f.actor, {
        _tag: "overview",
        summary: true,
      });
      if (overviewAfterForget._tag !== "overview") throw new Error("Expected overview");
      const sup1 = overviewAfterForget.overview.suppressions.find((s) => s.record.recordId === m1);
      const sup2 = overviewAfterForget.overview.suppressions.find((s) => s.record.recordId === m2);
      expect(overviewAfterForget.overview.suppressions).toHaveLength(2);
      expect(sup1?.units).toEqual([
        { sourceUnitId: uCopy },
        { sourceUnitId: uShared },
        { sourceUnitId: u1 },
      ]);
      expect(sup2?.units).toEqual([{ sourceUnitId: uShared }, { sourceUnitId: u2 }]);

      if (sup1 === undefined || sup2 === undefined) throw new Error("Expected both suppressions");
      const undo1 = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "undo-m1",
          command: {
            _tag: "reverse-suppression",
            suppressionId: sup1.suppressionId,
            expectedChangedAt: sup1.changedAt,
          },
        }),
      );
      expect(undo1.outcome._tag).toBe("applied");

      const revUsingU1 = decodeRecordId("b02-rev-u1");
      const revUsingShared = decodeRecordId("b02-rev-shared");
      yield* db.insert(Tables.relayScRecords).values([
        {
          accountId: f.actor.accountId,
          recordId: revUsingU1,
          kind: "review-item",
          revision: 1,
          sharedProjectId: f.projectId,
          body: {
            _tag: "review-item",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            reason: "uncertain-conflict",
            candidate: "Candidate from u1",
            contests: null,
            sources: [{ sourceUnitId: u1 }],
          },
          author: { _tag: "user", accountId: f.actor.accountId },
          claimFingerprint: null,
          state: "active",
          changedAt: undo1.accountRevision,
        },
        {
          accountId: f.actor.accountId,
          recordId: revUsingShared,
          kind: "review-item",
          revision: 1,
          sharedProjectId: f.projectId,
          body: {
            _tag: "review-item",
            scope: { _tag: "project", sharedProjectId: f.projectId },
            reason: "uncertain-conflict",
            candidate: "Candidate from shared",
            contests: null,
            sources: [{ sourceUnitId: uShared }],
          },
          author: { _tag: "user", accountId: f.actor.accountId },
          claimFingerprint: null,
          state: "active",
          changedAt: undo1.accountRevision,
        },
      ]);

      const checkAfterUndo1 = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "check-after-undo-1",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "resolve-review",
                reviewItem: { recordId: revUsingU1, revision: 1 },
                resolution: "accept-candidate",
              },
              {
                _tag: "resolve-review",
                reviewItem: { recordId: revUsingShared, revision: 1 },
                resolution: "accept-candidate",
              },
            ],
          },
        }),
      );
      if (checkAfterUndo1.outcome._tag !== "batch") throw new Error("Expected batch outcome");
      expect(checkAfterUndo1.outcome.items[0]?._tag).toBe("applied");
      expect(checkAfterUndo1.outcome.items[1]).toEqual({
        _tag: "rejected",
        reason: "stale-revision",
      });

      const undo2 = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "undo-m2",
          command: {
            _tag: "reverse-suppression",
            suppressionId: sup2.suppressionId,
            expectedChangedAt: sup2.changedAt,
          },
        }),
      );
      expect(undo2.outcome._tag).toBe("applied");
      const acceptShared = yield* f.ledger.control(
        f.actor,
        control({
          idempotencyKey: "accept-shared-after-undo-2",
          command: {
            _tag: "resolve-review",
            reviewItem: { recordId: revUsingShared, revision: 1 },
            resolution: "accept-candidate",
          },
        }),
      );
      expect(acceptShared.outcome._tag).toBe("applied");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "[control:b02-batch-sync] converges environment sync cleanly via snapshot recovery when a 50-item batch emits more than 100 change refs in one revision",
  () =>
    Effect.gen(function* () {
      const f = yield* setupCapture("b02-batch-sync");
      const db = yield* RelayDb.RelayDb;

      expect(yield* f.ledger.stageChunk(f.env, f.chunk)).toBe(true);
      yield* f.ledger.publish(
        f.env,
        publication({
          idempotencyKey: "sync-seed-source",
          batch: { _tag: "captured", items: [f.manifest] },
        }),
      );
      const bindingBefore = yield* f.ledger.binding(f.env, null);
      const cursorBefore: Sc.SyncCursor = {
        epoch: bindingBefore.epoch,
        revision: bindingBefore.head,
        changeId: bindingBefore.headChangeId,
      };

      const items: Array<Sc.BatchControlItem> = [];
      for (let i = 0; i < 50; i += 1) {
        const contestedId = decodeRecordId(`sync-contested-${i}`);
        const reviewId = decodeRecordId(`sync-review-${i}`);
        yield* db.insert(Tables.relayScRecords).values([
          {
            accountId: f.actor.accountId,
            recordId: contestedId,
            kind: "memory",
            revision: 1,
            sharedProjectId: f.projectId,
            body: {
              _tag: "memory",
              scope: { _tag: "project", sharedProjectId: f.projectId },
              claim: `Old claim ${i}`,
              basis: "owner-input",
              evidence: [{ sourceUnitId: f.manifest.sourceUnitId }],
            },
            author: { _tag: "user", accountId: f.actor.accountId },
            claimFingerprint: null,
            state: "active",
            changedAt: bindingBefore.head,
          },
          {
            accountId: f.actor.accountId,
            recordId: reviewId,
            kind: "review-item",
            revision: 1,
            sharedProjectId: f.projectId,
            body: {
              _tag: "review-item",
              scope: { _tag: "project", sharedProjectId: f.projectId },
              reason: "uncertain-conflict",
              candidate: `New claim ${i}`,
              contests: { recordId: contestedId, revision: decodeRecordRevision(1) },
              sources: [{ sourceUnitId: f.manifest.sourceUnitId }],
            },
            author: { _tag: "user", accountId: f.actor.accountId },
            claimFingerprint: null,
            state: "active",
            changedAt: bindingBefore.head,
          },
        ]);
        items.push({
          _tag: "resolve-review",
          reviewItem: { recordId: reviewId, revision: decodeRecordRevision(1) },
          resolution: "accept-candidate",
        });
      }

      const bigBatch = yield* f.ledger.control(
        f.actor,
        directControl({
          idempotencyKey: "batch-50-reviews",
          command: { _tag: "batch-control", items },
        }),
      );
      if (bigBatch.outcome._tag !== "batch") throw new Error("Expected batch outcome");
      expect(bigBatch.outcome.items.every((item) => item._tag === "applied")).toBe(true);

      const pulled = yield* f.ledger.pull(f.env, { cursor: cursorBefore, limit: 100 });
      expect(pulled).toEqual({
        _tag: "snapshot-required",
        epoch: bindingBefore.epoch,
        reason: "revision-too-large",
      });

      const snapshotRefs: Sc.EntityRef[] = [];
      let request: Sc.SnapshotRequest = { after: null, limit: 100 };
      let position: Sc.SnapshotPage | undefined;
      for (;;) {
        const page: Sc.SnapshotPage = yield* f.ledger.snapshot(f.env, request);
        position = page;
        snapshotRefs.push(...page.refs);
        if (page.nextAfter === null) break;
        request = {
          after: page.nextAfter,
          position: {
            epoch: page.epoch,
            revision: page.revision,
            changeId: page.changeId,
          },
          limit: 100,
        };
      }
      expect(position.revision).toBe(bigBatch.accountRevision);
      const recordRefs = snapshotRefs.filter((ref) => ref._tag === "record");
      const hydrated = yield* f.ledger.hydrate(f.env, {
        refs: recordRefs,
        sourceBodies: "none",
      });
      const activeNewClaims = hydrated.entities.filter(
        (entry) =>
          entry.entity._tag === "record" &&
          entry.entity.record.body._tag === "memory" &&
          entry.entity.record.body.claim.startsWith("New claim "),
      );
      expect(activeNewClaims).toHaveLength(50);

      const caughtUp = yield* f.ledger.pull(f.env, {
        cursor: {
          epoch: position.epoch,
          revision: position.revision,
          changeId: position.changeId,
        },
        limit: 100,
      });
      expect(caughtUp._tag).toBe("changes");
      if (caughtUp._tag === "changes") {
        expect(caughtUp.entries).toEqual([]);
        expect(caughtUp.through).toBe(bigBatch.accountRevision);
      }
    }).pipe(Effect.provide(testLayer)),
);
