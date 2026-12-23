import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Sc from "@cocode/contracts/sharedContext";
import * as Authority from "@cocode/shared/sharedContext/authority";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import * as RelayDb from "../db.ts";
import type { PersistenceFailure } from "./recordFacts.ts";
import * as Tables from "./schema.ts";

const Sources = Tables.relayScSources;
const Suppressions = Tables.relayScSuppressions;
const ProjectLinks = Tables.relayScProjectLinks;

const COPY_WALK_LEVELS = 2;
const COPY_WALK_KEYS = 96;
const COPY_REFS_PER_SOURCE = 32;

const FactManifest = Sc.SourceUnitManifest.mapFields(Struct.omit(["chunks", "masking"]));

const BoundedCopies = Schema.Struct({
  sourceUnitId: Sc.SourceUnitId,
  copiedSources: Schema.Array(Sc.EvidenceRef),
  copiedFrom: Schema.Array(Sc.RecordRef),
  hasCopiesPastBound: Schema.Boolean,
});

const FactSource = Schema.Struct({
  ...BoundedCopies.fields,
  state: Schema.Literals(["staging", "published", "deleted"]),
  publishedAt: Schema.NullOr(Sc.AccountRevision),
  manifest: FactManifest.mapFields(Struct.omit(["copiedSources", "copiedFrom"])),
});

interface StoredFact {
  readonly state: typeof FactSource.Type.state;
  readonly publishedAt: number | null;
  readonly manifest: typeof FactManifest.Type;
}

const decodeFactSources = Schema.decodeUnknownEffect(Schema.Array(FactSource));
const decodeBoundedCopies = Schema.decodeUnknownEffect(Schema.Array(BoundedCopies));
const decodeSuppressedKeys = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("unit"), id: Sc.SourceUnitId }),
      Schema.Struct({ kind: Schema.Literal("record"), id: Sc.RecordId }),
      Schema.Struct({ kind: Schema.Literal("claim"), id: Sc.ContentDigest }),
    ]),
  ),
);
const decodeLinkedProjects = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ sharedProjectId: Sc.SharedProjectId, writable: Schema.Boolean })),
);
const decodeEvidenceFact = Schema.decodeEffect(Authority.EvidenceFact);

type CopyLinks = Pick<Sc.SourceUnitManifest, "sourceUnitId" | "copiedSources" | "copiedFrom">;
type CopyLink = typeof BoundedCopies.Type;

const unreadAncestry = (
  root: CopyLink,
  links: ReadonlyMap<Sc.SourceUnitId, CopyLink>,
  requested: ReadonlySet<Sc.SourceUnitId>,
) => {
  const unread: Sc.SourceUnitId[] = [];
  const seen = new Set([root.sourceUnitId]);
  let level: ReadonlyArray<CopyLink> = [root];
  for (let depth = 1; depth <= COPY_WALK_LEVELS; depth += 1) {
    const next: CopyLink[] = [];
    for (const link of level) {
      if (link.hasCopiesPastBound) continue;
      for (const { sourceUnitId } of link.copiedSources) {
        if (seen.has(sourceUnitId)) continue;
        seen.add(sourceUnitId);
        const read = links.get(sourceUnitId);
        if (read !== undefined) next.push(read);
        else if (!requested.has(sourceUnitId)) unread.push(sourceUnitId);
      }
    }
    level = next;
  }
  return unread;
};

interface CopyTurn {
  readonly root: Sc.SourceUnitId;
  readonly unread: ReadonlyArray<Sc.SourceUnitId>;
  readonly limit: number;
}

const takeInTurns = (turns: ReadonlyArray<CopyTurn>, keys: number) => {
  const picked = new Set<Sc.SourceUnitId>();
  const taken = new Map<Sc.SourceUnitId, number>();
  let open = turns;
  while (open.length > 0) {
    open = open.filter((turn) => {
      const used = taken.get(turn.root) ?? 0;
      const id =
        used < turn.limit && picked.size < keys
          ? turn.unread.find((unread) => !picked.has(unread))
          : undefined;
      if (id === undefined) return false;
      picked.add(id);
      taken.set(turn.root, used + 1);
      return true;
    });
  }
  return { picked, taken };
};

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

export interface FactRequest {
  readonly sourceUnitIds: ReadonlySet<string>;
  readonly covers: ReadonlyArray<Sc.SourceRevisionRef>;
  readonly environmentId: EnvironmentId;
  readonly targetProjects: ReadonlySet<Sc.SharedProjectId>;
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
    sql`${Sources.rangeFirst} <= ${String(cover.throughUnit)}::bigint`,
    sql`${Sources.rangeLast} <= ${String(cover.throughUnit)}::bigint`,
  );

const copyList = (field: "copiedSources" | "copiedFrom") =>
  sql`coalesce(${Sources.manifest} -> ${field}::text, '[]'::jsonb)`;
const firstCopies = (field: "copiedSources" | "copiedFrom") =>
  sql`jsonb_path_query_array(${copyList(field)}, ${`$[0 to ${COPY_REFS_PER_SOURCE - 1}]`}::jsonpath)`;
const requestedIds = (ids: ReadonlySet<string>) =>
  sql`jsonb_array_elements_text(${JSON.stringify([...ids])}::jsonb) AS requested(id)`;
const boundedCopyColumns = {
  sourceUnitId: Sources.sourceUnitId,
  copiedSources: firstCopies("copiedSources"),
  copiedFrom: firstCopies("copiedFrom"),
  hasCopiesPastBound: sql`jsonb_array_length(${copyList("copiedSources")}) > ${COPY_REFS_PER_SOURCE} OR jsonb_array_length(${copyList("copiedFrom")}) > ${COPY_REFS_PER_SOURCE}`,
};

export const make = Effect.fn("EvidenceFacts.make")(function* (failed: PersistenceFailure) {
  const db = yield* RelayDb.RelayDb;
  const readSources = Effect.fn("relay.shared_context.evidence_sources")(function* (
    accountId: Sc.AccountId,
    matching: ReadonlyArray<SQL | undefined>,
  ) {
    if (matching.length === 0) return [];
    const rows = yield* db
      .select({
        ...boundedCopyColumns,
        state: Sources.state,
        publishedAt: Sources.publishedAt,
        manifest: sql`${Sources.manifest} - 'chunks' - 'masking' - 'copiedSources' - 'copiedFrom'`,
      })
      .from(Sources)
      .where(and(eq(Sources.accountId, accountId), or(...matching)))
      .orderBy(Sources.sourceUnitId)
      .pipe(Effect.mapError(failed("read-evidence-sources")));
    return yield* decodeFactSources(rows).pipe(Effect.mapError(failed("parse-evidence-sources")));
  });
  const readCopies = Effect.fn("relay.shared_context.evidence_copies")(function* (
    accountId: Sc.AccountId,
    ids: ReadonlyArray<Sc.SourceUnitId>,
  ) {
    if (ids.length === 0) return [];
    const rows = yield* db
      .select(boundedCopyColumns)
      .from(Sources)
      .where(and(eq(Sources.accountId, accountId), inArray(Sources.sourceUnitId, [...ids])))
      .orderBy(Sources.sourceUnitId)
      .pipe(Effect.mapError(failed("read-evidence-copies")));
    return yield* decodeBoundedCopies(rows).pipe(Effect.mapError(failed("parse-evidence-copies")));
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
        .from(requestedIds(ids))
        .where(
          sql`EXISTS (SELECT 1 FROM ${Suppressions} WHERE ${Suppressions.accountId} = ${accountId} AND ${Suppressions.state} = 'active' AND ${names(sql`requested.id`)})`,
        );
    const rows = yield* suppressed(
      "unit",
      keys.units,
      (id) =>
        sql`sc_account_json_keys(${Suppressions.accountId}, ${Suppressions.unitIds}, NULL) && ARRAY[${accountId} || chr(31) || ${id}]`,
    )
      .unionAll(suppressed("record", keys.records, (id) => eq(Suppressions.recordId, id)))
      .unionAll(suppressed("claim", keys.claims, (id) => eq(Suppressions.claimFingerprint, id)))
      .pipe(Effect.mapError(failed("read-evidence-suppressions")));
    return yield* decodeSuppressedKeys(rows).pipe(
      Effect.mapError(failed("parse-evidence-suppressions")),
    );
  });
  const readLinkedProjects = Effect.fn("relay.shared_context.evidence_project_links")(function* (
    accountId: Sc.AccountId,
    environmentId: EnvironmentId,
    projects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    if (projects.size === 0) return [];
    const activeLink = sql`${ProjectLinks.accountId} = ${accountId} AND ${ProjectLinks.sharedProjectId} = requested.id AND ${ProjectLinks.state} = 'active'`;
    const rows = yield* db
      .select({
        sharedProjectId: sql<string>`requested.id`.as("shared_project_id"),
        writable:
          sql<boolean>`EXISTS (SELECT 1 FROM ${ProjectLinks} WHERE ${activeLink} AND ${ProjectLinks.environmentId} = ${environmentId})`.as(
            "writable",
          ),
      })
      .from(requestedIds(projects))
      .where(sql`EXISTS (SELECT 1 FROM ${ProjectLinks} WHERE ${activeLink})`)
      .pipe(Effect.mapError(failed("read-evidence-project-links")));
    return yield* decodeLinkedProjects(rows).pipe(
      Effect.mapError(failed("parse-evidence-project-links")),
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
      const projectLinks = yield* readLinkedProjects(
        accountId,
        request.environmentId,
        new Set([
          ...request.targetProjects,
          ...sources.map((source) => source.manifest.sharedProjectId),
        ]),
      );
      const links = new Map<Sc.SourceUnitId, CopyLink>(
        sources.map((source) => [source.sourceUnitId, source]),
      );
      const requested = new Set(links.keys());
      const roots = sources.filter((source) => unreadAncestry(source, links, requested).length > 0);
      const share = Math.floor(COPY_WALK_KEYS / Math.max(roots.length, 1));
      const charged = new Map<Sc.SourceUnitId, number>();
      let keysLeft = COPY_WALK_KEYS;
      for (const limit of [share, COPY_WALK_KEYS]) {
        for (let level = 1; level <= COPY_WALK_LEVELS; level += 1) {
          const { picked, taken } = takeInTurns(
            roots.map((root) => ({
              root: root.sourceUnitId,
              unread: unreadAncestry(root, links, requested),
              limit: limit - (charged.get(root.sourceUnitId) ?? 0),
            })),
            keysLeft,
          );
          if (picked.size === 0) break;
          keysLeft -= picked.size;
          for (const [root, count] of taken) charged.set(root, (charged.get(root) ?? 0) + count);
          for (const id of picked) requested.add(id);
          for (const copy of yield* readCopies(accountId, [...picked]))
            links.set(copy.sourceUnitId, copy);
        }
      }
      const linked = [...links.values()];
      const unreadCopies = new Set(
        linked
          .flatMap((link) => (link.hasCopiesPastBound ? [] : link.copiedSources))
          .map((ref) => ref.sourceUnitId)
          .filter((id) => !requested.has(id)),
      );
      const keys = yield* readSuppressedKeys(accountId, {
        units: requested,
        records: new Set(
          linked.flatMap((link) =>
            link.hasCopiesPastBound ? [] : link.copiedFrom.map((ref) => ref.recordId),
          ),
        ),
        claims: request.claimFingerprints,
      });
      const records = new Set(keys.flatMap((key) => (key.kind === "record" ? [key.id] : [])));
      const suppressed: Suppressed = {
        records,
        units: sourceCopyClosure(
          linked,
          new Set([
            ...keys.flatMap((key) => (key.kind === "unit" ? [key.id] : [])),
            ...unreadCopies,
            ...linked.flatMap((link) => (link.hasCopiesPastBound ? [link.sourceUnitId] : [])),
          ]),
          records,
        ),
      };
      const linkedProjects = new Set(projectLinks.map((link) => link.sharedProjectId));
      const facts = new Map<Sc.SourceUnitId, Authority.EvidenceFact>();
      for (const source of sources) {
        const fact = yield* evidenceFact(
          {
            state: source.state,
            publishedAt: source.publishedAt,
            manifest: {
              ...source.manifest,
              copiedSources: source.copiedSources,
              copiedFrom: source.copiedFrom,
            },
          },
          suppressed,
          linkedProjects,
        ).pipe(Effect.mapError(failed("parse-source-fact")));
        facts.set(fact.sourceUnitId, fact);
      }
      return {
        sources,
        facts,
        writableProjects: new Set(
          projectLinks.flatMap((link) => (link.writable ? [link.sharedProjectId] : [])),
        ),
        suppressedFingerprints: new Set(
          keys.flatMap((key) => (key.kind === "claim" ? [key.id] : [])),
        ),
      };
    }),
  };
});
