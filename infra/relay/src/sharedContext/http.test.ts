import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RelayApi } from "@cocode/contracts/relay";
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
