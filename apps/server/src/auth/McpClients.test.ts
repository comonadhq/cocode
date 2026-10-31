import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpClients from "./McpClients.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layerSessions = SessionStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-mcp-clients-test-" })),
);
const layerMcpClients = McpClients.layer.pipe(Layer.provideMerge(layerSessions));

const bearer = (token: string) =>
  HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1/mcp", { headers: { authorization: `Bearer ${token}` } }),
  );

const grantInput = {
  label: "Claude Code",
  access: "approval-required",
  peerLink: false,
  client: { deviceType: "bot" },
  redirectHost: "localhost:51234",
} as const;

it.layer(NodeServices.layer)("McpClients.layer", (it) => {
  it.effect("signs the cocode thread session in to /mcp at full access", () =>
    Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const issued = yield* clients.issueCliSession({ label: "cocode thread cli" });

      const session = yield* clients.authenticate(bearer(issued.token));

      expect(session).toEqual({
        sessionId: issued.sessionId,
        label: "cocode thread cli",
        access: "full-access",
        peerLink: false,
      });
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("lists each grant with how it signed in, its access and its redirect host", () =>
    Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const start = yield* DateTime.now;
      const at = (seconds: number) => DateTime.add(start, { seconds });
      const expiresAt = (seconds: number) => DateTime.add(at(seconds), { days: 30 });

      const oauth = yield* clients.issueGrant(grantInput);
      yield* TestClock.adjust("1 second");
      const peer = yield* clients.issueGrant({
        label: "Studio Mac",
        access: "auto",
        peerLink: true,
        client: { deviceType: "bot" },
        redirectHost: "studio.example.ts.net",
      });
      yield* TestClock.adjust("1 second");
      const cli = yield* clients.issueCliSession({ label: "cocode thread cli" });

      expect(yield* clients.list).toEqual([
        {
          sessionId: cli.sessionId,
          label: "cocode thread cli",
          credential: "cli",
          access: "full-access",
          redirectHost: null,
          issuedAt: at(2),
          expiresAt: expiresAt(2),
          lastUsedAt: null,
        },
        {
          sessionId: peer.sessionId,
          label: "Studio Mac",
          credential: "peer-link",
          access: "auto",
          redirectHost: "studio.example.ts.net",
          issuedAt: at(1),
          expiresAt: expiresAt(1),
          lastUsedAt: null,
        },
        {
          sessionId: oauth.sessionId,
          label: "Claude Code",
          credential: "oauth",
          access: "approval-required",
          redirectHost: "localhost:51234",
          issuedAt: at(0),
          expiresAt: expiresAt(0),
          lastUsedAt: null,
        },
      ]);
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("lists only unexpired, unrevoked outside agent grants", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const clients = yield* McpClients.McpClients;
      yield* sessions.issue({ client: { label: "Owner browser", deviceType: "desktop" } });
      const expiring = yield* clients.issueGrant(grantInput);
      const revoked = yield* clients.issueGrant(grantInput);
      yield* sessions.revoke(revoked.sessionId);
      yield* TestClock.adjust(Duration.subtract(Duration.days(30), Duration.seconds(1)));
      const live = yield* clients.issueGrant(grantInput);
      yield* TestClock.adjust("1 second");

      expect((yield* clients.list).map((client) => client.sessionId)).toEqual([live.sessionId]);
      expect(expiring.expiresAt).toEqual(yield* DateTime.now);
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("writes last use at most once in 5 minutes and publishes no session change", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const clients = yield* McpClients.McpClients;
      const start = yield* DateTime.now;
      const issued = yield* clients.issueGrant(grantInput);
      const changes = yield* Queue.unbounded<SessionStore.SessionCredentialChange>();
      yield* sessions.streamChanges.pipe(
        Stream.runForEach((change) => Queue.offer(changes, change)),
        Effect.forkScoped({ startImmediately: true }),
      );
      const lastUsedAt = clients.list.pipe(Effect.map(([client]) => client?.lastUsedAt));

      yield* clients.authenticate(bearer(issued.token));
      yield* TestClock.adjust(Duration.seconds(299));
      yield* clients.authenticate(bearer(issued.token));
      expect(yield* lastUsedAt).toEqual(start);

      yield* TestClock.adjust("1 second");
      yield* clients.authenticate(bearer(issued.token));
      expect(yield* lastUsedAt).toEqual(DateTime.add(start, { minutes: 5 }));

      yield* sessions.revoke(issued.sessionId);
      expect(yield* Queue.take(changes)).toEqual({
        type: "clientRemoved",
        sessionId: issued.sessionId,
      });
    }).pipe(Effect.scoped, Effect.provide(layerMcpClients)),
  );
});
