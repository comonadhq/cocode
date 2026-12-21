import * as NodeAssert from "node:assert/strict";

import * as PgClient from "@effect/sql-pg/PgClient";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import pg from "pg";

import * as RelayDb from "../src/db.ts";
import * as SharedContextLedger from "../src/sharedContext/SharedContextLedger.ts";
import { applyRelayMigrations } from "./migrate-postgres.ts";

export class PostgresHarnessFailure extends Schema.TaggedError<PostgresHarnessFailure>()(
  "PostgresHarnessFailure",
  { stage: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Owned PostgreSQL harness failed during '${this.stage}'`;
  }
}

export interface OwnedDatabase {
  readonly name:
    | "sc_cursor"
    | "sc_claim"
    | "sc_restore"
    | "sc_rls"
    | "sc_synced"
    | "sc_overview_coherence"
    | "sc_copy_fanout"
    | "sc_topic_overflow"
    | "sc_thread_capture";
  readonly connectionString: string;
  readonly socketDirectory: string;
}

export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const query = Effect.fn("SharedContextPostgres.query")(function* (
  client: pg.Client,
  text: string,
  parameters: readonly unknown[] = [],
) {
  return yield* Effect.tryPromise({
    try: () => client.query(text, parameters),
    catch: (cause) => new PostgresHarnessFailure({ stage: "fixture-query", cause }),
  });
});

export const makeAdminClient = Effect.fn("SharedContextPostgres.makeAdminClient")(function* (
  connectionString: string,
) {
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => new pg.Client({ connectionString })),
    (connection) => Effect.promise(() => connection.end()),
  );
  yield* Effect.tryPromise({
    try: () => client.connect(),
    catch: (cause) => new PostgresHarnessFailure({ stage: "fixture-connect", cause }),
  });
  return client;
});

export const runTool = Effect.fn("SharedContextPostgres.runTool")(function* (
  binaryDirectory: string,
  command: "postgres" | "initdb" | "pg_dump" | "pg_restore",
  args: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(path.join(binaryDirectory, command), args, {
          env: { LC_ALL: "C" },
          detached: false,
          stdin: "ignore",
        }),
      );
      const output = yield* child.stdout.pipe(
        Stream.decodeText,
        Stream.mkString,
        Effect.forkScoped,
      );
      const errors = yield* child.stderr.pipe(
        Stream.decodeText,
        Stream.mkString,
        Effect.forkScoped,
      );
      const exitCode = yield* child.exitCode;
      const stdout = yield* Fiber.join(output);
      const stderr = yield* Fiber.join(errors);
      if (exitCode !== 0)
        return yield* new PostgresHarnessFailure({
          stage: command,
          cause: { exitCode, stdout, stderr },
        });
      return stdout;
    }),
  );
});

const connectionStringFor = (socketDirectory: string, database: string) => {
  const url = new URL(`postgresql://sc_test_owner@localhost/${database}`);
  url.searchParams.set("host", socketDirectory);
  url.searchParams.set("port", "5432");
  url.searchParams.set("sslmode", "disable");
  return url.toString();
};

const TransportRow = Schema.Struct({
  listen_addresses: Schema.String,
  unix_socket_directories: Schema.String,
  unix_socket: Schema.Boolean,
});
const decodeTransportRows = Schema.decodeUnknownSync(Schema.Array(TransportRow));

export const makeOwnedPostgres = Effect.fn("SharedContextPostgres.makeOwnedPostgres")(function* (
  binaryDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  if (!path.isAbsolute(binaryDirectory))
    return yield* Effect.die(
      new Error("COCODE_TEST_PG_BIN must name an absolute binary directory"),
    );
  for (const command of ["postgres", "initdb", "pg_dump", "pg_restore"] as const) {
    const version = yield* runTool(binaryDirectory, command, ["--version"]);
    NodeAssert.match(version, /\(PostgreSQL\) 17\./, `${command} must be PostgreSQL 17`);
  }
  const root = yield* fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "scpg-" });
  const dataDirectory = path.join(root, "d");
  const socketDirectory = path.join(root, "s");
  yield* fs.makeDirectory(socketDirectory, { mode: 0o700 });
  yield* runTool(binaryDirectory, "initdb", [
    "--pgdata",
    dataDirectory,
    "--username",
    "sc_test_owner",
    "--auth-local",
    "trust",
    "--auth-host",
    "reject",
    "--encoding",
    "UTF8",
    "--no-locale",
    "--no-instructions",
  ]);
  const ready = yield* Deferred.make<void, PostgresHarnessFailure>();
  const waiters = new Map<string, Deferred.Deferred<void, PostgresHarnessFailure>>();
  const tail: string[] = [];
  const server = yield* spawner.spawn(
    ChildProcess.make(
      path.join(binaryDirectory, "postgres"),
      [
        "-D",
        dataDirectory,
        "-p",
        "5432",
        "-c",
        "listen_addresses=",
        "-c",
        `unix_socket_directories=${socketDirectory}`,
        "-c",
        "unix_socket_permissions=0700",
        "-c",
        "logging_collector=off",
        "-c",
        "log_destination=stderr",
        "-c",
        "log_min_messages=log",
        "-c",
        "log_line_prefix=scpg|%a|%p|",
        "-c",
        "log_lock_waits=on",
      ],
      { env: { LC_ALL: "C" }, detached: false, stdin: "ignore", stdout: "ignore" },
    ),
  );
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      if (yield* server.isRunning) {
        yield* Effect.try({
          try: () => globalThis.process.kill(server.pid, "SIGINT"),
          catch: (cause) => new PostgresHarnessFailure({ stage: "owned-process-stop", cause }),
        });
        yield* server.exitCode;
      }
    }).pipe(Effect.orDie),
  );
  const failWaiters = Effect.fn("SharedContextPostgres.failWaiters")(function* (
    failure: PostgresHarnessFailure,
  ) {
    yield* Deferred.fail(ready, failure);
    yield* Effect.forEach(waiters.values(), (deferred) => Deferred.fail(deferred, failure), {
      discard: true,
    });
  });
  yield* server.stderr.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        tail.push(line);
        if (tail.length > 64) tail.shift();
        if (line.includes("database system is ready to accept connections"))
          yield* Deferred.succeed(ready, undefined);
        for (const [marker, deferred] of waiters) {
          if (line.includes(marker)) {
            yield* Deferred.succeed(deferred, undefined);
            waiters.delete(marker);
          }
        }
      }),
    ),
    Effect.tapCause((cause) =>
      failWaiters(new PostgresHarnessFailure({ stage: "owned-server-log", cause })),
    ),
    Effect.forkScoped,
  );
  yield* server.exitCode.pipe(
    Effect.match({ onFailure: (cause) => ({ cause }), onSuccess: (exitCode) => ({ exitCode }) }),
    Effect.flatMap((outcome) => {
      const failure = new PostgresHarnessFailure({
        stage: "owned-server-exited",
        cause: { outcome, tail: [...tail] },
      });
      return failWaiters(failure);
    }),
    Effect.forkScoped,
  );
  yield* Deferred.await(ready);
  const bootstrap = yield* makeAdminClient(connectionStringFor(socketDirectory, "postgres"));
  const transport = yield* query(
    bootstrap,
    "SELECT current_setting('listen_addresses') AS listen_addresses, current_setting('unix_socket_directories') AS unix_socket_directories, inet_server_addr() IS NULL AS unix_socket",
  );
  NodeAssert.deepEqual(decodeTransportRows(transport.rows), [
    { listen_addresses: "", unix_socket_directories: socketDirectory, unix_socket: true },
  ]);
  yield* query(bootstrap, "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN");

  const makeDatabase = Effect.fn("SharedContextPostgres.makeDatabase")(function* (
    name: OwnedDatabase["name"],
  ) {
    yield* query(bootstrap, `CREATE DATABASE ${quoteIdentifier(name)}`);
    const database: OwnedDatabase = {
      name,
      socketDirectory,
      connectionString: connectionStringFor(socketDirectory, name),
    };
    yield* Effect.tryPromise({
      try: () => applyRelayMigrations(database.connectionString, "fixture"),
      catch: (cause) => new PostgresHarnessFailure({ stage: "owned-migrations", cause }),
    });
    return database;
  });
  const watchLog = Effect.fn("SharedContextPostgres.watchLog")(function* (marker: string) {
    if (waiters.has(marker))
      return yield* Effect.die(new Error("PostgreSQL log marker already has a waiter"));
    const observed = yield* Deferred.make<void, PostgresHarnessFailure>();
    waiters.set(marker, observed);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        waiters.delete(marker);
      }),
    );
    return { observed: Deferred.await(observed) };
  });
  const dump = Effect.fn("SharedContextPostgres.dump")(function* (
    database: OwnedDatabase,
    name: "before-deletion" | "after-deletion",
  ) {
    const file = path.join(root, `${name}.dump`);
    yield* runTool(binaryDirectory, "pg_dump", [
      "--host",
      socketDirectory,
      "--port",
      "5432",
      "--username",
      "sc_test_owner",
      "--dbname",
      database.name,
      "--no-password",
      "--format",
      "custom",
      "--no-owner",
      "--no-privileges",
      "--file",
      file,
    ]);
    return file;
  });
  const restore = Effect.fn("SharedContextPostgres.restore")(function* (
    database: OwnedDatabase,
    file: string,
  ) {
    if (path.dirname(file) !== root)
      return yield* Effect.die(new Error("Restore archive must belong to this PostgreSQL harness"));
    yield* runTool(binaryDirectory, "pg_restore", [
      "--host",
      socketDirectory,
      "--port",
      "5432",
      "--username",
      "sc_test_owner",
      "--dbname",
      database.name,
      "--no-password",
      "--clean",
      "--if-exists",
      "--single-transaction",
      "--exit-on-error",
      "--no-owner",
      "--no-privileges",
      file,
    ]);
  });
  return { pid: server.pid, root, makeDatabase, watchLog, dump, restore };
});

export const makeLedgerSession = Effect.fn("SharedContextPostgres.makeLedgerSession")(function* (
  database: OwnedDatabase,
  applicationName: string,
  lockTimeout?: "100ms",
  observeUnsafe?: (sqlText: string) => Effect.Effect<void>,
  ledgerOptions?: SharedContextLedger.SharedContextLedgerOptions,
) {
  const rawClient = yield* PgClient.makeClient({
    host: database.socketDirectory,
    port: 5432,
    database: database.name,
    username: "sc_test_owner",
    ssl: false,
    prepare: false,
    applicationName,
    ...(lockTimeout === undefined ? {} : { startupParameters: { lock_timeout: lockTimeout } }),
  });
  const client =
    observeUnsafe === undefined
      ? rawClient
      : new Proxy(rawClient, {
          get(target, prop, receiver) {
            if (prop === "unsafe") {
              return (sqlText: string, params?: ReadonlyArray<unknown>) =>
                Effect.tap(target.unsafe(sqlText, params), () => observeUnsafe(sqlText));
            }
            return Reflect.get(target, prop, receiver);
          },
        });
  const db = yield* PgDrizzle.makeWithDefaults().pipe(
    Effect.provideService(PgClient.PgClient, client),
  );
  const dependencies = RelayDb.RelayTransactions.layer.pipe(
    Layer.provideMerge(Layer.succeed(RelayDb.RelayDb, db)),
  );
  const ledgerLayer =
    ledgerOptions === undefined
      ? SharedContextLedger.layer
      : SharedContextLedger.layerWith(ledgerOptions);
  const services = yield* Layer.build(ledgerLayer.pipe(Layer.provide(dependencies)));
  return { client, db, ledger: Context.get(services, SharedContextLedger.SharedContextLedger) };
});
