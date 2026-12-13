import {
  RELAY_MCP_CLIENT_SNAPSHOT_MAX_CLIENTS,
  RelayMcpClientSnapshot,
} from "@cocode/contracts/relay";
import { normalizeRelayIssuer, RELAY_MCP_CLIENTS_PUBLISH_TYP } from "@cocode/shared/relayJwt";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as McpClients from "../auth/McpClients.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { readRelayConnection, RELAY_ISSUER_SECRET } from "../cloud/config.ts";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import { makeRelayEnvironmentClient } from "./relayEnvironmentClient.ts";

export const MCP_CLIENT_MIRROR_DEBOUNCE = Duration.seconds(5);
export const MCP_CLIENT_MIRROR_RESYNC_INTERVAL = Duration.hours(1);
const PUBLISH_PROOF_TTL = Duration.minutes(5);

export class McpClientMirror extends Context.Service<
  McpClientMirror,
  {
    readonly requestCatchUp: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("cocode/relay/McpClientMirror") {}

const encodeSnapshot = Schema.encodeEffect(Schema.toCodecJson(RelayMcpClientSnapshot));

const isMcpClientChange = (change: SessionStore.SessionCredentialChange) =>
  change.type === "clientRemoved" ||
  change.clientSession.subject === SessionStore.MCP_CLIENT_SUBJECT;

const epochSeconds = (dateTime: DateTime.Utc) => Math.floor(dateTime.epochMilliseconds / 1_000);

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const mcpClients = yield* McpClients.McpClients;
  const sessions = yield* SessionStore.SessionStore;
  const random = yield* SecureRandom.SecureRandom;
  const signingKey = yield* EnvironmentSigningKey;
  const httpClient = yield* HttpClient.HttpClient;
  const publishRequests = yield* Queue.dropping<void>(1);
  const requestPublish = Queue.offer(publishRequests, undefined).pipe(Effect.asVoid);

  const publish = Effect.fn("McpClientMirror.publish")(
    function* () {
      const connection = yield* readRelayConnection.pipe(
        Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      );
      if (connection === null) return;
      const issuer = Option.match(yield* secrets.get(RELAY_ISSUER_SECRET), {
        onNone: () => connection.url,
        onSome: (bytes) => new TextDecoder().decode(bytes),
      });
      const environmentId = yield* serverEnvironment.getEnvironmentId;
      const clients = yield* mcpClients.list;
      const now = yield* DateTime.now;
      const snapshot = yield* encodeSnapshot({
        generatedAt: now,
        clients: clients.slice(0, RELAY_MCP_CLIENT_SNAPSHOT_MAX_CLIENTS),
      });
      const proof = yield* signingKey.sign({
        typ: RELAY_MCP_CLIENTS_PUBLISH_TYP,
        payload: {
          iss: `cocode-env:${environmentId}`,
          aud: normalizeRelayIssuer(issuer),
          sub: environmentId,
          jti: yield* random.uuidV4(),
          iat: epochSeconds(now),
          exp: epochSeconds(DateTime.addDuration(now, PUBLISH_PROOF_TTL)),
          environmentId,
          snapshot,
        },
      });
      const relay = yield* makeRelayEnvironmentClient(connection).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
      );
      yield* relay.server
        .publishMcpClients({ params: { environmentId }, payload: { proof } })
        .pipe(Effect.timeout("10 seconds"));
      yield* Effect.logDebug("Published the MCP client snapshot to CoCode Connect.", {
        clients: clients.length,
      });
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logWarning("Could not publish the MCP client snapshot to CoCode Connect.", {
            cause,
          }),
    ),
  );

  const start: McpClientMirror["Service"]["start"] = Effect.fn("McpClientMirror.start")(
    function* () {
      yield* forkParked(
        sessions.streamChanges.pipe(
          Stream.filter(isMcpClientChange),
          Stream.debounce(MCP_CLIENT_MIRROR_DEBOUNCE),
          Stream.runForEach(() => requestPublish),
        ),
      );
      yield* forkParked(
        requestPublish.pipe(Effect.repeat(Schedule.spaced(MCP_CLIENT_MIRROR_RESYNC_INTERVAL))),
      );
      yield* forkParked(
        Queue.take(publishRequests).pipe(Effect.andThen(publish), Effect.forever()),
      );
    },
  );

  return McpClientMirror.of({
    requestCatchUp: Effect.fn("McpClientMirror.requestCatchUp")(() => requestPublish),
    start,
  });
});

export const layer = Layer.effect(McpClientMirror, make);
