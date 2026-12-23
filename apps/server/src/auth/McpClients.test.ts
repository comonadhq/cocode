import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthCreateMcpPatInput,
  MCP_PAT_ACTIVE_LIMIT,
  MCP_PAT_PREFIX,
} from "@cocode/contracts/auth";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as McpClients from "./McpClients.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layerMcpClients = McpClients.layer.pipe(
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-mcp-clients-test-" })),
);

const bearer = (token: string, path = "/mcp") =>
  HttpServerRequest.fromWeb(
    new Request(`http://127.0.0.1${path}`, { headers: { authorization: `Bearer ${token}` } }),
  );

const decodePatInput = Schema.decodeEffect(AuthCreateMcpPatInput);

const CLIENT_ID = "claude-code-client";

const grantInput = {
  label: "Claude Code",
  access: "approval-required",
  peerLink: false,
  client: { deviceType: "bot" },
  redirectHost: "localhost:51234",
  clientId: CLIENT_ID,
} as const;

const refreshTokenOf = (grant: {
  readonly refreshToken: Option.Option<Redacted.Redacted<string>>;
}) => Option.getOrThrow(grant.refreshToken);

const refresh = (refreshToken: Redacted.Redacted<string>) =>
  McpClients.McpClients.pipe(
    Effect.flatMap((clients) => clients.refreshGrant({ refreshToken, clientId: CLIENT_ID })),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("McpClients.layer", (it) => {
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
      const expiresAt = (seconds: number, days = 30) => DateTime.add(at(seconds), { days });

      const oauth = yield* clients.issueGrant(grantInput);
      yield* TestClock.adjust("1 second");
      const peer = yield* clients.issueGrant({
        label: "Studio Mac",
        access: "auto",
        peerLink: true,
        client: { deviceType: "bot" },
        redirectHost: "studio.example.ts.net",
        clientId: "studio-mac-client",
      });
      yield* TestClock.adjust("1 second");
      const cli = yield* clients.issueCliSession({ label: "cocode thread cli" });

      expect(oauth.expiresAt).toEqual(DateTime.add(at(0), { hours: 1 }));
      expect(Option.isSome(oauth.refreshToken)).toBe(true);
      expect(peer.expiresAt).toEqual(expiresAt(1));
      expect(peer.refreshToken).toEqual(Option.none());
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
          expiresAt: expiresAt(0, 90),
          lastUsedAt: null,
        },
      ]);
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("keeps an idle OAuth grant listed after its access token expires, until day 90", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const clients = yield* McpClients.McpClients;
      yield* sessions.issue({ client: { label: "Owner browser", deviceType: "desktop" } });
      const idle = yield* clients.issueGrant(grantInput);
      const revoked = yield* clients.issueGrant(grantInput);
      yield* sessions.revoke(revoked.sessionId);
      const listedIds = clients.list.pipe(
        Effect.map((listed) => listed.map((client) => client.sessionId)),
      );

      yield* TestClock.adjust(Duration.subtract(Duration.days(90), Duration.seconds(1)));
      const stale = yield* Effect.flip(clients.authenticate(bearer(idle.token)));
      expect(stale._tag).toBe("ServerAuthInvalidCredentialError");
      expect(yield* listedIds).toEqual([idle.sessionId]);

      yield* TestClock.adjust("1 second");
      expect(yield* listedIds).toEqual([]);
      expect(yield* Effect.flip(refresh(refreshTokenOf(idle)))).toEqual(
        new McpClients.McpRefreshTokenInvalidError({ reason: "expired" }),
      );
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("rotates the refresh token and honours the previous one for 59 s", () =>
    Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const granted = yield* clients.issueGrant(grantInput);
      const first = refreshTokenOf(granted);

      const parallel = yield* Effect.all([refresh(first), refresh(first)], {
        concurrency: "unbounded",
      });
      const rotated = Redacted.value(parallel[0].refreshToken);
      expect(parallel.map((refreshed) => Redacted.value(refreshed.refreshToken))).toEqual([
        rotated,
        rotated,
      ]);
      expect(rotated).not.toBe(Redacted.value(first));
      for (const refreshed of parallel) {
        expect(yield* clients.authenticate(bearer(refreshed.token))).toEqual({
          sessionId: granted.sessionId,
          label: "Claude Code",
          access: "approval-required",
          peerLink: false,
        });
      }

      yield* TestClock.adjust(Duration.seconds(59));
      const late = yield* refresh(first);
      expect(Redacted.value(late.refreshToken)).toBe(rotated);
      expect(late.expiresAt).toEqual(DateTime.add(yield* DateTime.now, { hours: 1 }));
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect.each([
    { name: "the previous refresh token 60 s after its rotation", rotations: 1, wait: 60 },
    { name: "a refresh token two rotations old", rotations: 2, wait: 0 },
  ])("revokes the grant on $name", ({ rotations, wait }) =>
    Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const granted = yield* clients.issueGrant(grantInput);
      const first = refreshTokenOf(granted);
      let current = { token: granted.token, refreshToken: first };
      for (let rotation = 0; rotation < rotations; rotation++) {
        current = yield* refresh(current.refreshToken);
      }
      yield* TestClock.adjust(Duration.seconds(wait));

      expect(yield* Effect.flip(refresh(first))).toEqual(
        new McpClients.McpRefreshTokenInvalidError({ reason: "reused" }),
      );
      expect(yield* clients.list).toEqual([]);
      expect(yield* Effect.flip(refresh(current.refreshToken))).toEqual(
        new McpClients.McpRefreshTokenInvalidError({ reason: "revoked" }),
      );
      const signedOut = yield* Effect.flip(clients.authenticate(bearer(current.token)));
      expect(signedOut._tag).toBe("ServerAuthInvalidCredentialError");
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect(
    "[control:int7-peer-link-renewal] renews a peer link's session while it is used, and no other MCP client's",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const clients = yield* McpClients.McpClients;
        const day = 24 * 60 * 60 * 1000;
        const link = clients.issueGrant({
          ...grantInput,
          label: "Studio Mac",
          access: "auto",
          peerLink: true,
        });
        const use = (session: { readonly token: string }) =>
          clients.authenticate(bearer(session.token)).pipe(
            Effect.map((client) => client.linkExpiresAt?.epochMilliseconds ?? null),
            Effect.catchTags({
              ServerAuthInvalidCredentialError: () => Effect.succeed("refused" as const),
            }),
          );
        const listedExpiry = (session: { readonly sessionId: string }) =>
          clients.list.pipe(
            Effect.map(
              (listed) =>
                listed.find((client) => client.sessionId === session.sessionId)?.expiresAt
                  .epochMilliseconds,
            ),
          );
        const issuedAt = (yield* DateTime.now).epochMilliseconds;
        const used = yield* link;
        const idle = yield* link;
        const revoked = yield* link;
        const outside = yield* clients.issueCliSession({ label: "cocode thread cli" });

        yield* TestClock.adjust("12 hours");
        expect(yield* use(used)).toBe(issuedAt + 30 * day);
        expect(yield* listedExpiry(used)).toBe(issuedAt + 30 * day);

        yield* TestClock.adjust("468 hours");
        expect(yield* use(used)).toBe(issuedAt + 50 * day);
        expect(yield* listedExpiry(used)).toBe(issuedAt + 50 * day);
        expect(yield* use(outside)).toBeNull();
        expect(yield* listedExpiry(outside)).toBe(issuedAt + 30 * day);
        yield* sessions.revoke(revoked.sessionId);
        expect(yield* use(revoked)).toBe("refused");

        yield* TestClock.adjust("20 days");
        expect(yield* use(used)).toBe(issuedAt + 70 * day);
        expect(yield* use(idle)).toBe("refused");
        expect(yield* use(outside)).toBe("refused");
        expect(yield* use(revoked)).toBe("refused");
        expect(yield* listedExpiry(idle)).toBeUndefined();
        expect(yield* listedExpiry(revoked)).toBeUndefined();

        yield* TestClock.adjust("30 days");
        expect(yield* use(used)).toBe("refused");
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

  it.effect(
    "signs a personal access token in to /mcp with or without its prefix, and nowhere else",
    () =>
      Effect.gen(function* () {
        const clients = yield* McpClients.McpClients;
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const issuedAt = yield* DateTime.now;

        const created = yield* clients.createPat(yield* decodePatInput({ label: "ci" }));
        const token = Redacted.value(created.token);
        const bareToken = token.slice(MCP_PAT_PREFIX.length);

        expect(token).toMatch(/^cocode_pat_[\w-]+\.[\w-]+$/);
        expect(created.client).toEqual({
          sessionId: created.client.sessionId,
          label: "ci",
          credential: "personal-access-token",
          access: "read-only",
          redirectHost: null,
          issuedAt,
          expiresAt: DateTime.add(issuedAt, { days: 30 }),
          lastUsedAt: null,
        });
        expect(yield* clients.list).toEqual([created.client]);
        for (const presented of [token, bareToken]) {
          expect(yield* clients.authenticate(bearer(presented))).toEqual({
            sessionId: created.client.sessionId,
            label: "ci",
            access: "read-only",
            peerLink: false,
          });
          const socket = yield* Effect.flip(
            environmentAuth.authenticateWebSocketUpgrade(bearer(presented, "/ws"), "rpc"),
          );
          expect(socket._tag).toBe("ServerAuthInvalidCredentialError");
          const session = yield* environmentAuth.getSessionState(
            bearer(presented, "/api/auth/session"),
          );
          expect(session.authenticated).toBe(false);
        }
      }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("refuses the 26th active token, counting neither revoked tokens nor OAuth grants", () =>
    Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const input = yield* decodePatInput({ label: "ci" });
      const oauth = yield* clients.issueGrant(grantInput);
      const first = yield* clients.createPat(input);
      yield* Effect.replicateEffect(clients.createPat(input), MCP_PAT_ACTIVE_LIMIT - 1);

      const refused = yield* Effect.flip(clients.createPat(input));
      expect(refused.message).toBe(
        "This environment already has 25 active personal access tokens. Revoke one, then retry.",
      );

      expect(yield* clients.revokePat(oauth.sessionId)).toBe(false);
      expect(yield* clients.revokePat(first.client.sessionId)).toBe(true);
      yield* clients.createPat(input);
      const listed = yield* clients.list;
      expect(listed.filter((client) => client.credential === "personal-access-token")).toHaveLength(
        MCP_PAT_ACTIVE_LIMIT,
      );
      expect(listed.map((client) => client.sessionId)).toContain(oauth.sessionId);
    }).pipe(Effect.provide(layerMcpClients)),
  );

  it.effect("logs one line without the token for each outside agent that any revoke cuts off", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const clients = yield* McpClients.McpClients;
      const owner = yield* sessions.issue({ client: { label: "Owner", deviceType: "desktop" } });
      yield* sessions.issue({ client: { label: "Phone", deviceType: "mobile" } });
      const oauth = yield* clients.issueGrant(grantInput);
      const pat = yield* clients.createPat(yield* decodePatInput({ label: "ci" }));
      const cli = yield* clients.issueCliSession({ label: "cocode thread cli" });
      const linesOf = <A, E, R>(revoke: Effect.Effect<A, E, R>) => {
        const lines: unknown[] = [];
        const logger = Logger.make(({ logLevel, message }) => {
          lines.push([logLevel, message]);
        });
        return revoke.pipe(
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.as(lines),
        );
      };
      const revokedLine = (sessionId: string, credential: string, label: string) => [
        "Info",
        ["Revoked an outside agent.", { sessionId, credential, label }],
      ];

      expect(
        yield* linesOf(environmentAuth.revokeClientSession(owner.sessionId, oauth.sessionId)),
      ).toEqual([revokedLine(oauth.sessionId, "oauth", "Claude Code")]);
      expect(yield* linesOf(clients.revokePat(pat.client.sessionId))).toEqual([
        revokedLine(pat.client.sessionId, "personal-access-token", "ci"),
      ]);
      expect(yield* linesOf(environmentAuth.revokeOtherClientSessions(owner.sessionId))).toEqual([
        revokedLine(cli.sessionId, "cli", "cocode thread cli"),
      ]);
    }).pipe(Effect.provide(layerMcpClients)),
  );
});
