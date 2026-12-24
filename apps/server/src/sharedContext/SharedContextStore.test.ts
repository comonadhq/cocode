import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  AccountId,
  AccountRevision,
  BindingId,
  ChangeId,
  EntityRef,
  HydratedEntity,
  LinkGeneration,
  SharedProjectId,
  ArtifactKey,
  ContentDigest,
  ImportGeneration,
  ImportPreviewId,
  ProviderRootId,
  RecordRef,
  SourceUnitId,
  SourceUnitManifest,
  SyncEpoch,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import { entityKey, type CachedEntity, type PartitionState } from "./sync.ts";
import { maskCredentials } from "@cocode/shared/sharedContext/capture";
import { parseArtifact, type PreviewEntry } from "@cocode/shared/sharedContext/importArtifacts";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { expect } from "vite-plus/test";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as SharedContextStore from "./SharedContextStore.ts";
import { DeliveryId, SharedContextStoreError } from "./SharedContext.ts";

const accountId = Schema.decodeSync(AccountId);
const revision = Schema.decodeSync(AccountRevision);
const bindingId = Schema.decodeSync(BindingId);
const changeId = Schema.decodeSync(ChangeId);
const epoch = Schema.decodeSync(SyncEpoch);
const sourceManifest = Schema.decodeUnknownSync(SourceUnitManifest);
const hydrated = Schema.decodeUnknownSync(HydratedEntity);
const ref = Schema.decodeUnknownSync(EntityRef);
const projectId = Schema.decodeSync(SharedProjectId);
const artifactKey = Schema.decodeSync(ArtifactKey);
const contentDigest = Schema.decodeSync(ContentDigest);
const importGeneration = Schema.decodeSync(ImportGeneration);
const previewId = Schema.decodeSync(ImportPreviewId);
const rootId = Schema.decodeSync(ProviderRootId);
const recordRef = Schema.decodeSync(RecordRef);
const environmentId = Schema.decodeSync(EnvironmentId);
const localProjectId = Schema.decodeSync(ProjectId);
const threadId = Schema.decodeSync(ThreadId);
const deliveryId = Schema.decodeSync(DeliveryId);
const linkGeneration = Schema.decodeSync(LinkGeneration);
const sourceUnitId = Schema.decodeSync(SourceUnitId);
const controls: CachedEntity = {
  key: entityKey(ref({ _tag: "controls" })),
  changedAt: revision(1),
  entity: hydrated({
    _tag: "controls",
    controls: {
      capturePaused: false,
      captureChangedAt: 1,
      routine: {
        enabled: false,
        schedule: { localTime: "02:00", timeZone: "UTC" },
        profile: null,
        changedAt: 1,
      },
      exposures: [],
      providerRoots: [],
    },
  }),
};
const memory = (changedAt: number, claim: string, project = "project-one"): CachedEntity => ({
  key: entityKey(ref({ _tag: "record", recordId: `memory-${project}` })),
  changedAt: revision(changedAt),
  entity: hydrated({
    _tag: "record",
    record: {
      recordId: `memory-${project}`,
      revision: changedAt,
      changedAt,
      author: { _tag: "user", accountId: "account-one" },
      body: {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: project },
        claim,
        basis: "owner-input",
        evidence: [],
      },
    },
  }),
});

const capturedText = Effect.fn("test.capturedText")(function* (text: string) {
  const digests = yield* Digest.Digest;
  const body = maskCredentials(text, { detectors: [], marks: [] });
  const bytes = new TextEncoder().encode(body.text);
  const digest = Hex.encode(yield* digests.digest(Digest.sha256, bytes));
  return {
    accountId: accountId("account-one"),
    body,
    manifest: sourceManifest({
      sourceUnitId: "source-one",
      sharedProjectId: "project-one",
      streamKey: "stream-one",
      range: { first: 0, last: 0 },
      origin: {
        _tag: "capture",
        environmentId: "environment-one",
        bindingId: "binding-one",
        localProjectId: "local-project",
        threadId: "thread-one",
        linkGeneration: 1,
        policyRevision: 2,
      },
      sourceClass: "owner-input",
      gaps: [],
      masking: body.ranges,
      chunks: [{ index: 0, digest, byteLength: bytes.length }],
      contentDigest: digest,
      byteLength: bytes.length,
    }),
  };
});
const capturedUnit = capturedText("visible output\npassword=secret\n");
const makePreview = Effect.fn("test.makeSharedContextPreview")(function* (
  text: string,
  account: AccountId,
) {
  const digests = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(text);
  const fingerprint = contentDigest(Hex.encode(yield* digests.digest(Digest.sha256, bytes)));
  const artifact: PreviewEntry["artifact"] = {
    artifactKey: artifactKey("artifact-one"),
    rootId: rootId("root-one"),
    relativePath: "MEMORY.md",
    format: "markdown",
    parserVersion: "selected-markdown-v1",
    byteLength: bytes.length,
    revision: fingerprint,
    sourceKind: "memory",
  };
  const entry: PreviewEntry = {
    previewId: previewId("preview-one"),
    accountId: account,
    environmentId: environmentId("environment-one"),
    bindingId: bindingId("binding-one"),
    sharedProjectId: projectId("project-one"),
    generation: importGeneration(1),
    reviewedText: text,
    artifact,
    parsed: parseArtifact(artifact, bytes),
    fingerprint,
  };
  return {
    accountId: account,
    previewId: entry.previewId,
    rootId: artifact.rootId,
    entries: [entry],
    bytes: new Map([[artifact.artifactKey, bytes]]),
  };
});

it.effect(
  "retains separate account partitions and recovery holds after reopening [control:sc-restore-local-hold]",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "cocode-shared-store-" }),
        "statev2.sqlite",
      );
      const states: ReadonlyArray<PartitionState> = [
        {
          kind: "active",
          accountId: accountId("account-one"),
          bindingId: bindingId("binding-one"),
          epoch: epoch(1),
          cursor: revision(2),
          lastChangeId: changeId("change-two"),
          mode: "reconciling",
        },
        { kind: "held", accountId: accountId("account-two"), reason: "recovery-hold" },
      ];
      const storeLayer = SharedContextStore.layer.pipe(
        Layer.provide(Sqlite.layerFromPath(filename)),
      );

      yield* Effect.gen(function* () {
        const store = yield* SharedContextStore.SharedContextStore;
        yield* store.writePartitions(states);
      }).pipe(Effect.provide(storeLayer));

      const reopened = yield* Effect.gen(function* () {
        const store = yield* SharedContextStore.SharedContextStore;
        return yield* store.readPartitions;
      }).pipe(Effect.provide(storeLayer));

      assert.deepStrictEqual(reopened, states);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "queues the bytes of a password before a private key that its manifest names [control:sc-queue-stable-mask]",
  () =>
    Effect.gen(function* () {
      const digests = yield* Digest.Digest;
      const store = yield* SharedContextStore.SharedContextStore;
      const label = "PRIVATE KEY";
      const unit = yield* capturedText(
        `password: -----BEGIN ${label}-----\nMIIFixtureOnly9+\n-----END ${label}-----x`,
      );
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: unit.accountId,
          bindingId: bindingId("binding-one"),
          epoch: epoch(1),
          cursor: revision(1),
          lastChangeId: changeId("change-one"),
          mode: "current",
        },
      ]);
      yield* store.commitCapture({ throughSequence: 1, units: [unit], gaps: [] });
      const queued = yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 });
      const chunks = yield* Effect.forEach(
        queued.flatMap((upload) => upload.chunks),
        ({ index, bytes }) =>
          Effect.map(digests.digest(Digest.sha256, bytes), (digest) => ({
            index,
            digest: Hex.encode(digest),
            byteLength: bytes.length,
          })),
      );
      expect(chunks).toEqual(unit.manifest.chunks);
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provide(Sqlite.layerMemory),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "retains immutable reviewed previews and scoped receipts through restart and cleanup [control:sc-scanreplay-preview-restart]",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "cocode-shared-records-" }),
        "statev2.sqlite",
      );
      const storeLayer = SharedContextStore.layer.pipe(
        Layer.provide(Sqlite.layerFromPath(filename)),
      );
      const unit = yield* capturedUnit;
      const other = accountId("account-two");
      const preview = yield* makePreview("# Memory\npassword=secret\n", unit.accountId);
      const changed = yield* makePreview("# Memory\nreplacement\n", unit.accountId);
      const otherPreview = yield* makePreview("# Memory\nother account\n", other);
      const record: SharedContextStore.DeliveryRecord = {
        accountId: unit.accountId,
        deliveryId: deliveryId("delivery-one"),
        threadId: threadId("thread-one"),
        state: "delivered",
        delivered: [
          { kind: "source", sourceUnitId: unit.manifest.sourceUnitId },
          { kind: "record", ref: recordRef({ recordId: "memory-one", revision: 2 }) },
        ],
        atRevision: revision(2),
      };
      yield* Effect.gen(function* () {
        const store = yield* SharedContextStore.SharedContextStore;
        yield* store.writePartitions([
          {
            kind: "active",
            accountId: unit.accountId,
            bindingId: bindingId("binding-one"),
            epoch: epoch(1),
            cursor: revision(1),
            lastChangeId: changeId("change-one"),
            mode: "current",
          },
          { kind: "held", accountId: other, reason: "account-switched" },
        ]);
        yield* store.commitCapture({ throughSequence: 1, units: [unit], gaps: [] });
        yield* store.savePreview(preview);
        yield* store.savePreview(preview);
        const altered = yield* store.savePreview(changed).pipe(Effect.flip);
        expect(altered._tag).toBe("SharedContextStoreError");
        yield* store.savePreview(otherPreview);
        yield* store.writeDelivery(record);
        yield* store.writeDelivery({
          ...record,
          accountId: other,
          state: "unavailable",
          delivered: [],
          atRevision: null,
        });
        const changedReceipt = yield* store
          .writeDelivery({ ...record, delivered: [] })
          .pipe(Effect.flip);
        expect(changedReceipt._tag).toBe("SharedContextStoreError");
        expect(
          (yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).map(
            (upload) => upload.itemId,
          ),
        ).toEqual(["source-one"]);
        yield* store.settleUploads({
          accountId: unit.accountId,
          results: [
            {
              itemId: "source-one",
              result: {
                _tag: "published",
                ref: { _tag: "source", sourceUnitId: unit.manifest.sourceUnitId },
              },
            },
          ],
        });
        yield* store.settleUploads({
          accountId: unit.accountId,
          results: [{ itemId: "source-one", result: { _tag: "held", reason: "capacity" } }],
        });
      }).pipe(Effect.provide(storeLayer));

      yield* Effect.gen(function* () {
        const store = yield* SharedContextStore.SharedContextStore;
        const loaded = yield* store.loadPreview({
          accountId: unit.accountId,
          previewId: preview.previewId,
        });
        expect({
          accountId: loaded?.accountId,
          text: loaded?.entries.map((entry) => entry.reviewedText),
          bytes:
            loaded === null
              ? null
              : [...loaded.bytes.values()].map((bytes) => new TextDecoder().decode(bytes)),
        }).toEqual({
          accountId: "account-one",
          text: ["# Memory\npassword=secret\n"],
          bytes: ["# Memory\npassword=secret\n"],
        });
        expect(
          yield* store.readDelivery({ accountId: unit.accountId, threadId: record.threadId }),
        ).toEqual({
          accountId: "account-one",
          deliveryId: "delivery-one",
          threadId: "thread-one",
          state: "delivered",
          delivered: [
            { kind: "source", sourceUnitId: "source-one" },
            { kind: "record", ref: { recordId: "memory-one", revision: 2 } },
          ],
          atRevision: 2,
        });
        expect(yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).toEqual([]);
        yield* store.dropPartition(unit.accountId);
        expect(
          yield* store.loadPreview({ accountId: unit.accountId, previewId: preview.previewId }),
        ).toBeNull();
        expect(
          yield* store.readDelivery({ accountId: unit.accountId, threadId: record.threadId }),
        ).toBeNull();
        expect(
          yield* store.cacheSnapshot({
            accountId: unit.accountId,
            sharedProjectId: projectId("project-one"),
          }),
        ).toBeNull();
        expect(yield* store.readPartitions).toEqual([
          { kind: "held", accountId: "account-two", reason: "account-switched" },
        ]);
        const remaining = yield* store.loadPreview({
          accountId: other,
          previewId: preview.previewId,
        });
        expect(remaining?.entries.map((entry) => entry.reviewedText)).toEqual([
          "# Memory\nother account\n",
        ]);
        expect(
          (yield* store.readDelivery({ accountId: other, threadId: record.threadId }))?.state,
        ).toBe("unavailable");
      }).pipe(Effect.provide(storeLayer));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "applies cache bodies and their cursor atomically and replaces full snapshots [control:sc-cursor-store-atomic-apply]",
  () =>
    Effect.gen(function* () {
      const store = yield* SharedContextStore.SharedContextStore;
      const sql = yield* SqlClient.SqlClient;
      const account = accountId("account-one");
      const binding = bindingId("binding-one");
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: account,
          bindingId: binding,
          epoch: epoch(1),
          cursor: revision(0),
          lastChangeId: null,
          mode: "snapshot-needed",
        },
      ]);
      yield* store.applySyncPage({
        accountId: account,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        entities: [controls, memory(1, "old claim"), memory(1, "other project", "project-two")],
        mode: "current",
        replaceSnapshot: true,
      });
      yield* sql`CREATE TEMP TRIGGER fail_sync_cursor BEFORE UPDATE ON shared_context_partitions
      BEGIN SELECT RAISE(ABORT, 'injected sync cursor failure'); END`;
      const failed = yield* store
        .applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
          entities: [memory(2, "new claim")],
          mode: "current",
          replaceSnapshot: false,
        })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "SharedContextStoreError");
      const retained = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect({
        partition: retained?.partition,
        claims: retained?.records.flatMap((record) =>
          record.body._tag === "memory" ? [record.body.claim] : [],
        ),
      }).toEqual({
        partition: {
          kind: "active",
          accountId: "account-one",
          bindingId: "binding-one",
          epoch: 1,
          cursor: 1,
          lastChangeId: "change-one",
          mode: "current",
        },
        claims: ["old claim"],
      });
      yield* sql`DROP TRIGGER fail_sync_cursor`;
      yield* store.applySyncPage({
        accountId: account,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(3), changeId: changeId("change-three") },
        entities: [controls],
        mode: "current",
        replaceSnapshot: true,
      });
      const replaced = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect({ partition: replaced?.partition, records: replaced?.records }).toEqual({
        partition: {
          kind: "active",
          accountId: "account-one",
          bindingId: "binding-one",
          epoch: 1,
          cursor: 3,
          lastChangeId: "change-three",
          mode: "current",
        },
        records: [],
      });
      expect(
        yield* store.cacheSnapshot({
          accountId: accountId("account-two"),
          sharedProjectId: projectId("project-one"),
        }),
      ).toBeNull();
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "commits immutable uploads with a monotonic capture cursor or rolls back both [control:sc-capture-cursor-atomic]",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "cocode-shared-capture-" }),
        "statev2.sqlite",
      );
      const storeLayer = SharedContextStore.layer.pipe(
        Layer.provideMerge(Sqlite.layerFromPath(filename)),
      );
      const unit = yield* capturedUnit;
      yield* Effect.gen(function* () {
        const store = yield* SharedContextStore.SharedContextStore;
        const sql = yield* SqlClient.SqlClient;
        yield* store.writePartitions([
          {
            kind: "active",
            accountId: unit.accountId,
            bindingId: bindingId("binding-one"),
            epoch: epoch(1),
            cursor: revision(0),
            lastChangeId: null,
            mode: "current",
          },
        ]);
        yield* sql`CREATE TEMP TRIGGER fail_capture_cursor BEFORE UPDATE ON shared_context_capture_cursor
        BEGIN SELECT RAISE(ABORT, 'injected cursor failure'); END`;
        const failure = yield* store
          .commitCapture({ throughSequence: 4, units: [unit], gaps: [] })
          .pipe(Effect.flip);
        assert.equal(failure._tag, "SharedContextStoreError");
        assert.equal(yield* store.captureCursor, 0);
        assert.deepStrictEqual(
          yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 }),
          [],
        );
        yield* sql`DROP TRIGGER fail_capture_cursor`;
        yield* sql`CREATE TEMP TRIGGER callback_must_not_advance_cursor BEFORE UPDATE ON shared_context_capture_cursor
          BEGIN SELECT RAISE(ABORT, 'callback cannot advance the event cursor'); END`;
        yield* store.commitCapture({ throughSequence: null, units: [unit], gaps: [] });
        expect(yield* store.captureCursor).toBe(0);
        expect(
          (yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).map(
            (upload) => upload.itemId,
          ),
        ).toEqual(["source-one"]);
        yield* sql`DROP TRIGGER callback_must_not_advance_cursor`;
        yield* store.commitCapture({ throughSequence: 4, units: [unit], gaps: [] });
        yield* store.commitCapture({ throughSequence: 2, units: [unit], gaps: [] });
      }).pipe(Effect.provide(storeLayer));

      const reopened = yield* Effect.gen(function* () {
        const store = yield* SharedContextStore.SharedContextStore;
        return {
          cursor: yield* store.captureCursor,
          uploads: (yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).map(
            (upload) => ({
              itemId: upload.itemId,
              sourceUnitId: upload.manifest.sourceUnitId,
              origin: upload.manifest.origin,
              text: upload.chunks.map((chunk) => new TextDecoder().decode(chunk.bytes)).join(""),
            }),
          ),
          otherAccount: yield* store.pendingUploads({
            accountId: accountId("account-two"),
            limit: 10,
          }),
        };
      }).pipe(Effect.provide(storeLayer));
      expect(reopened).toEqual({
        cursor: 4,
        uploads: [
          {
            itemId: "source-one",
            sourceUnitId: "source-one",
            origin: {
              _tag: "capture",
              environmentId: "environment-one",
              bindingId: "binding-one",
              localProjectId: "local-project",
              threadId: "thread-one",
              linkGeneration: 1,
              policyRevision: 2,
            },
            text: "visible output\npassword=******\n",
          },
        ],
        otherAccount: [],
      });
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "deletes cached and queued source bytes without blocking later thread activity [control:sc-delete-offline-resurrection]",
  () =>
    Effect.gen(function* () {
      const store = yield* SharedContextStore.SharedContextStore;
      const sql = yield* SqlClient.SqlClient;
      const unit = yield* capturedUnit;
      const binding = bindingId("binding-one");
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: unit.accountId,
          bindingId: binding,
          epoch: epoch(1),
          cursor: revision(0),
          lastChangeId: null,
          mode: "current",
        },
      ]);
      yield* store.commitCapture({ throughSequence: 1, units: [unit], gaps: [] });
      const source: CachedEntity = {
        key: entityKey({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId }),
        changedAt: revision(1),
        entity: { _tag: "source", manifest: unit.manifest, maskedText: unit.body.text },
      };
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        entities: [controls, source],
        mode: "current",
        replaceSnapshot: true,
      });
      expect(
        yield* sql`SELECT masked_text FROM shared_context_outbox WHERE account_id = ${unit.accountId} AND item_id = ${unit.manifest.sourceUnitId}`,
      ).toEqual([{ masked_text: "visible output\npassword=******\n" }]);
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(3), changeId: changeId("change-three") },
        entities: [
          {
            key: source.key,
            changedAt: revision(3),
            entity: hydrated({
              _tag: "tombstone",
              ref: { _tag: "source", sourceUnitId: unit.manifest.sourceUnitId },
              changedAt: 3,
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(4), changeId: changeId("change-four") },
        entities: [{ ...source, changedAt: revision(2) }],
        mode: "current",
        replaceSnapshot: false,
      });
      expect(
        yield* sql`SELECT masked_text FROM shared_context_outbox WHERE account_id = ${unit.accountId} AND item_id = ${unit.manifest.sourceUnitId}`,
      ).toEqual([]);
      const snapshot = yield* store.cacheSnapshot({
        accountId: unit.accountId,
        sharedProjectId: projectId("project-one"),
      });
      expect(snapshot?.sources).toEqual([]);
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(5), changeId: changeId("change-five") },
        entities: [controls],
        mode: "current",
        replaceSnapshot: true,
      });
      yield* store.commitCapture({ throughSequence: 4, units: [unit], gaps: [] });
      const later = {
        ...unit,
        manifest: sourceManifest({
          ...unit.manifest,
          sourceUnitId: "source-later",
          range: { first: 1, last: 1 },
        }),
      };
      yield* store.commitCapture({ throughSequence: 5, units: [later], gaps: [] });
      expect(
        (yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).map((upload) => ({
          itemId: upload.itemId,
          range: upload.manifest.range,
        })),
      ).toEqual([{ itemId: "source-later", range: { first: 1, last: 1 } }]);
      expect(yield* store.captureCursor).toBe(5);
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    ),
);

it.effect(
  "keeps offline and reconciling states distinct and preserves authority holds [control:sc-offline-store-hold-states] [control:sc-restore-hold-delivery]",
  () =>
    Effect.gen(function* () {
      const store = yield* SharedContextStore.SharedContextStore;
      const unit = yield* capturedUnit;
      const active: Extract<PartitionState, { kind: "active" }> = {
        kind: "active",
        accountId: unit.accountId,
        bindingId: bindingId("binding-one"),
        epoch: epoch(1),
        cursor: revision(1),
        lastChangeId: changeId("change-one"),
        mode: "current",
      };
      yield* store.writePartitions([active]);
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: active.bindingId,
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        entities: [controls, memory(1, "retained claim")],
        mode: "current",
        replaceSnapshot: true,
      });
      yield* store.commitCapture({ throughSequence: 1, units: [unit], gaps: [] });
      yield* store.writePartitions([{ ...active, mode: "relay-unreachable" }]);
      const offline = yield* store.cacheSnapshot({
        accountId: unit.accountId,
        sharedProjectId: projectId("project-one"),
      });
      expect({
        mode: offline?.partition.kind === "active" ? offline.partition.mode : undefined,
        claims: offline?.records.flatMap((record) =>
          record.body._tag === "memory" ? [record.body.claim] : [],
        ),
        uploads: yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 }),
      }).toEqual({ mode: "relay-unreachable", claims: ["retained claim"], uploads: [] });
      yield* store.writePartitions([{ ...active, mode: "reconciling" }]);
      const reconciling = yield* store.cacheSnapshot({
        accountId: unit.accountId,
        sharedProjectId: projectId("project-one"),
      });
      expect(
        reconciling?.partition.kind === "active" ? reconciling.partition.mode : undefined,
      ).toBe("reconciling");
      expect(yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).toEqual([]);
      yield* store.applySyncPage({
        accountId: unit.accountId,
        bindingId: active.bindingId,
        through: { epoch: epoch(1), revision: revision(2), changeId: changeId("change-two") },
        entities: [],
        mode: "current",
        replaceSnapshot: false,
      });
      expect(
        (yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).map(
          (upload) => upload.itemId,
        ),
      ).toEqual(["source-one"]);
      yield* store.writePartitions([
        { kind: "held", accountId: unit.accountId, reason: "revoked" },
        { kind: "held", accountId: accountId("account-two"), reason: "recovery-hold" },
      ]);
      yield* store.writePartitions([
        { ...active, cursor: revision(2), lastChangeId: changeId("change-two") },
        { ...active, accountId: accountId("account-two"), bindingId: bindingId("binding-two") },
      ]);
      expect(yield* store.readPartitions).toEqual([
        { kind: "held", accountId: "account-one", reason: "revoked" },
        { kind: "held", accountId: "account-two", reason: "recovery-hold" },
      ]);
      expect(
        yield* store.cacheSnapshot({
          accountId: unit.accountId,
          sharedProjectId: projectId("project-one"),
        }),
      ).toBeNull();
      expect(yield* store.pendingUploads({ accountId: unit.accountId, limit: 10 })).toEqual([]);
      const held = yield* store
        .applySyncPage({
          accountId: unit.accountId,
          bindingId: active.bindingId,
          through: { epoch: epoch(1), revision: revision(3), changeId: changeId("change-three") },
          entities: [],
          mode: "current",
          replaceSnapshot: false,
        })
        .pipe(Effect.flip);
      expect(held._tag).toBe("SharedContextStoreError");
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    ),
);

it.effect(
  "scopes cacheSnapshot reads to the requested project and serves repeated reads from a bounded LRU invalidated on apply or rebind [control:sco-s1-scoped-cache-race]",
  () =>
    Effect.gen(function* () {
      const store = yield* SharedContextStore.SharedContextStore;
      const sql = yield* SqlClient.SqlClient;
      const account = accountId("account-one");
      const binding = bindingId("binding-one");
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: account,
          bindingId: binding,
          epoch: epoch(1),
          cursor: revision(0),
          lastChangeId: null,
          mode: "snapshot-needed",
        },
      ]);
      yield* store.applySyncPage({
        accountId: account,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-one") },
        entities: [controls, memory(1, "project one claim", "project-one")],
        mode: "current",
        replaceSnapshot: true,
      });

      // Insert an intentionally un-decodable entity belonging to unrelated project-two;
      // a genuinely scoped cacheSnapshot for project-one must never decode project-two rows.
      yield* sql`INSERT INTO shared_context_cache (account_id, entity_key, changed_at, entity_json)
        VALUES (${account}, ${'["source","corrupt-other-project"]'}, 1, ${JSON.stringify({
          _tag: "source",
          manifest: { sharedProjectId: "project-two", invalid: true },
          maskedText: "unrelated body",
        })})`;

      const first = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect(first?.records).toHaveLength(1);

      // Remove the row directly in SQLite (without store mutation): an LRU hit at the same
      // (accountId, cursor, sharedProjectId, bodyEpoch) must return the cached snapshot without re-reading SQLite.
      yield* sql`DELETE FROM shared_context_cache WHERE account_id = ${account} AND entity_key = ${memory(1, "project one claim", "project-one").key}`;
      const hit = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect(hit?.records).toHaveLength(1);

      // Updating partition mode preserves live partition mode on LRU hit.
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: account,
          bindingId: binding,
          epoch: epoch(1),
          cursor: revision(1),
          lastChangeId: changeId("change-one"),
          mode: "relay-unreachable",
        },
      ]);
      const offlineHit = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect(offlineHit?.partition.kind === "active" ? offlineHit.partition.mode : null).toBe(
        "relay-unreachable",
      );

      // An applySyncPage invalidates the LRU (new bodyEpoch) even at a reused revision after rebind.
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: account,
          bindingId: bindingId("binding-two"),
          epoch: epoch(1),
          cursor: null,
          lastChangeId: null,
          mode: "snapshot-needed",
        },
      ]);
      yield* store.applySyncPage({
        accountId: account,
        bindingId: bindingId("binding-two"),
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("rebind-one") },
        entities: [controls, memory(1, "rebound claim", "project-one")],
        mode: "current",
        replaceSnapshot: true,
      });
      const rebound = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect(
        rebound?.records.flatMap((record) =>
          record.body._tag === "memory" ? [record.body.claim] : [],
        ),
      ).toEqual(["rebound claim"]);

      for (let index = 0; index < 33; index += 1) {
        yield* store.cacheSnapshot({
          accountId: account,
          sharedProjectId: projectId(`lru-project-${index}`),
        });
      }
      yield* sql`DELETE FROM shared_context_cache WHERE account_id = ${account} AND entity_key = ${memory(1, "rebound claim", "project-one").key}`;
      const evicted = yield* store.cacheSnapshot({
        accountId: account,
        sharedProjectId: projectId("project-one"),
      });
      expect(evicted?.records).toEqual([]);
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "reads a project lesson without scanning unrelated Topic sources on cold and warm turns [control:project-memory-cold]",
  () =>
    Effect.gen(function* () {
      const store = yield* SharedContextStore.SharedContextStore;
      const sql = yield* SqlClient.SqlClient;
      const unit = yield* capturedUnit;
      const account = unit.accountId;
      const binding = bindingId("binding-one");
      const project = {
        environmentId: environmentId("environment-one"),
        localProjectId: localProjectId("local-project"),
      };
      const sharedProjectId = unit.manifest.sharedProjectId;
      const workScope = {
        workScopeId: WorkScopeId.make("topic-one"),
        sharedProjectId,
        environmentId: project.environmentId,
        threadId: threadId("thread-one"),
        branch: "feature",
        label: "First topic",
      };
      const source: CachedEntity = {
        key: entityKey({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId }),
        changedAt: revision(1),
        entity: hydrated({
          _tag: "source",
          manifest: { ...unit.manifest, workScopeId: workScope.workScopeId, workScope },
          maskedText: unit.body.text,
        }),
      };
      const record = (recordId: string, body: unknown): CachedEntity => ({
        key: entityKey(ref({ _tag: "record", recordId })),
        changedAt: revision(1),
        entity: hydrated({
          _tag: "record",
          record: {
            recordId,
            revision: 1,
            changedAt: 1,
            author: { _tag: "user", accountId: account },
            body,
          },
        }),
      });
      const lesson = record("lesson", {
        _tag: "correction",
        scope: { _tag: "project", sharedProjectId },
        statement: "Keep one origin for remote browsers.",
        supersedes: null,
      });
      const link: CachedEntity = {
        key: entityKey({ _tag: "link", ...project }),
        changedAt: revision(1),
        entity: hydrated({
          _tag: "link",
          link: {
            ...project,
            sharedProjectId,
            generation: 1,
            state: "active",
            captureEnabled: false,
            captureChangedAt: 1,
          },
        }),
      };
      yield* store.writePartitions([
        {
          kind: "active",
          accountId: account,
          bindingId: binding,
          epoch: null,
          cursor: null,
          lastChangeId: null,
          mode: "snapshot-needed",
        },
      ]);
      const seed = (entities: ReadonlyArray<CachedEntity>) =>
        store.applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(1), revision: revision(1), changeId: changeId("first") },
          entities: [link, lesson, ...entities],
          mode: "current",
          replaceSnapshot: true,
        });
      yield* seed([controls, source]);
      yield* sql`WITH RECURSIVE ids(n) AS (
          VALUES(1) UNION ALL SELECT n + 1 FROM ids WHERE n < 24999
        )
        INSERT INTO shared_context_cache(account_id, entity_key, changed_at, entity_json)
        SELECT ${account}, json_array('source', 'history-' || n), 1,
          json_set(${JSON.stringify(source.entity)}, '$.manifest.sourceUnitId', 'history-' || n)
        FROM ids`;
      expect(
        yield* sql`SELECT COUNT(*) AS n FROM shared_context_cache
        WHERE account_id = ${account} AND json_extract(entity_json, '$._tag') = 'source'`,
      ).toEqual([{ n: 25_000 }]);
      const turn = {
        threadId: threadId("new-thread"),
        branch: "other",
        defaultBranch: "main",
        explicitWorkScope: null,
      };
      const queries: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      for (const phase of ["cold", "warm"]) {
        const view = yield* store.readFreshSnapshot({ ...project, turn }).pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) => {
            queries.push(statement.compile());
            return Effect.succeed(statement);
          }),
        );
        if (view.kind !== "view") throw new Error(`Expected ${phase} project view`);
        expect(view.cache.sources.length).toBe(0);
        expect(view.cache.records.map((item) => item.recordId)).toEqual(["lesson"]);
      }
      const plans = (yield* Effect.forEach(queries, ([query, values]) =>
        sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, values),
      )).flatMap((rows) => rows.map(({ detail }) => detail));
      const reads = plans.filter((detail) => detail.includes("shared_context_cache"));
      expect(reads.some((read) => read.includes("scope_thread_id=?"))).toBe(true);
      expect(reads.some((read) => read.includes("scope_branch=?"))).toBe(true);
      for (const read of reads) {
        expect(read).toMatch(
          /^SEARCH .*account_id=\? AND (entity_key[=<>]|scope_project_id=\? AND scope_)/,
        );
      }
      yield* sql`DELETE FROM shared_context_cache
        WHERE account_id = ${account} AND entity_key LIKE '["source","history-%'`;
      const fullReads = [
        { ...project, turn: { ...turn, threadId: workScope.threadId } },
        { ...project, turn: { ...turn, branch: workScope.branch, defaultBranch: undefined } },
        { ...project, turn: { ...turn, explicitWorkScope: workScope.workScopeId } },
        project,
      ];
      for (const request of fullReads) {
        const full = yield* store.readFreshSnapshot(request);
        if (full.kind !== "view") throw new Error("Expected full project view");
        expect(full.cache.sources.map((item) => item.maskedText)).toEqual([unit.body.text]);
      }
      const probe = yield* store.readFreshSnapshot({
        ...project,
        turn: {
          ...turn,
          branch: workScope.branch,
          defaultBranch: undefined,
          probeDefaultBranch: true,
        },
      });
      if (probe.kind !== "view") throw new Error("Expected a branch candidate");
      expect(probe.cache.sources.map((item) => item.manifest.sourceUnitId)).toEqual([]);
      expect(probe.branchCandidate).toBe(true);
      const defaultBranch = yield* store.readFreshSnapshot({
        ...project,
        turn: { ...turn, branch: workScope.branch, defaultBranch: workScope.branch },
      });
      if (defaultBranch.kind !== "view") throw new Error("Expected default branch view");
      expect(defaultBranch.cache.sources).toEqual([]);

      if (controls.entity._tag !== "controls") throw new Error("Expected account controls");
      const accountControls = controls.entity;
      const selected = (generation: number): CachedEntity => ({
        ...controls,
        entity: hydrated({
          ...accountControls,
          controls: {
            ...accountControls.controls,
            workScopeSelections: [
              {
                ...project,
                sharedProjectId,
                workScopeId: workScope.workScopeId,
                linkGeneration: generation,
                changedAt: 1,
              },
            ],
          },
        }),
      });
      yield* seed([selected(2), source]);
      const mismatched = yield* store.readFreshSnapshot({ ...project, turn });
      if (mismatched.kind !== "view") throw new Error("Expected a relinked project view");
      expect(mismatched.cache.sources).toEqual([]);
      const snapshot = record("snapshot", {
        _tag: "working-snapshot",
        workScope: { ...workScope, branch: turn.branch, threadId: null },
        summary: "A matching Topic",
        covers: [],
        gaps: [],
        acceptedPlan: null,
      });
      const unscoped = {
        ...source,
        entity: hydrated({ _tag: "source", manifest: unit.manifest, maskedText: unit.body.text }),
      };
      const legacy = {
        ...source,
        entity: hydrated({
          _tag: "source",
          manifest: { ...unit.manifest, workScopeId: workScope.workScopeId },
          maskedText: unit.body.text,
        }),
      };
      for (const entities of [
        [selected(1), source],
        [controls, source, snapshot],
        [controls, unscoped],
        [controls, legacy],
      ]) {
        yield* seed(entities);
        const full = yield* store.readFreshSnapshot({ ...project, turn });
        if (full.kind !== "view") throw new Error("Expected eligible history");
        expect(full.cache.sources.map((item) => item.maskedText)).toEqual([unit.body.text]);
      }
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "persists thread capture policies atomically across sync/snapshot/recovery and excludes rejected outbox items from retainedHistory [control:sco-s2-capture-sync-store] [control:sco-s2-localdelete-store]",
  () =>
    Effect.gen(function* () {
      const store = yield* SharedContextStore.SharedContextStore;
      const account = accountId("account-one");
      const binding = bindingId("binding-one");
      const envId = environmentId("environment-one");
      const targetThread = threadId("thread-one");
      const unit = yield* capturedUnit;

      yield* store.writePartitions([
        {
          kind: "active",
          accountId: account,
          bindingId: binding,
          epoch: null,
          cursor: null,
          lastChangeId: null,
          mode: "snapshot-needed",
        },
      ]);
      // Pre-S2 controls entity omitting threadCapturePolicies defaults cleanly to [].
      yield* store.applySyncPage({
        accountId: account,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(1), changeId: changeId("change-1") },
        entities: [controls],
        mode: "current",
        replaceSnapshot: true,
      });
      const initial = yield* store.cacheSnapshot({ accountId: account, sharedProjectId: null });
      expect(initial?.controlsChangedAt).toBe(1);
      expect(initial?.threadCapturePolicies).toEqual([]);

      // Policy-only sync update replaces threadCapturePolicies and updates controlsChangedAt atomically.
      const excludedPolicy = {
        environmentId: envId,
        threadId: targetThread,
        excluded: true,
        changedAt: revision(3),
        lastExcludedAt: revision(3),
      };
      yield* store.applySyncPage({
        accountId: account,
        bindingId: binding,
        through: { epoch: epoch(1), revision: revision(3), changeId: changeId("change-3") },
        entities: [
          {
            key: entityKey(ref({ _tag: "controls" })),
            changedAt: revision(3),
            entity: hydrated({
              _tag: "controls",
              controls: controls.entity._tag === "controls" ? controls.entity.controls : never(),
              threadCapturePolicies: [excludedPolicy],
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: false,
      });
      const excluded = yield* store.cacheSnapshot({ accountId: account, sharedProjectId: null });
      expect(excluded?.controlsChangedAt).toBe(3);
      expect(excluded?.threadCapturePolicies).toEqual([excludedPolicy]);

      // Atomic snapshot recovery from recovery-hold replaces old epoch policies cleanly.
      yield* store.writePartitions([{ kind: "held", accountId: account, reason: "recovery-hold" }]);
      const rejectedWithoutFlag = yield* store
        .applySyncPage({
          accountId: account,
          bindingId: binding,
          through: { epoch: epoch(2), revision: revision(2), changeId: changeId("epoch2-2") },
          entities: [controls],
          mode: "current",
          replaceSnapshot: true,
        })
        .pipe(Effect.flip);
      expect(rejectedWithoutFlag._tag).toBe("SharedContextStoreError");

      yield* store.applySyncPage({
        accountId: account,
        bindingId: binding,
        through: { epoch: epoch(2), revision: revision(2), changeId: changeId("epoch2-2") },
        entities: [
          {
            key: entityKey(ref({ _tag: "controls" })),
            changedAt: revision(2),
            entity: hydrated({
              _tag: "controls",
              controls: controls.entity._tag === "controls" ? controls.entity.controls : never(),
            }),
          },
        ],
        mode: "current",
        replaceSnapshot: true,
        releaseRecoveryHold: true,
      });
      const recovered = yield* store.cacheSnapshot({ accountId: account, sharedProjectId: null });
      expect(recovered?.partition).toEqual({
        kind: "active",
        accountId: account,
        bindingId: binding,
        epoch: 2,
        cursor: 2,
        lastChangeId: "epoch2-2",
        mode: "current",
      });
      expect(recovered?.controlsChangedAt).toBe(2);
      expect(recovered?.threadCapturePolicies).toEqual([]);

      // retainedHistory includes pending/held/published outbox items and excludes settled rejected items; dropped fences also reject late pre-fence captures on commitCapture.
      const captureOrigin = unit.manifest.origin;
      if (captureOrigin._tag !== "capture") never();
      const retainedOrigin = { ...captureOrigin, threadId: ThreadId.make("thread-retained") };
      const pendingUnit = {
        ...unit,
        manifest: sourceManifest({
          ...unit.manifest,
          sourceUnitId: "source-pending",
          origin: retainedOrigin,
        }),
      };
      const heldUnit = {
        ...unit,
        manifest: sourceManifest({
          ...unit.manifest,
          sourceUnitId: "source-held",
          origin: retainedOrigin,
        }),
      };
      const rejectedUnit = {
        ...unit,
        manifest: sourceManifest({
          ...unit.manifest,
          sourceUnitId: "source-rejected",
          origin: retainedOrigin,
        }),
      };
      const lateFencedUnit = {
        ...unit,
        manifest: sourceManifest({ ...unit.manifest, sourceUnitId: "source-late-fenced" }),
      };
      yield* store.commitCapture({
        throughSequence: 3,
        units: [pendingUnit, heldUnit, rejectedUnit, lateFencedUnit],
        gaps: [],
      });
      yield* store.settleUploads({
        accountId: account,
        results: [
          { itemId: "source-held", result: { _tag: "held", reason: "capacity" } },
          {
            itemId: "source-rejected",
            result: { _tag: "rejected", reason: "capture-disabled-after-capture" },
          },
        ],
      });
      const retained = yield* store.retainedHistory({ accountId: account });
      expect(retained.sources.map((source) => source.sourceUnitId).toSorted()).toEqual([
        "source-held",
        "source-pending",
      ]);
    }).pipe(
      Effect.provide(
        SharedContextStore.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "enforces CAS authority on storeHydratedBody across tombstone, suppression, link-generation, restore epoch, and account switches without advancing cursor [control:sco-s3-hydrate-authority]",
  () =>
    Effect.gen(function* () {
      const accountA = accountId("account-a");
      const accountB = accountId("account-b");
      const bindingA = bindingId("binding-a");
      const bindingB = bindingId("binding-b");
      const envId = environmentId("environment-one");
      const localProj = localProjectId("local-project");
      const sharedProj1 = projectId("project-one");
      const sharedProj2 = projectId("project-two");
      const unit = yield* capturedUnit;
      const missingSource = {
        key: entityKey(ref({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId })),
        changedAt: revision(2),
        entity: hydrated({ _tag: "source", manifest: unit.manifest, maskedText: null }),
      };
      const linkAt = (
        sharedProjectId: SharedProjectId,
        generation: number,
        state: "active" | "unlinked",
        at: number,
      ): CachedEntity => ({
        key: entityKey(ref({ _tag: "link", environmentId: envId, localProjectId: localProj })),
        changedAt: revision(at),
        entity: hydrated({
          _tag: "link",
          link: {
            environmentId: envId,
            localProjectId: localProj,
            sharedProjectId,
            generation,
            state,
            captureEnabled: true,
            captureChangedAt: at,
          },
        }),
      });
      const witness: SharedContextStore.BodyFetchWitness = {
        bindingId: bindingA,
        accountId: accountA,
        epoch: epoch(1),
        sourceUnitId: unit.manifest.sourceUnitId,
        changedAt: revision(2),
        contentDigest: unit.manifest.contentDigest,
        byteLength: unit.manifest.byteLength,
        link: {
          environmentId: envId,
          localProjectId: localProj,
          sharedProjectId: sharedProj1,
          generation: linkGeneration(1),
        },
      };
      const validReply = {
        witness,
        responseEpoch: epoch(1),
        changedAt: revision(2),
        entity: hydrated({ _tag: "source", manifest: unit.manifest, maskedText: unit.body.text }),
      };

      const runScenario = (
        mutateBeforeRelease: (
          store: SharedContextStore.SharedContextStore["Service"],
        ) => Effect.Effect<void, SharedContextStoreError>,
      ) =>
        Effect.gen(function* () {
          const store = yield* SharedContextStore.SharedContextStore;
          yield* store.writePartitions([
            {
              kind: "active",
              accountId: accountA,
              bindingId: bindingA,
              epoch: null,
              cursor: null,
              lastChangeId: null,
              mode: "snapshot-needed",
            },
          ]);
          yield* store.applySyncPage({
            accountId: accountA,
            bindingId: bindingA,
            through: { epoch: epoch(1), revision: revision(2), changeId: changeId("c-2") },
            entities: [controls, linkAt(sharedProj1, 1, "active", 2), missingSource],
            mode: "current",
            replaceSnapshot: true,
          });
          // Prime scoped LRU so any successful store must invalidate it via bodyEpoch.
          const primed = yield* store.cacheSnapshot({
            accountId: accountA,
            sharedProjectId: sharedProj1,
          });
          expect(primed?.sources[0]?.maskedText).toBeNull();
          yield* mutateBeforeRelease(store);
          const beforePartitions = yield* store.readPartitions;
          const verdict = yield* store.storeHydratedBody(validReply);
          const afterPartitions = yield* store.readPartitions;
          expect(afterPartitions).toEqual(beforePartitions);
          const snapA = yield* store.cacheSnapshot({
            accountId: accountA,
            sharedProjectId: sharedProj1,
          });
          const snapB = yield* store.cacheSnapshot({
            accountId: accountB,
            sharedProjectId: sharedProj1,
          });
          return { verdict, snapA, snapB };
        }).pipe(
          Effect.provide(
            SharedContextStore.layer.pipe(
              Layer.provideMerge(Sqlite.layerMemory),
              Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        );

      // 1. Tombstone committed while fetch was in flight.
      const tombstoned = yield* runScenario((store) =>
        store.applySyncPage({
          accountId: accountA,
          bindingId: bindingA,
          through: { epoch: epoch(1), revision: revision(3), changeId: changeId("c-3") },
          entities: [
            {
              key: entityKey(ref({ _tag: "source", sourceUnitId: unit.manifest.sourceUnitId })),
              changedAt: revision(3),
              entity: hydrated({
                _tag: "tombstone",
                ref: { _tag: "source", sourceUnitId: unit.manifest.sourceUnitId },
                changedAt: 3,
              }),
            },
          ],
          mode: "current",
          replaceSnapshot: false,
        }),
      );
      expect(tombstoned.verdict).toEqual({ kind: "discard", reason: "tombstone" });
      expect(tombstoned.snapA?.sources).toEqual([]);

      // 2. Active suppression committed while fetch was in flight.
      const suppressed = yield* runScenario((store) =>
        store.applySyncPage({
          accountId: accountA,
          bindingId: bindingA,
          through: { epoch: epoch(1), revision: revision(3), changeId: changeId("c-3") },
          entities: [
            {
              key: entityKey(ref({ _tag: "suppression", suppressionId: "sup-1" })),
              changedAt: revision(3),
              entity: hydrated({
                _tag: "suppression",
                suppression: {
                  suppressionId: "sup-1",
                  record: { recordId: "rec-1", revision: 1 },
                  units: [{ sourceUnitId: unit.manifest.sourceUnitId }],
                  claimFingerprint: "a".repeat(64),
                  state: "active",
                  changedAt: 3,
                },
              }),
            },
          ],
          mode: "current",
          replaceSnapshot: false,
        }),
      );
      expect(suppressed.verdict).toEqual({ kind: "discard", reason: "suppressed" });
      expect(suppressed.snapA?.sources[0]?.maskedText).toBeNull();

      // 3. Unlink committed while fetch was in flight.
      const unlinked = yield* runScenario((store) =>
        store.applySyncPage({
          accountId: accountA,
          bindingId: bindingA,
          through: { epoch: epoch(1), revision: revision(3), changeId: changeId("c-3") },
          entities: [linkAt(sharedProj1, 1, "unlinked", 3)],
          mode: "current",
          replaceSnapshot: false,
        }),
      );
      expect(unlinked.verdict).toEqual({ kind: "discard", reason: "link-changed" });
      expect(unlinked.snapA?.sources[0]?.maskedText).toBeNull();

      // 4. Relink to another shared project while fetch was in flight.
      const relinkedOther = yield* runScenario((store) =>
        store.applySyncPage({
          accountId: accountA,
          bindingId: bindingA,
          through: { epoch: epoch(1), revision: revision(3), changeId: changeId("c-3") },
          entities: [linkAt(sharedProj2, 2, "active", 3)],
          mode: "current",
          replaceSnapshot: false,
        }),
      );
      expect(relinkedOther.verdict).toEqual({ kind: "discard", reason: "link-changed" });
      expect(relinkedOther.snapA?.sources[0]?.maskedText).toBeNull();

      // 5. Same-row link-generation bump (source row itself untouched).
      const relinkedSameRow = yield* runScenario((store) =>
        store.applySyncPage({
          accountId: accountA,
          bindingId: bindingA,
          through: { epoch: epoch(1), revision: revision(3), changeId: changeId("c-3") },
          entities: [linkAt(sharedProj1, 2, "active", 3)],
          mode: "current",
          replaceSnapshot: false,
        }),
      );
      expect(relinkedSameRow.verdict).toEqual({ kind: "discard", reason: "link-changed" });
      expect(relinkedSameRow.snapA?.sources[0]?.maskedText).toBeNull();

      // 6. Restore changing sync epoch (1 -> 2) with the same source row.
      const restored = yield* runScenario((store) =>
        Effect.gen(function* () {
          yield* store.writePartitions([
            {
              kind: "active",
              accountId: accountA,
              bindingId: bindingA,
              epoch: null,
              cursor: null,
              lastChangeId: null,
              mode: "snapshot-needed",
            },
          ]);
          yield* store.applySyncPage({
            accountId: accountA,
            bindingId: bindingA,
            through: { epoch: epoch(2), revision: revision(2), changeId: changeId("e2-2") },
            entities: [controls, linkAt(sharedProj1, 1, "active", 2), missingSource],
            mode: "current",
            replaceSnapshot: true,
          });
        }),
      );
      expect(restored.verdict).toEqual({ kind: "discard", reason: "epoch-changed" });
      expect(restored.snapA?.sources[0]?.maskedText).toBeNull();

      // 7. Same sourceUnitId active in another account (account switch while fetch in flight).
      const switchedAccount = yield* runScenario((store) =>
        Effect.gen(function* () {
          yield* store.writePartitions([
            { kind: "held", accountId: accountA, reason: "account-switched" },
            {
              kind: "active",
              accountId: accountB,
              bindingId: bindingB,
              epoch: null,
              cursor: null,
              lastChangeId: null,
              mode: "snapshot-needed",
            },
          ]);
          yield* store.applySyncPage({
            accountId: accountB,
            bindingId: bindingB,
            through: { epoch: epoch(1), revision: revision(2), changeId: changeId("b-2") },
            entities: [controls, linkAt(sharedProj1, 1, "active", 2), missingSource],
            mode: "current",
            replaceSnapshot: true,
          });
        }),
      );
      expect(switchedAccount.verdict).toEqual({ kind: "discard", reason: "account-changed" });
      expect(switchedAccount.snapB?.sources[0]?.maskedText).toBeNull();

      // 8. Partition enters reconciling (delivery held) while fetch was in flight.
      const heldPartition = yield* runScenario((store) =>
        store.writePartitions([
          {
            kind: "active",
            accountId: accountA,
            bindingId: bindingA,
            epoch: epoch(1),
            cursor: revision(2),
            lastChangeId: changeId("c-2"),
            mode: "reconciling",
          },
        ]),
      );
      expect(heldPartition.verdict).toEqual({ kind: "discard", reason: "partition-held" });
      expect(heldPartition.snapA?.sources[0]?.maskedText).toBeNull();

      // 9. Newer observed relay head recorded while fetch was in flight.
      const headAhead = yield* runScenario((store) =>
        store.recordObservedHead({
          accountId: accountA,
          observed: {
            bindingId: bindingA,
            epoch: epoch(1),
            head: revision(3),
          },
        }),
      );
      expect(headAhead.verdict).toEqual({ kind: "discard", reason: "head-ahead" });
      expect(headAhead.snapA?.sources[0]?.maskedText).toBeNull();

      // 10. Positive control: matching authority stores verified text and refreshes LRU without advancing cursor.
      const stored = yield* runScenario(() => Effect.void);
      expect(stored.verdict).toEqual({ kind: "store", maskedText: unit.body.text });
      expect(stored.snapA?.sources[0]?.maskedText).toBe(unit.body.text);
      expect(stored.snapA?.partition).toEqual({
        kind: "active",
        accountId: accountA,
        bindingId: bindingA,
        epoch: 1,
        cursor: 2,
        lastChangeId: "c-2",
        mode: "current",
      });

      // Pure checkFetchedBody rejects unrelated source IDs directly.
      expect(
        SharedContextStore.checkFetchedBody({
          requested: witness,
          current: witness,
          answer: {
            kind: "body",
            sourceUnitId: sourceUnitId("other-source"),
            changedAt: revision(2),
            responseEpoch: epoch(1),
            maskedText: unit.body.text,
            bodyDigest: unit.manifest.contentDigest,
            bodyByteLength: unit.manifest.byteLength,
          },
        }),
      ).toEqual({ kind: "discard", reason: "other-source" });
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

function never(): never {
  throw new Error("Expected controls fixture");
}
