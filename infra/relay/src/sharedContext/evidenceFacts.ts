import * as Sc from "@cocode/contracts/sharedContext";
import * as Authority from "@cocode/shared/sharedContext/authority";
import { and, eq, inArray, lte, or, type SQL, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import * as RelayDb from "../db.ts";
import type { PersistenceFailure } from "./recordFacts.ts";
import * as Tables from "./schema.ts";

const Sources = Tables.relayScSources;
const Suppressions = Tables.relayScSuppressions;

const FactManifest = Sc.SourceUnitManifest.mapFields(Struct.omit(["chunks", "masking"]));

const FactSource = Schema.Struct({
  sourceUnitId: Sc.SourceUnitId,
  state: Schema.Literals(["staging", "published", "deleted"]),
  publishedAt: Schema.NullOr(Sc.AccountRevision),
  manifest: FactManifest,
});

interface StoredFact {
  readonly state: typeof FactSource.Type.state;
  readonly publishedAt: number | null;
  readonly manifest: typeof FactManifest.Type;
}

const decodeFactSources = Schema.decodeUnknownEffect(Schema.Array(FactSource));
const decodeSuppressedKeys = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("unit"), id: Sc.SourceUnitId }),
      Schema.Struct({ kind: Schema.Literal("record"), id: Sc.RecordId }),
      Schema.Struct({ kind: Schema.Literal("claim"), id: Sc.ContentDigest }),
    ]),
  ),
);
const decodeEvidenceFact = Schema.decodeEffect(Authority.EvidenceFact);

type CopyLinks = Pick<Sc.SourceUnitManifest, "sourceUnitId" | "copiedSources" | "copiedFrom">;

export const sourceCopyClosure = (
  manifests: ReadonlyArray<CopyLinks>,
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

export interface Suppressed {
  readonly units: ReadonlySet<Sc.SourceUnitId>;
  readonly records: ReadonlySet<Sc.RecordId>;
}

export const evidenceFact = (
  source: StoredFact,
  suppressed: Suppressed,
  linkedProjects: ReadonlySet<Sc.SharedProjectId>,
) => {
  const manifest = source.manifest;
  const eligibility: Authority.EvidenceEligibility =
    source.state === "deleted"
      ? "deleted"
      : source.state !== "published" || source.publishedAt === null
        ? "unpublished"
        : suppressed.units.has(manifest.sourceUnitId) ||
            manifest.copiedFrom?.some((ref) => suppressed.records.has(ref.recordId))
          ? "suppressed"
          : !linkedProjects.has(manifest.sharedProjectId)
            ? "unselected-history"
            : "eligible";
  return decodeEvidenceFact({
    ...manifest,
    sourceClass: (manifest.copiedSources?.length ?? 0) > 0 ? "echo" : manifest.sourceClass,
    publishedAt: source.publishedAt ?? 0,
    eligibility,
  });
};

const COPY_WALK_LEVELS = 2;

export interface FactRequest {
  readonly sourceUnitIds: ReadonlySet<string>;
  readonly covers: ReadonlyArray<Sc.SourceRevisionRef>;
  readonly linkedProjects: ReadonlySet<Sc.SharedProjectId>;
  readonly claimFingerprints: ReadonlySet<Sc.ContentDigest>;
}

interface SuppressionKeys {
  readonly units: ReadonlySet<Sc.SourceUnitId>;
  readonly records: ReadonlySet<Sc.RecordId>;
  readonly claims: ReadonlySet<Sc.ContentDigest>;
}

const coveredPrefix = (cover: Sc.SourceRevisionRef) =>
  and(
    eq(Sources.streamKey, cover.streamKey),
    lte(Sources.rangeFirst, cover.throughUnit),
    lte(Sources.rangeLast, cover.throughUnit),
  );

export const make = Effect.fn("EvidenceFacts.make")(function* (failed: PersistenceFailure) {
  const db = yield* RelayDb.RelayDb;
  const readSources = Effect.fn("relay.shared_context.evidence_sources")(function* (
    accountId: Sc.AccountId,
    matching: ReadonlyArray<SQL | undefined>,
  ) {
    if (matching.length === 0) return [];
    const rows = yield* db
      .select({
        sourceUnitId: Sources.sourceUnitId,
        state: Sources.state,
        publishedAt: Sources.publishedAt,
        manifest: sql`${Sources.manifest} - 'chunks' - 'masking'`,
      })
      .from(Sources)
      .where(and(eq(Sources.accountId, accountId), or(...matching)))
      .orderBy(Sources.sourceUnitId)
      .pipe(Effect.mapError(failed("read-evidence-sources")));
    return yield* decodeFactSources(rows).pipe(Effect.mapError(failed("parse-evidence-sources")));
  });
  const readSuppressedKeys = Effect.fn("relay.shared_context.evidence_suppressions")(function* (
    accountId: Sc.AccountId,
    keys: SuppressionKeys,
  ) {
    if (keys.units.size + keys.records.size + keys.claims.size === 0) return [];
    const suppressed = (kind: string, ids: ReadonlySet<string>, names: (id: SQL) => SQL) =>
      db
        .select({
          kind: sql<string>`${kind}::text`.as("kind"),
          id: sql<string>`requested.id`.as("id"),
        })
        .from(sql`jsonb_array_elements_text(${JSON.stringify([...ids])}::jsonb) AS requested(id)`)
        .where(
          sql`EXISTS (SELECT 1 FROM ${Suppressions} WHERE ${Suppressions.accountId} = ${accountId} AND ${Suppressions.state} = 'active' AND ${names(sql`requested.id`)})`,
        );
    const rows = yield* suppressed(
      "unit",
      keys.units,
      (id) => sql`${Suppressions.unitIds} @> jsonb_build_array(${id})`,
    )
      .unionAll(suppressed("record", keys.records, (id) => eq(Suppressions.recordId, id)))
      .unionAll(suppressed("claim", keys.claims, (id) => eq(Suppressions.claimFingerprint, id)))
      .pipe(Effect.mapError(failed("read-evidence-suppressions")));
    return yield* decodeSuppressedKeys(rows).pipe(
      Effect.mapError(failed("parse-evidence-suppressions")),
    );
  });
  const byIds = (ids: ReadonlyArray<string>) =>
    ids.length === 0 ? [] : [inArray(Sources.sourceUnitId, [...ids])];
  return {
    read: Effect.fn("relay.shared_context.evidence_facts")(function* (
      accountId: Sc.AccountId,
      request: FactRequest,
    ) {
      const sources = yield* readSources(accountId, [
        ...byIds([...request.sourceUnitIds]),
        ...request.covers.map(coveredPrefix),
      ]);
      const links = new Map<Sc.SourceUnitId, CopyLinks>(
        sources.map((source) => [source.sourceUnitId, source.manifest]),
      );
      const requested = new Set(links.keys());
      const unread = () => [
        ...new Set(
          [...links.values()]
            .flatMap((manifest) => manifest.copiedSources ?? [])
            .map((ref) => ref.sourceUnitId)
            .filter((id) => !requested.has(id)),
        ),
      ];
      let unreadCopies = unread();
      for (let level = 1; level <= COPY_WALK_LEVELS && unreadCopies.length > 0; level += 1) {
        for (const id of unreadCopies) requested.add(id);
        for (const copy of yield* readSources(accountId, byIds(unreadCopies)))
          links.set(copy.sourceUnitId, copy.manifest);
        unreadCopies = unread();
      }
      const manifests = [...links.values()];
      const linkedUnits = new Set(
        manifests.flatMap((manifest) => [
          manifest.sourceUnitId,
          ...(manifest.copiedSources ?? []).map((ref) => ref.sourceUnitId),
        ]),
      );
      const copiedRecords = new Set(
        manifests.flatMap((manifest) => (manifest.copiedFrom ?? []).map((ref) => ref.recordId)),
      );
      const keys = yield* readSuppressedKeys(accountId, {
        units: linkedUnits,
        records: copiedRecords,
        claims: request.claimFingerprints,
      });
      const records = new Set(keys.flatMap((key) => (key.kind === "record" ? [key.id] : [])));
      const suppressed: Suppressed = {
        records,
        units: sourceCopyClosure(
          manifests,
          new Set([
            ...keys.flatMap((key) => (key.kind === "unit" ? [key.id] : [])),
            ...unreadCopies,
          ]),
          records,
        ),
      };
      const facts = new Map<Sc.SourceUnitId, Authority.EvidenceFact>();
      for (const source of sources) {
        const fact = yield* evidenceFact(source, suppressed, request.linkedProjects).pipe(
          Effect.mapError(failed("parse-source-fact")),
        );
        facts.set(fact.sourceUnitId, fact);
      }
      return {
        sources,
        facts,
        suppressedFingerprints: new Set(
          keys.flatMap((key) => (key.kind === "claim" ? [key.id] : [])),
        ),
      };
    }),
  };
});
