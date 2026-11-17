import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentHttpApi,
  THEME_WALLPAPER_MAX_BYTES,
  ThemeWallpaperMissing,
  ThemeWallpaperRejected,
} from "@cocode/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { ThemeWallpaperStore } from "./ThemeWallpaperStore.ts";

const imageResponse = (bytes: Uint8Array) =>
  HttpServerResponse.uint8Array(bytes, {
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "themeWallpapers",
  Effect.fnUntraced(function* (handlers) {
    const published = yield* EnvironmentThemeService;
    const store = yield* ThemeWallpaperStore;
    const transfers = yield* Semaphore.make(2);
    const withinLimit = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      transfers
        .withPermitsIfAvailable(1)(operation)
        .pipe(
          Effect.flatMap(
            Option.match({
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new ThemeWallpaperRejected({ reason: "busy" })),
            }),
          ),
        );

    return handlers
      .handleRaw(
        "published",
        Effect.fn("environment.themeWallpapers.published")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const bytes = yield* withinLimit(
            published.readWallpaper(args.params.themeId, args.params.revision),
          );
          if (bytes === null) return yield* new ThemeWallpaperMissing();
          return imageResponse(bytes);
        }),
      )
      .handleRaw(
        "uploaded",
        Effect.fn("environment.themeWallpapers.uploaded")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          const session = yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const bytes = yield* withinLimit(store.read(session.subject, args.params.id)).pipe(
            Effect.catchTags({
              PlatformError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
          return imageResponse(bytes);
        }),
      )
      .handleRaw(
        "upload",
        Effect.fn("environment.themeWallpapers.upload")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          const session = yield* requireEnvironmentScope(AuthSettingsWriteScope);
          const contentType = args.request.headers["content-type"]
            ?.split(";", 1)[0]
            ?.trim()
            .toLowerCase();
          if (
            contentType !== "application/octet-stream" ||
            Number(args.request.headers["content-length"]) > THEME_WALLPAPER_MAX_BYTES
          ) {
            return yield* new ThemeWallpaperRejected({ reason: "invalid_image" });
          }
          yield* withinLimit(
            Effect.gen(function* () {
              const bytes = yield* args.request.arrayBuffer.pipe(
                Effect.provideService(
                  HttpServerRequest.MaxBodySize,
                  ByteSize.bytes(THEME_WALLPAPER_MAX_BYTES),
                ),
                Effect.mapError(() => new ThemeWallpaperRejected({ reason: "invalid_image" })),
              );
              yield* store.put(session.subject, args.params.id, new Uint8Array(bytes));
            }),
          ).pipe(
            Effect.catchTags({
              PlatformError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
          return HttpServerResponse.empty({ status: 204 });
        }),
      )
      .handle(
        "remove",
        Effect.fn("environment.themeWallpapers.remove")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          const session = yield* requireEnvironmentScope(AuthSettingsWriteScope);
          yield* store.remove(session.subject, args.params.id).pipe(
            Effect.catchTags({
              PlatformError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
        }),
      );
  }),
);
