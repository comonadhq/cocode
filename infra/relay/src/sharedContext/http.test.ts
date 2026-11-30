import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RelayApi, RelayClientAuth, RelayClientPrincipal } from "@cocode/contracts/relay";
import * as Sc from "@cocode/contracts/sharedContext";
import {
  RelaySharedContextEnvironmentAuth,
  SharedContextEnvironmentPrincipal,
} from "@cocode/contracts/sharedContextRelay";
import { EnvironmentId } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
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
