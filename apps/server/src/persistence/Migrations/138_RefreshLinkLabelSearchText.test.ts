import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const createdAt = "2026-12-01T00:00:00.000Z";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "138_RefreshLinkLabelSearchText",
  (it) => {
    it.effect(
      "[control:sync-label-reindex] re-indexes messages stored before link labels decoded every escape",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 137 });
          const insertMessage = (messageId: string, text: string, searchText: string | null) => sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text
          ) VALUES (
            ${messageId}, 'thread:links', 'user', 0, ${createdAt}, ${createdAt},
            ${JSON.stringify({ text })}, ${searchText}
          )
        `;
          yield* insertMessage("escaped", String.raw`See [v1\.2 \#3](https://release.dev/n)`, null);
          yield* insertMessage(
            "partly-decoded",
            String.raw`Updated [posts.\$postId\_x.tsx](https://example.test/source)`,
            String.raw`Updated posts.\$postId_x.tsx`,
          );
          yield* insertMessage("plain", "See [notes](https://example.test/notes)", null);
          const indexed = (phrase: string) =>
            sql<{ readonly message_id: string }>`
            SELECT messages.message_id
            FROM orchestration_v2_message_search AS search
            INNER JOIN orchestration_v2_projection_messages AS messages
              ON messages.rowid = search.rowid
            WHERE orchestration_v2_message_search MATCH ${phrase}
          `.pipe(Effect.map((rows) => rows.map((row) => row.message_id)));
          assert.deepEqual(yield* indexed('"v1.2 #3"'), []);
          assert.deepEqual(yield* indexed('"posts.$postId_x.tsx"'), []);

          yield* sql`
          CREATE TRIGGER fail_after_first_message
          BEFORE UPDATE OF search_text ON orchestration_v2_projection_messages
          WHEN OLD.message_id = 'partly-decoded'
          BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END
        `;
          const upgrade = runMigrations({ toMigrationInclusive: 138 });
          assert.isTrue(Exit.isFailure(yield* Effect.exit(upgrade)));
          assert.deepEqual(yield* indexed('"v1.2 #3"'), []);
          yield* sql`DROP TRIGGER fail_after_first_message`;
          assert.deepEqual(yield* upgrade, [[138, "RefreshLinkLabelSearchText"]]);
          assert.deepEqual(yield* upgrade, []);

          assert.deepEqual(yield* indexed('"v1.2 #3"'), ["escaped"]);
          assert.deepEqual(yield* indexed('"posts.$postId_x.tsx"'), ["partly-decoded"]);
          const [plain] = yield* sql<{ readonly search_text: string | null }>`
          SELECT search_text FROM orchestration_v2_projection_messages WHERE message_id = 'plain'
        `;
          assert.isNull(plain?.search_text);
        }),
    );
  },
);
