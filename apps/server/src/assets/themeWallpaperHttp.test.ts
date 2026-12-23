import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "@cocode/contracts/auth";
import { AuthSessionId } from "@cocode/contracts/baseSchemas";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentThemeWallpapersHttpApi,
} from "@cocode/contracts/environmentHttp";
import { THEME_WALLPAPER_MAX_BYTES } from "@cocode/contracts/themeWallpaper";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as ThemeWallpaperStore from "./ThemeWallpaperStore.ts";
import * as ThemeWallpaperHttp from "./themeWallpaperHttp.ts";

const fixtureAuth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const subject = request.headers["x-fixture-subject"] ?? "owner";
    const scopes = new Set(
      request.headers["x-fixture-read-only"] === "true"
        ? [AuthOrchestrationReadScope]
        : [AuthOrchestrationReadScope, AuthSettingsWriteScope],
    );
    return yield* effect.pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        sessionId: AuthSessionId.make(subject),
        subject,
        method: "bearer-access-token",
        scopes,
      }),
    );
  }),
);

const uploadedPath = "/api/themes/wallpapers/uploaded/3d20ff99-cdc9-4d0a-8612-79c990ad42fd";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9kAAAAASUVORK5CYII=",
  "base64",
);

it.effect(
  "[control:int-wallpaper-owner] authorizes wallpaper transfers and keeps retries and removal owner-scoped",
  () =>
    Effect.gen(function* () {
      const { handler, dispose } = HttpRouter.toWebHandler(
        HttpApiBuilder.layer(
          HttpApi.make("environment").add(EnvironmentThemeWallpapersHttpApi),
        ).pipe(
          Layer.provide(ThemeWallpaperHttp.layer),
          Layer.provide(fixtureAuth),
          Layer.provide(Layer.mergeAll(ThemeWallpaperStore.layer, EnvironmentTheme.layer)),
          Layer.provide(ServerSettingsService.layerTest()),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "wallpaper-http-" })),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provide(HttpServer.layerServices),
        ),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const context = yield* Layer.build(NodeServices.layer);
      const call = (pathname: string, init?: RequestInit) =>
        Effect.promise(() => handler(new Request(`http://localhost${pathname}`, init), context));
      const upload = (
        bytes: NonNullable<RequestInit["body"]>,
        additionalHeaders: Record<string, string> = {},
      ) =>
        call(uploadedPath, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", ...additionalHeaders },
          body: bytes,
        });
      const remove = (headers: Record<string, string> = {}) =>
        call(`${uploadedPath}/remove`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", ...headers },
        });

      expect((yield* upload(PNG, { "x-fixture-read-only": "true" })).status).toBe(403);
      expect((yield* upload(new Uint8Array(THEME_WALLPAPER_MAX_BYTES + 1))).status).toBe(400);
      expect((yield* upload("invalid image")).status).toBe(400);
      expect((yield* call(uploadedPath)).status).toBe(404);
      expect((yield* upload(PNG)).status).toBe(204);
      expect((yield* upload(PNG)).status).toBe(204);

      const different = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGBgYAAAAAYAAXKCmeoAAAAASUVORK5CYII=",
        "base64",
      );
      expect((yield* upload(different)).status).toBe(400);
      const other = { "x-fixture-subject": "other" };
      expect((yield* call(uploadedPath, { headers: other })).status).toBe(404);
      expect((yield* remove(other)).status).toBe(204);

      const response = yield* call(uploadedPath);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(Buffer.from(yield* Effect.promise(() => response.arrayBuffer()))).toEqual(PNG);
      expect((yield* call(`${uploadedPath}/remove`, { method: "POST" })).status).toBe(400);
      expect((yield* remove()).status).toBe(204);
      expect((yield* call(uploadedPath)).status).toBe(404);
    }),
);
