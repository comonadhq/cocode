import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  RelayApi,
  RelayAuthInvalidError,
  RelayClientAuth,
  RelayClientPrincipal,
} from "@cocode/contracts/relay";
import * as Sc from "@cocode/contracts/sharedContext";
import {
  RelaySharedContextEnvironmentAuth,
  SharedContextEnvironmentPrincipal,
} from "@cocode/contracts/sharedContextRelay";
import { EnvironmentId } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as SharedContextHttp from "./http.ts";
import * as SharedContextLedger from "./SharedContextLedger.ts";

const principal = {
  accountId: Schema.decodeSync(Sc.AccountId)("http-account"),
  environmentId: Schema.decodeSync(EnvironmentId)("http-env"),
  environmentPublicKey: "http-env-key",
  credentialId: "http-credential",
};
const view = Schema.decodeSync(Sc.BindingView)({
  accountId: principal.accountId,
  environmentId: principal.environmentId,
  bindingId: principal.credentialId,
  enabled: true,
  epoch: 1,
  head: 3,
  headChangeId: "change-three",
});
const cursor = Schema.decodeSync(Sc.SyncCursor)({
  epoch: 1,
  revision: 3,
  changeId: "change-three",
});
const bindingUrl = "https://relay.test/v1/shared-context/environment/binding";
const decodeSuppression = Schema.decodeSync(Sc.Suppression);
const encodeSuppression = Schema.encodeSync(Sc.Suppression);
const decodeControlReceipt = Schema.decodeSync(Sc.ControlReceipt);
const decodePublicationReceipt = Schema.decodeSync(Sc.PublicationReceipt);

it.effect(
  "[control:sc-synced-binding-query] the binding endpoint hands the ledger the decoded cursor query key, and no key as no cursor",
  () =>
    Effect.gen(function* () {
      const received: Array<Sc.SyncCursor | null> = [];
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(
          HttpApi.make("RelayApi").add(RelayApi.groups.sharedContextEnvironment),
        ).pipe(
          Layer.provide(SharedContextHttp.layerSharedContextEnvironmentApi),
          Layer.provide([
            Layer.mock(SharedContextLedger.SharedContextLedger, {
              binding: (_env, sent) =>
                Effect.sync(() => {
                  received.push(sent);
                  return view;
                }),
            }),
            Layer.succeed(RelaySharedContextEnvironmentAuth, {
              environmentBearer: (effect) =>
                Effect.provideService(effect, SharedContextEnvironmentPrincipal, principal),
            }),
          ]),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const statuses = [];
      for (const url of [
        bindingUrl,
        `${bindingUrl}?cursor=${encodeURIComponent(JSON.stringify(cursor))}`,
      ]) {
        const response = yield* httpEffect.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request(url, { headers: { authorization: "Bearer environment-credential" } }),
            ),
          ),
        );
        statuses.push(HttpServerResponse.toWeb(response).status);
      }
      expect({ statuses, received }).toEqual({ statuses: [200, 200], received: [null, cursor] });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "[control:sco-s1-summary-detail-http] [control:sco-s1-suppression-cursor-http] the account query endpoint decodes overview summary flags and suppressions queries and encodes suppressions results",
  () =>
    Effect.gen(function* () {
      const received: Array<Sc.AccountQuery> = [];
      const suppression = decodeSuppression({
        suppressionId: "sup-1",
        record: { recordId: "rec-1", revision: 1 },
        units: [{ sourceUnitId: "src-1" }],
        claimFingerprint: "0".repeat(64),
        state: "active",
        changedAt: 4,
      });
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(
          HttpApi.make("RelayApi").add(RelayApi.groups.sharedContextAccount),
        ).pipe(
          Layer.provide(SharedContextHttp.layerSharedContextAccountApi),
          Layer.provide([
            Layer.mock(SharedContextLedger.SharedContextLedger, {
              query: (_actor, query) =>
                Effect.sync(() => {
                  received.push(query);
                  if (query._tag === "suppressions") {
                    return {
                      _tag: "suppressions",
                      suppressions: [suppression],
                      next: query.after === null ? suppression.suppressionId : null,
                    } satisfies Sc.AccountQueryResult;
                  }
                  return { _tag: "not-enabled" } satisfies Sc.AccountQueryResult;
                }),
            }),
            Layer.succeed(RelayClientAuth, {
              clientBearer: (effect) =>
                Effect.provideService(effect, RelayClientPrincipal, {
                  userId: "http-account",
                  token: "http-user-token",
                }),
            }),
          ]),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const queriesUrl = "https://relay.test/v1/shared-context/queries";
      const payloads = [
        { query: { _tag: "overview" } },
        { query: { _tag: "overview", summary: false } },
        { query: { _tag: "overview", summary: true } },
        { query: { _tag: "suppressions", after: null, limit: 50 } },
        { query: { _tag: "suppressions", after: "sup-1", limit: 10 } },
      ];
      const replies: Array<{ readonly status: number; readonly body: unknown }> = [];
      for (const payload of payloads) {
        const response = yield* httpEffect.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request(queriesUrl, {
                method: "POST",
                headers: {
                  authorization: "Bearer user-session",
                  "content-type": "application/json",
                },
                body: JSON.stringify(payload),
              }),
            ),
          ),
        );
        const web = HttpServerResponse.toWeb(response);
        replies.push({ status: web.status, body: yield* Effect.promise(() => web.json()) });
      }
      expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200, 200]);
      expect(received).toEqual([
        { _tag: "overview" },
        { _tag: "overview", summary: false },
        { _tag: "overview", summary: true },
        { _tag: "suppressions", after: null, limit: 50 },
        { _tag: "suppressions", after: "sup-1", limit: 10 },
      ]);
      expect(replies[3]?.body).toEqual({
        _tag: "suppressions",
        suppressions: [encodeSuppression(suppression)],
        next: "sup-1",
      });
      expect(replies[4]?.body).toEqual({
        _tag: "suppressions",
        suppressions: [encodeSuppression(suppression)],
        next: null,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "[control:sco-s2-direct-auth-http] direct-only controls pass the account control route for user auth and fail at decode on environment propose-control",
  () =>
    Effect.gen(function* () {
      const controlled: Array<Sc.DirectAccountControlEnvelope> = [];
      let publishCalls = 0;
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            HttpApiBuilder.layer(
              HttpApi.make("RelayApi").add(
                RelayApi.groups.sharedContextAccount,
                RelayApi.groups.sharedContextEnvironment,
              ),
            ).pipe(
              Layer.provide([
                SharedContextHttp.layerSharedContextAccountApi,
                SharedContextHttp.layerSharedContextEnvironmentApi,
              ]),
              Layer.provide([
                Layer.mock(SharedContextLedger.SharedContextLedger, {
                  control: (actor, envelope) =>
                    Effect.sync(() => {
                      controlled.push(envelope);
                      return decodeControlReceipt({
                        actor: actor.accountId,
                        accountRevision: 2,
                        outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
                      });
                    }),
                  publish: () =>
                    Effect.sync(() => {
                      publishCalls += 1;
                      return decodePublicationReceipt({
                        accountRevision: 2,
                        replayed: false,
                        items: [],
                      });
                    }),
                }),
                Layer.succeed(RelayClientAuth, {
                  clientBearer: (effect, { credential }) =>
                    Effect.gen(function* () {
                      if (Redacted.value(credential) !== "user-session") {
                        return yield* new RelayAuthInvalidError({
                          code: "auth_invalid",
                          reason: "invalid_bearer",
                          traceId: "test-trace",
                        });
                      }
                      return yield* Effect.provideService(effect, RelayClientPrincipal, {
                        userId: "http-account",
                        token: "user-session",
                      });
                    }),
                }),
                Layer.succeed(RelaySharedContextEnvironmentAuth, {
                  environmentBearer: (effect) =>
                    Effect.provideService(effect, SharedContextEnvironmentPrincipal, principal),
                }),
              ]),
              Layer.provide(HttpServer.layerServices),
            ),
            { disableLogger: true },
          ),
        ),
        (handle) => Effect.promise(() => handle.dispose()),
      );

      const postJson = (url: string, bearer: string, body: unknown) =>
        Effect.promise(() =>
          app.handler(
            new Request(url, {
              method: "POST",
              headers: {
                authorization: `Bearer ${bearer}`,
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            }),
          ),
        ).pipe(Effect.map((response) => response.status));

      const controlsUrl = "https://relay.test/v1/shared-context/controls";
      const publicationsUrl = "https://relay.test/v1/shared-context/environment/publications";
      const validProposer = {
        _tag: "thread-agent",
        threadId: "thread-1",
        driver: "codex",
      };
      const renameCommand = {
        _tag: "rename-shared-project",
        sharedProjectId: "project-1",
        name: "Renamed Project",
        expectedChangedAt: 1,
      };
      const threadCaptureCommand = {
        _tag: "set-thread-capture",
        environmentId: principal.environmentId,
        threadId: "thread-1",
        enabled: false,
      };

      const directRenameStatus = yield* postJson(controlsUrl, "user-session", {
        idempotencyKey: "direct-rename",
        command: renameCommand,
      });
      const directCaptureStatus = yield* postJson(controlsUrl, "user-session", {
        idempotencyKey: "direct-capture",
        command: threadCaptureCommand,
      });
      const envCredentialOnAccountRouteStatus = yield* postJson(
        controlsUrl,
        "environment-credential",
        {
          idempotencyKey: "env-on-account",
          command: threadCaptureCommand,
        },
      );
      const proposeRenameStatus = yield* postJson(publicationsUrl, "environment-credential", {
        idempotencyKey: "propose-rename",
        batch: {
          _tag: "propose-control",
          proposer: validProposer,
          command: renameCommand,
        },
      });
      const proposeCaptureStatus = yield* postJson(publicationsUrl, "environment-credential", {
        idempotencyKey: "propose-capture",
        batch: {
          _tag: "propose-control",
          proposer: validProposer,
          command: threadCaptureCommand,
        },
      });
      const proposeAllowedStatus = yield* postJson(publicationsUrl, "environment-credential", {
        idempotencyKey: "propose-allowed",
        batch: {
          _tag: "propose-control",
          proposer: validProposer,
          command: { _tag: "create-shared-project", name: "Allowed proposal" },
        },
      });

      expect({
        directRenameStatus,
        directCaptureStatus,
        envCredentialOnAccountRouteStatus,
        proposeRenameStatus,
        proposeCaptureStatus,
        proposeAllowedStatus,
        controlledTags: controlled.map((envelope) => envelope.command._tag),
        publishCalls,
      }).toEqual({
        directRenameStatus: 200,
        directCaptureStatus: 200,
        envCredentialOnAccountRouteStatus: 401,
        proposeRenameStatus: 400,
        proposeCaptureStatus: 400,
        proposeAllowedStatus: 200,
        controlledTags: ["rename-shared-project", "set-thread-capture"],
        publishCalls: 1,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "[control:sco-s3-reviewed-digest-http] control endpoint preserves reviewedPreviewDigest on decide-control-request envelopes",
  () =>
    Effect.gen(function* () {
      const received: Array<Sc.DirectAccountControlEnvelope> = [];
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(
          HttpApi.make("RelayApi").add(RelayApi.groups.sharedContextAccount),
        ).pipe(
          Layer.provide(SharedContextHttp.layerSharedContextAccountApi),
          Layer.provide([
            Layer.mock(SharedContextLedger.SharedContextLedger, {
              control: (_actor, envelope) =>
                Effect.sync(() => {
                  received.push(envelope);
                  return decodeControlReceipt({
                    actor: "http-account",
                    accountRevision: 2,
                    outcome: { _tag: "applied", refs: [] },
                  });
                }),
            }),
            Layer.succeed(RelayClientAuth, {
              clientBearer: (effect) =>
                Effect.provideService(effect, RelayClientPrincipal, {
                  userId: "http-account",
                  token: "http-user-token",
                }),
            }),
          ]),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const digest = "a".repeat(64);
      const response = yield* httpEffect.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("https://relay.test/v1/shared-context/controls", {
              method: "POST",
              headers: {
                authorization: "Bearer user-session",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                idempotencyKey: "decide-with-reviewed-digest",
                command: {
                  _tag: "decide-control-request",
                  requestId: "req-reviewed-1",
                  decision: "accept",
                },
                reviewedPreviewDigest: digest,
              }),
            }),
          ),
        ),
      );
      expect(HttpServerResponse.toWeb(response).status).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0]?.reviewedPreviewDigest).toBe(digest);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "[control:b02-batch-auth-http] HTTP routes allow batch-control and forget-batch-preview only for authenticated account users and reject them on environment publish",
  () =>
    Effect.gen(function* () {
      const controlled: Array<Sc.DirectAccountControlEnvelope> = [];
      const queried: Array<Sc.AccountQuery> = [];
      let publishCalls = 0;
      const digest = "b".repeat(64);
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            HttpApiBuilder.layer(
              HttpApi.make("RelayApi")
                .add(RelayApi.groups.sharedContextAccount)
                .add(RelayApi.groups.sharedContextEnvironment),
            ).pipe(
              Layer.provide([
                SharedContextHttp.layerSharedContextAccountApi,
                SharedContextHttp.layerSharedContextEnvironmentApi,
              ]),
              Layer.provide([
                Layer.mock(SharedContextLedger.SharedContextLedger, {
                  control: (_actor, envelope) =>
                    Effect.sync(() => {
                      controlled.push(envelope);
                      return decodeControlReceipt({
                        actor: "http-account",
                        accountRevision: 4,
                        outcome: { _tag: "batch", items: [{ _tag: "applied", refs: [] }] },
                      });
                    }),
                  query: (_actor, query) =>
                    Effect.sync(() => {
                      queried.push(query);
                      return {
                        _tag: "forget-batch-preview" as const,
                        preview: {
                          records: [
                            {
                              recordId: Sc.RecordId.make("rec-1"),
                              revision: Sc.RecordRevision.make(1),
                            },
                          ],
                          units: [],
                          collateral: [],
                          digest: Sc.ContentDigest.make(digest),
                        },
                      };
                    }),
                  publish: () =>
                    Effect.sync(() => {
                      publishCalls += 1;
                      return {
                        accountRevision: Sc.AccountRevision.make(1),
                        replayed: false,
                        items: [],
                      };
                    }),
                }),
                Layer.succeed(RelayClientAuth, {
                  clientBearer: (effect, { credential }) =>
                    Effect.gen(function* () {
                      if (Redacted.value(credential) !== "user-session") {
                        return yield* new RelayAuthInvalidError({
                          code: "auth_invalid",
                          reason: "invalid_bearer",
                          traceId: "test-trace",
                        });
                      }
                      return yield* Effect.provideService(effect, RelayClientPrincipal, {
                        userId: "http-account",
                        token: "http-user-token",
                      });
                    }),
                }),
                Layer.succeed(RelaySharedContextEnvironmentAuth, {
                  environmentBearer: (effect) =>
                    Effect.provideService(effect, SharedContextEnvironmentPrincipal, principal),
                }),
              ]),
              Layer.provide(HttpServer.layerServices),
            ),
            { disableLogger: true },
          ),
        ),
        (handle) => Effect.promise(() => handle.dispose()),
      );
      const send = (path: string, bearer: string, body: unknown) =>
        Effect.promise(() =>
          app.handler(
            new Request(`https://relay.test${path}`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${bearer}`,
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            }),
          ),
        ).pipe(Effect.map((response) => response.status));

      const batchCommand = {
        _tag: "batch-control",
        items: [
          {
            _tag: "resolve-review",
            reviewItem: { recordId: "rec-1", revision: 1 },
            resolution: "dismiss",
          },
        ],
      };

      const batchStatus = yield* send("/v1/shared-context/controls", "user-session", {
        idempotencyKey: "http-batch-1",
        command: batchCommand,
      });
      const envOnAccountStatus = yield* send(
        "/v1/shared-context/controls",
        "environment-credential",
        {
          idempotencyKey: "env-batch-on-account",
          command: batchCommand,
        },
      );
      const previewStatus = yield* send("/v1/shared-context/queries", "user-session", {
        query: {
          _tag: "forget-batch-preview",
          records: [{ recordId: "rec-1", revision: 1 }],
        },
      });
      const envPublishStatus = yield* send(
        "/v1/shared-context/environment/publications",
        "environment-credential",
        {
          idempotencyKey: "env-batch-attempt",
          batch: {
            _tag: "propose-control",
            proposer: { _tag: "thread-agent", threadId: "t-1", driver: "codex" },
            command: batchCommand,
          },
        },
      );

      expect({
        batchStatus,
        envOnAccountStatus,
        previewStatus,
        envPublishStatus,
        controlledTags: controlled.map((entry) => entry.command._tag),
        queriedTags: queried.map((entry) => entry._tag),
        publishCalls,
      }).toEqual({
        batchStatus: 200,
        envOnAccountStatus: 401,
        previewStatus: 200,
        envPublishStatus: 400,
        controlledTags: ["batch-control"],
        queriedTags: ["forget-batch-preview"],
        publishCalls: 0,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
