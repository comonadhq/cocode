import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { AccountRevision, ChangeId, SyncEpoch } from "@cocode/contracts/sharedContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CLOUD_LINKED_USER_ID,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SharedContextRelayClient from "./SharedContextRelayClient.ts";

interface Request {
  readonly url: string;
  readonly authorization: string | null;
  readonly environmentId: EnvironmentId;
}
const layerFor = (
  respond: (
    request: Request,
    secrets: ServerSecretStore.ServerSecretStore["Service"],
  ) => Promise<Response>,
) => {
  const dependencies = Layer.merge(ServerSecretStore.layer, ServerEnvironment.layerIdentity).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-shared-relay-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const transport = Layer.effect(
    FetchHttpClient.Fetch,
    Effect.gen(function* () {
      const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const environmentId = yield* environment.getEnvironmentId;
      return Object.assign(
        (
          input: Parameters<typeof globalThis.fetch>[0],
          init?: Parameters<typeof globalThis.fetch>[1],
        ) =>
          respond(
            {
              url: String(input),
              authorization: new Headers(init?.headers).get("authorization"),
              environmentId,
            },
            secrets,
          ),
        { preconnect: () => {} },
      );
    }),
  );
  return SharedContextRelayClient.layer.pipe(
    Layer.provideMerge(transport),
    Layer.provideMerge(dependencies),
  );
};

it.effect(
  "reads the current relay credential for each call, sends the applied cursor, and trusts the verified binding account [control:sc-binding-request-credential]",
  () => {
    const calls: { readonly url: string; readonly authorization: string | null }[] = [];
    const testLayer = layerFor(({ url, authorization, environmentId }) => {
      calls.push({ url, authorization });
      return Promise.resolve(
        Response.json({
          accountId: url.startsWith("https://relay-two.example.test")
            ? "verified-two"
            : "verified-one",
          environmentId,
          bindingId: "binding-one",
          enabled: true,
          epoch: 1,
          head: 0,
          headChangeId: null,
        }),
      );
    });
    return Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
      const bytes = (value: string) => new TextEncoder().encode(value);
      yield* secrets.set(CLOUD_LINKED_USER_ID, bytes("unverified-local-user"));
      yield* secrets.set(RELAY_URL_SECRET, bytes("https://relay-one.example.test"));
      yield* secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, bytes("fixture-credential-one"));
      const first = yield* relay.binding(null);
      yield* secrets.set(RELAY_URL_SECRET, bytes("https://relay-two.example.test"));
      yield* secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, bytes("fixture-credential-two"));
      const second = yield* relay.binding({
        epoch: SyncEpoch.make(1),
        revision: AccountRevision.make(3),
        changeId: ChangeId.make("change-three"),
      });
      expect([first.accountId, second.accountId]).toEqual(["verified-one", "verified-two"]);
      expect(calls).toEqual([
        {
          url: "https://relay-one.example.test/v1/shared-context/environment/binding",
          authorization: "Bearer fixture-credential-one",
        },
        {
          url: "https://relay-two.example.test/v1/shared-context/environment/binding?cursor=%7B%22epoch%22%3A1%2C%22revision%22%3A3%2C%22changeId%22%3A%22change-three%22%7D",
          authorization: "Bearer fixture-credential-two",
        },
      ]);
    }).pipe(Effect.provide(testLayer));
  },
);

it.effect(
  "keeps typed failures and their causes with safe public messages [control:sc-switch-typed-relay-failures] [control:sc-relay-failure-cause]",
  () => {
    const cases: ReadonlyArray<{ readonly status: number; readonly body: unknown }> = [
      {
        status: 403,
        body: {
          _tag: "SharedContextBindingRevokedError",
          code: "binding_revoked",
          traceId: "trace",
        },
      },
      {
        status: 403,
        body: {
          _tag: "SharedContextRelinkRequiredError",
          code: "relink_required",
          traceId: "trace",
        },
      },
      {
        status: 503,
        body: {
          _tag: "SharedContextRecoveryHoldError",
          code: "recovery_hold",
          reason: "restore-epoch-unverified",
          traceId: "trace",
        },
      },
      {
        status: 409,
        body: {
          _tag: "SharedContextNotEnabledError",
          code: "shared_context_not_enabled",
          traceId: "trace",
        },
      },
      {
        status: 409,
        body: {
          _tag: "SharedContextSnapshotChangedError",
          code: "snapshot_changed",
          traceId: "trace",
        },
      },
      {
        status: 409,
        body: {
          _tag: "SharedContextUploadRejectedError",
          code: "upload_rejected",
          reason: "policy",
          traceId: "trace",
        },
      },
      {
        status: 409,
        body: {
          _tag: "SharedContextUploadRejectedError",
          code: "upload_rejected",
          reason: "capacity",
          traceId: "trace",
        },
      },
      {
        status: 409,
        body: {
          _tag: "SharedContextUploadRejectedError",
          code: "upload_rejected",
          reason: "integrity",
          traceId: "trace",
        },
      },
      { status: 502, body: "<html>Bad gateway</html>" },
      { status: 503, body: "<html>Service unavailable</html>" },
      { status: 200, body: { malformed: true } },
    ];
    let index = 0;
    const testLayer = layerFor(() => {
      const current = cases[index++];
      return current === undefined
        ? Promise.reject(new Error("Transport failed with Bearer fixture-secret"))
        : Promise.resolve(
            typeof current.body === "string"
              ? new Response(current.body, {
                  status: current.status,
                  headers: { "content-type": "text/html" },
                })
              : Response.json(current.body, { status: current.status }),
          );
    });
    return Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
      yield* secrets.set(RELAY_URL_SECRET, new TextEncoder().encode("https://relay.example.test"));
      yield* secrets.set(
        RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
        new TextEncoder().encode("fixture-secret"),
      );
      const results: { readonly failure: string; readonly causePresent: boolean }[] = [];
      for (let item = 0; item <= cases.length; item += 1) {
        const error = yield* relay.binding(null).pipe(Effect.flip);
        results.push({ failure: error.failure, causePresent: Object.hasOwn(error, "cause") });
        expect(error.message).not.toContain("fixture-secret");
        if (item === 0)
          expect(error).toMatchObject({
            cause: { _tag: "SharedContextBindingRevokedError", traceId: "trace" },
          });
      }
      expect(results).toEqual([
        { failure: "authority-revoked", causePresent: true },
        { failure: "relink-required", causePresent: true },
        { failure: "recovery-hold", causePresent: true },
        { failure: "not-enabled", causePresent: true },
        { failure: "snapshot-changed", causePresent: true },
        { failure: "policy", causePresent: true },
        { failure: "capacity", causePresent: true },
        { failure: "integrity", causePresent: true },
        { failure: "relay-unreachable", causePresent: true },
        { failure: "relay-unreachable", causePresent: true },
        { failure: "protocol-error", causePresent: true },
        { failure: "relay-unreachable", causePresent: true },
      ]);
    }).pipe(Effect.provide(testLayer));
  },
);

it.effect(
  "rejects a relay response after the request deadline [control:sc-relay-request-bound]",
  () =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<Request>();
      const response = Promise.withResolvers<Response>();
      const testLayer = layerFor((request) => {
        Queue.offerUnsafe(requests, request);
        return response.promise;
      });
      yield* Effect.gen(function* () {
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
        yield* secrets.set(
          RELAY_URL_SECRET,
          new TextEncoder().encode("https://relay.example.test"),
        );
        yield* secrets.set(
          RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
          new TextEncoder().encode("fixture-credential"),
        );
        const pending = yield* relay.binding(null).pipe(
          Effect.match({
            onSuccess: (binding) => ({ kind: "binding", accountId: binding.accountId }),
            onFailure: (error) => ({ kind: "error", failure: error.failure }),
          }),
          Effect.forkChild,
        );
        const received = yield* Queue.take(requests);
        yield* TestClock.adjust(SharedContextRelayClient.SHARED_CONTEXT_RELAY_REQUEST_TIMEOUT_MS);
        response.resolve(
          Response.json({
            accountId: "account-one",
            environmentId: received.environmentId,
            bindingId: "binding-one",
            enabled: true,
            epoch: 1,
            head: 0,
            headChangeId: null,
          }),
        );
        expect(yield* Fiber.join(pending)).toEqual({
          kind: "error",
          failure: "relay-unreachable",
        });
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "refuses an old-account response after its local credential changes [control:sc-switch-old-response]",
  () =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<Request>();
      const response = Promise.withResolvers<Response>();
      const testLayer = layerFor((request) => {
        Queue.offerUnsafe(requests, request);
        return response.promise;
      });
      yield* Effect.gen(function* () {
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
        yield* secrets.set(
          RELAY_URL_SECRET,
          new TextEncoder().encode("https://relay.example.test"),
        );
        yield* secrets.set(
          RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
          new TextEncoder().encode("fixture-old-credential"),
        );
        const pending = yield* relay.binding(null).pipe(
          Effect.match({
            onSuccess: (binding) => ({ kind: "binding", accountId: binding.accountId }),
            onFailure: (error) => ({ kind: "error", failure: error.failure }),
          }),
          Effect.forkChild,
        );
        const received = yield* Queue.take(requests);
        yield* secrets.set(
          RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
          new TextEncoder().encode("fixture-new-credential"),
        );
        response.resolve(
          Response.json({
            accountId: "old-account",
            environmentId: received.environmentId,
            bindingId: "old-binding",
            enabled: true,
            epoch: 1,
            head: 0,
            headChangeId: null,
          }),
        );
        const outcome = yield* Fiber.join(pending);
        expect(outcome).toEqual({ kind: "error", failure: "connection-changed" });
      }).pipe(Effect.provide(testLayer));
    }),
);
