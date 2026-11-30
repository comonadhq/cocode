# 0023. Shared context SQL keyset cursors match JavaScript UTF-16 order

Status: Accepted
Date: 2026-11-30
Supersedes: none
Amends: none

## Context

`snapshot` previously loaded every entity row of an account, sorted references in JavaScript with `stableStringify`, and sliced one page of 100 references.
`workScopes` also scanned every working snapshot and captured source row in the account to sort Topic IDs in JavaScript UTF-16 order.

Postgres `text` B-tree order follows UTF-8 byte or locale collation.
That order disagrees with JavaScript UTF-16 order on supplementary Unicode characters above `U+FFFF` and JSON-escaped characters.
Also, Postgres B-tree index entries have a strict byte limit.
Topic IDs longer than 512 UTF-8 bytes must not fail inserts or fall out of cursor order.

## Decisions

### D1. Immutable SQL UTF-16 bytea keys make snapshot and Topic indexes match JavaScript order

The additive migration `20261130120000_shared_context_bounded_reads` defines four `IMMUTABLE STRICT PARALLEL SAFE` SQL functions: `sc_code_unit_key`, `sc_utf16_key`, `sc_json_id_key` and `sc_text_digest`.
`sc_utf16_key` encodes each UTF-16 code unit into order-preserving `bytea` bytes, with supplementary code points split into surrogate pairs.
Postgres `bytea` comparison then equals JavaScript `<` comparison for all BMP and supplementary strings.
`sc_json_id_key(value)` computes `sc_utf16_key(to_json(value)::text)` and matches `utf16Key(JSON.stringify(value))` in TypeScript.

`snapshotPage` walks `SNAPSHOT_TAG_ORDER` across the ten entity tags and seeks `sc_json_id_key(id) > cursorKey` on each table's snapshot index.
Project links use `(sc_json_id_key(environment_id), sc_json_id_key(local_project_id))`.
That composite key equals the joined JSON-quoted comparison because an unescaped closing quote never appears inside a JSON-quoted string.
A 100-ref snapshot page reads at most 101 identity rows across tag seeks.
Cursors interoperate with legacy positions across rolling deploys and return `snapshot-changed` on any visible revision or epoch change.

[criterion:SCO-S1-SNAPSHOT-RESUME] Snapshot pagination matches `stableStringify` order across all ten tags, link IDs, tombstones and omitted staging rows. It bounds reads, interoperates across releases and detects visible changes.

#### Formal claim

For any two valid JavaScript strings `a` and `b`, `sc_utf16_key(a) < sc_utf16_key(b)` holds if and only if `a < b`.
Similarly, `sc_json_id_key(a) < sc_json_id_key(b)` holds if and only if `JSON.stringify(a) < JSON.stringify(b)`.
Snapshot continuation stays exact while the account head revision and epoch stay fixed.

#### Category composition

`jsonIdKey` in TypeScript and `sc_json_id_key` in Postgres are order-preserving embeddings from Unicode strings into `bytea`.
`snapshotPage` maps an account snapshot position and limit to one ordered `SnapshotPage` and next cursor.

#### Implementation correspondence

The SQL functions and snapshot indexes live in [20261130120000_shared_context_bounded_reads](../../infra/relay/migrations/postgres/20261130120000_shared_context_bounded_reads/migration.sql) and [schema.ts](../../infra/relay/src/sharedContext/schema.ts).
`SNAPSHOT_TAG_ORDER`, `utf16Key`, `jsonIdKey` and `snapshotPage` live in [accountSelections.ts](../../infra/relay/src/sharedContext/accountSelections.ts).

#### Verification

[migrations.test.ts](../../infra/relay/src/persistence/migrations.test.ts) checks `sco-s1-utf16-key-parity` across 230 escaped, JSON, BMP and supplementary keys.
[SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) checks `sco-s1-snapshot-resume` and `sco-s1-bounded-page-actions`.

### D2. Partial Topic indexes cap indexed width at 512 bytes and merge overflow candidates in exact order

`idx_relay_sc_records_snapshot_topic` and `idx_relay_sc_sources_topic` index `sc_utf16_key(workScopeId)` only where `octet_length(workScopeId) <= 512`.
Project-scoped overflow predicates (`octet_length(workScopeId) > 512`) merge oversized candidates into the same UTF-16 merge stream without scans of unrelated projects.
`workScopes` applies covered-snapshot precedence before newest eligible native capture for each Topic ID.
A 50-Topic page stays inside 1,000 scanned rows and 50 ms on PG17.
If a production project exceeds either bound, the fallback is a write-maintained `relay_sc_work_scopes` table.

[criterion:SCO-S1-TOPIC-OVERFLOW] Topic pages and `set-work-scope` preserve UTF-16 order and precedence across 511-, 512- and 513-byte BMP and supplementary IDs. Unrelated projects add no work, and PG17 stays within 1,000 rows and 50 ms.

#### Formal claim

The partial indexed stream (`octet_length <= 512`) and the project-scoped overflow stream (`octet_length > 512`) partition all candidate Topic IDs of one project.
Their merge omits no candidate and selects the same precedence winner as the full scan.

#### Category composition

`workScopes` merges the snapshot candidate stream and the captured-source candidate stream under `sc_utf16_key` order into one `WorkScopesResult` page.

#### Implementation correspondence

`fetchNextSnapshotTopicBatch`, `fetchNextSourceTopicBatch`, `workScopes` and `workScope` in [accountSelections.ts](../../infra/relay/src/sharedContext/accountSelections.ts) implement both streams.

#### Verification

[SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) checks `sco-s1-topic-overflow`.
[shared-context-postgres.ts](../../infra/relay/scripts/shared-context-postgres.ts) checks `sco-s1-topic-overflow-pg` on PG17 (166 scanned rows and 6.00 ms on the 50-Topic, 500-source fixture).

## Domain and effects

Terms. none

Vocabulary follows [docs/internals/glossary.md](../internals/glossary.md).

```domain
context SharedContext
agg  SnapshotStream @ infra/relay/src/sharedContext/accountSelections.ts: SnapshotCursor
inv  SK1 SnapshotStream: SNAPSHOT_TAG_ORDER covers every EntityRef tag and pairs with SQL UTF-16 keyset indexes
inv  TK1 SnapshotStream: Topic paging preserves covered-snapshot precedence across indexed and overflow widths
cap  KeysetDb [network] @ infra/relay/src/sharedContext/accountSelections.ts: snapshotPage(read), workScopes(read)
step snapshotPage : SnapshotCursor -> Eff<KeysetDb.snapshotPage, SharedContextLedgerPersistenceError, SnapshotPage>
step workScopes : WorkScopesQuery -> Eff<KeysetDb.workScopes, SharedContextLedgerPersistenceError, WorkScopesResult>
law  L1 SK1 SNAPSHOT_TAG_ORDER exhaustively covers every EntityRef tag   check: tsc
law  L2 TK1 snapshot continuation holds across quiet writes   check: tla SharedContextS1Perf.S1RelayLoad
rung R4
```

## Consequences

- `snapshot` drops from nine full-account scans per page to targeted seeks of at most 101 identity rows.
- Snapshot cursors stay wire-compatible across older and newer releases.
- Topic queries avoid a separate `relay_sc_work_scopes` table while staying bounded on PG17.
- Any new `EntityRef` tag must join `SNAPSHOT_TAG_ORDER` with a matching `sc_json_id_key` index. A TypeScript exhaustiveness check enforces that list.

## Alternatives considered

- Sort `snapshot` and `workScopes` by Postgres `COLLATE "C"` UTF-8 order and change client cursor order. Rejected because UTF-8 order disagrees with JavaScript UTF-16 order on supplementary characters and breaks cross-release cursor interop.
- Index `sc_utf16_key(workScopeId)` with no 512-byte partial predicate. Rejected because Postgres B-tree rows enforce a hard tuple-size limit and reject valid long Topic IDs on insert.
- Add a write-maintained `relay_sc_work_scopes` table in S1. Rejected because indexed reads plus the overflow path measured 166 rows and 6.00 ms on PG17.
