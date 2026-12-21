import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import * as PgClient from "@effect/sql-pg/PgClient";
import { PGlite } from "@electric-sql/pglite";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as NetAddress from "effect/net/NetAddress";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Socket from "effect/socket/Socket";

import * as RelayDb from "../db.ts";

export class WireDataRows extends Context.Service<WireDataRows, Ref.Ref<number>>()(
  "cocode-relay/persistence/pgliteRelayDb.testkit/WireDataRows",
) {}

const DATA_ROW = 0x44;

const countDataRows = (reply: Uint8Array) => {
  let rows = 0;
  for (let offset = 0; offset + 5 <= reply.length;) {
    if (reply[offset] === DATA_ROW) rows += 1;
    offset += 1 + new DataView(reply.buffer, reply.byteOffset).getInt32(offset + 1);
  }
  return rows;
};

const MIGRATIONS_DIRECTORY = new URL("../../migrations/postgres/", import.meta.url);
const LOOPBACK = "127.0.0.1";

interface WireFraming {
  readonly pending: Uint8Array;
  readonly started: boolean;
}

// The Postgres startup message has no type byte. Every later message has one before its length.
const wholeMessageLength = (buffer: Uint8Array, offset: number, started: boolean) => {
  const typeBytes = started ? 1 : 0;
  if (buffer.length < offset + typeBytes + 4) return undefined;
  const length =
    typeBytes + new DataView(buffer.buffer, buffer.byteOffset).getInt32(offset + typeBytes);
  return buffer.length < offset + length ? undefined : length;
};

const takeWholeMessages = (
  state: WireFraming,
  chunk: Uint8Array,
): readonly [WireFraming, ReadonlyArray<Uint8Array>] => {
  const buffer = new Uint8Array(state.pending.length + chunk.length);
  buffer.set(state.pending);
  buffer.set(chunk, state.pending.length);
  let offset = 0;
  let started = state.started;
  for (
    let length = wholeMessageLength(buffer, offset, started);
    length !== undefined;
    length = wholeMessageLength(buffer, offset, started)
  ) {
    offset += length;
    started = true;
  }
  return [
    { pending: buffer.slice(offset), started },
    offset === 0 ? [] : [buffer.slice(0, offset)],
  ];
};

// PGlite answers wire protocol messages but opens no listener, so serve its one session on loopback.
export const serveWireProtocol = Effect.fn("PgliteRelayDb.serveWireProtocol")(function* (
  pglite: PGlite,
  dataRows: Ref.Ref<number>,
) {
  const server = yield* NodeSocketServer.make({ host: LOOPBACK, port: 0 });
  yield* server
    .run((socket) =>
      Effect.gen(function* () {
        const writer = yield* socket.writer;
        yield* Socket.toStream(socket).pipe(
          Stream.mapAccum(
            (): WireFraming => ({ pending: new Uint8Array(0), started: false }),
            takeWholeMessages,
          ),
          Stream.runForEach((messages) =>
            Effect.promise(() => pglite.execProtocolRaw(messages)).pipe(
              Effect.tap((reply) => Ref.update(dataRows, (rows) => rows + countDataRows(reply))),
              Effect.flatMap((reply) => (reply.length === 0 ? Effect.void : writer.write(reply))),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.ignore),
    )
    .pipe(Effect.forkScoped);
  if (!NetAddress.isInetAddress(server.address)) {
    return yield* Effect.die(new Error("PGlite wire server did not bind a TCP port."));
  }
  return server.address.port;
});

export interface RowsWrittenAfter {
  readonly migration: string;
  readonly statements: ReadonlyArray<string>;
}

const runInTransaction = (client: PgClient.PgClient, statements: ReadonlyArray<string>) =>
  client.withTransaction(
    Effect.forEach(statements, (statement) => client.unsafe(statement), { discard: true }),
  );

const applyMigrations = Effect.fn("PgliteRelayDb.applyMigrations")(function* (
  client: PgClient.PgClient,
  rows: RowsWrittenAfter | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* path.fromFileUrl(MIGRATIONS_DIRECTORY);
  for (const name of (yield* fs.readDirectory(directory)).toSorted()) {
    if ((yield* fs.stat(path.join(directory, name))).type !== "Directory") continue;
    const migration = yield* fs.readFileString(path.join(directory, name, "migration.sql"));
    yield* runInTransaction(
      client,
      migration
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0),
    );
    if (name === rows?.migration) yield* runInTransaction(client, rows.statements);
  }
});

const makeRelayDb = Effect.fn("PgliteRelayDb.make")(function* (rows: RowsWrittenAfter | undefined) {
  const pglite = yield* Effect.acquireRelease(
    Effect.promise(() => PGlite.create()),
    (database) => Effect.promise(() => database.close()),
  );
  const port = yield* serveWireProtocol(pglite, yield* WireDataRows);
  const client = yield* PgClient.makeClient({
    host: LOOPBACK,
    port,
    password: Redacted.make("pglite"),
    prepare: false,
  });
  yield* applyMigrations(client, rows);
  return yield* PgDrizzle.makeWithDefaults().pipe(Effect.provideService(PgClient.PgClient, client));
});

export const layerMigratedWith = (rows: RowsWrittenAfter | undefined) =>
  RelayDb.RelayTransactions.layer.pipe(
    Layer.provideMerge(Layer.effect(RelayDb.RelayDb, makeRelayDb(rows))),
    Layer.provideMerge(Layer.effect(WireDataRows, Ref.make(0))),
    Layer.orDie,
    Layer.provide([NodeServices.layer, Reactivity.layer]),
  );

export const layerMigrated = layerMigratedWith(undefined);
