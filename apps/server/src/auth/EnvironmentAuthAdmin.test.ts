import { AuthStandardClientScopes, type ManagedPolicyDocument } from "@cocode/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const layerServerConfig = (
  overrides?: Partial<Pick<ServerConfig.ServerConfig["Service"], "desktopBootstrapToken">>,
) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        ...overrides,
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "cocode-auth-control-plane-test-",
      }),
    ),
  );

const layerEnvironmentAuth = (
  overrides?: Partial<Pick<ServerConfig.ServerConfig["Service"], "desktopBootstrapToken">>,
  policy?: ManagedPolicyDocument,
) =>
  EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerServerConfig(overrides)),
  );

const desktopAndLocalOnly: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Example Corp",
  limits: { clients: ["desktop", "local-browser"] },
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "EnvironmentAuth administrative operations",
  (it) => {
    it.effect(
      "[control:policy-no-remote-pairing] refuses pairing links when the policy does not allow remote clients",
      () =>
        Effect.gen(function* () {
          const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;

          const error = yield* environmentAuth.issuePairingCredential().pipe(Effect.flip);
          const peerError = yield* environmentAuth
            .issuePairingCredential({ purpose: "peer-link", access: "full-access" })
            .pipe(Effect.flip);
          const startup = yield* environmentAuth.issueStartupPairingCredential();

          assert.equal(
            error.message,
            "Example Corp's policy does not allow remote clients, so this server cannot create pairing links.",
          );
          assert.equal(peerError.message, error.message);
          assert.isAbove(startup.credential.length, 0);
        }).pipe(Effect.provide(layerEnvironmentAuth(undefined, desktopAndLocalOnly))),
    );

    it.effect(
      "[control:policy-revoke-paired] revokes link-paired and Connect clients on startup when the policy turns them off",
      () =>
        Effect.gen(function* () {
          const sessions = yield* SessionStore.SessionStore;
          const pairingLinks = yield* PairingGrantStore.PairingGrantStore;
          const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const phone = yield* sessions.issue({ subject: "one-time-token" });
          const connect = yield* sessions.issue({ subject: "cloud-connect" });
          const bot = yield* sessions.issue({ subject: "cli-issued-session" });
          const startup = (ipAddress: string) =>
            sessions.issue({
              subject: EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
              client: { deviceType: "unknown", ipAddress },
            });
          const startupPhone = yield* startup("192.168.1.20");
          const startupBrowser = yield* startup("127.0.0.1");
          yield* environmentAuth.createPairingLink({ subject: "one-time-token" });
          const deviceKey = "Kq3vZ8sYbTn0eW1pLr5uXc7dHf9gJm2aQs4tVw6yBzE";
          const spendConnect = (
            auth: EnvironmentAuth.EnvironmentAuth["Service"],
            credential: string,
          ) =>
            auth.exchangeBootstrapCredentialForAccessToken(
              credential,
              undefined,
              { deviceType: "mobile" },
              { proofKeyThumbprint: deviceKey },
            );
          const approved = yield* environmentAuth.issueConnectCredential({
            proofKeyThumbprint: deviceKey,
            requireApproval: true,
          });
          yield* spendConnect(environmentAuth, approved.credential).pipe(Effect.flip);
          const [request] = (yield* environmentAuth.listPairingLinks()).filter(
            (link) => link.connectDeviceRequest !== undefined,
          );
          assert.isDefined(request);
          assert.isTrue(yield* environmentAuth.approveConnectDevice(request.id));
          const restart = (policy: ManagedPolicyDocument) =>
            EnvironmentAuth.make.pipe(
              Effect.provide(Layer.merge(ManagedPolicy.layerTest(policy), layerServerConfig())),
            );
          const remaining = sessions
            .listActive()
            .pipe(Effect.map((active) => active.map((session) => session.sessionId)));

          const connectOff = yield* restart({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { connect: false },
          });
          const refused = yield* spendConnect(connectOff, approved.credential).pipe(Effect.flip);
          assert.equal(refused._tag, "ServerAuthInvalidCredentialError");
          assert.sameMembers(yield* remaining, [
            phone.sessionId,
            bot.sessionId,
            startupPhone.sessionId,
            startupBrowser.sessionId,
          ]);
          assert.lengthOf(yield* pairingLinks.listActive(), 1);

          yield* restart(desktopAndLocalOnly);
          assert.sameMembers(yield* remaining, [bot.sessionId, startupBrowser.sessionId]);
          assert.lengthOf(yield* pairingLinks.listActive(), 0);
          assert.notInclude(yield* remaining, connect.sessionId);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("creates, lists, and revokes client pairing links", () =>
      Effect.gen(function* () {
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;

        const created = yield* environmentAuth.createPairingLink({
          scopes: ["orchestration:read"],
          subject: "one-time-token",
          label: "CI phone",
        });
        const listedBeforeRevoke = yield* environmentAuth.listPairingLinks();
        const revoked = yield* environmentAuth.revokePairingLink(created.id);
        const listedAfterRevoke = yield* environmentAuth.listPairingLinks();

        expect(created.scopes).toEqual(["orchestration:read"]);
        expect(created.credential.length).toBeGreaterThan(0);
        expect(listedBeforeRevoke).toHaveLength(1);
        expect(listedBeforeRevoke[0]?.id).toBe(created.id);
        expect(listedBeforeRevoke[0]?.label).toBe("CI phone");
        expect(listedBeforeRevoke[0]).not.toHaveProperty("credential");
        expect(revoked).toBe(true);
        expect(listedAfterRevoke).toHaveLength(0);
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("issues bearer access token sessions without exposing raw tokens", () =>
      Effect.gen(function* () {
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessionCredentials = yield* SessionStore.SessionStore;

        const issued = yield* environmentAuth.issueSession({
          label: "deploy-bot",
        });
        const verified = yield* sessionCredentials.verify(issued.token);
        const listedBeforeRevoke = yield* environmentAuth.listSessions();
        const revoked = yield* environmentAuth.revokeSession(issued.sessionId);
        const listedAfterRevoke = yield* environmentAuth.listSessions();

        expect(issued.method).toBe("bearer-access-token");
        expect(issued.scopes).toEqual(AuthStandardClientScopes);
        expect(issued.client.deviceType).toBe("bot");
        expect(issued.client.label).toBe("deploy-bot");
        expect(verified.sessionId).toBe(issued.sessionId);
        expect(verified.scopes).toEqual(AuthStandardClientScopes);
        expect(verified.method).toBe("bearer-access-token");
        expect(listedBeforeRevoke).toHaveLength(1);
        expect(listedBeforeRevoke[0]?.sessionId).toBe(issued.sessionId);
        expect("token" in (listedBeforeRevoke[0] ?? {})).toBe(false);
        expect(revoked).toBe(true);
        expect(listedAfterRevoke).toHaveLength(0);
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );
  },
);
