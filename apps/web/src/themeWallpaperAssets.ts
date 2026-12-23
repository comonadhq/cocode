import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ThemeWallpaperAsset } from "@cocode/contracts/themeWallpaper";
import { EnvironmentRegistry } from "@cocode/client-runtime/connection";
import { executeConnectedEnvironmentHttpRequest } from "@cocode/client-runtime/state/environmentHttpAuth";
import { inspectThemeWallpaper } from "@cocode/shared/themeWallpaperImage";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "./connection/runtime";
import { appAtomRegistry } from "./rpc/atomRegistry";
import type { ThemeWallpaperSource } from "./themeWallpaperStorage";

type Request<A, E, R> = Parameters<
  typeof executeConnectedEnvironmentHttpRequest<"themeWallpapers", A, E, R>
>[0];

function runWallpaperRequest<A, E>(
  environmentId: EnvironmentId,
  request: Omit<Request<A, E, never>, "group" | "timeoutMs">,
  signal?: AbortSignal,
): Promise<A> {
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        Effect.flatMap(EnvironmentRegistry.EnvironmentRegistry, (registry) =>
          registry.run(
            environmentId,
            executeConnectedEnvironmentHttpRequest({
              ...request,
              group: "themeWallpapers",
              timeoutMs: 15_000,
            }),
          ),
        ).pipe(Effect.provide(context)),
      ),
    ),
    signal === undefined ? undefined : { signal },
  );
}

export async function decodeThemeWallpaper(bytes: Uint8Array): Promise<Blob> {
  const image = inspectThemeWallpaper(bytes);
  if (image === null)
    throw new Error("Choose a static PNG, JPEG, or WebP within the wallpaper size limits.");
  const blob = new Blob([new Uint8Array(bytes)], { type: image.mimeType });
  const bitmap = await createImageBitmap(blob);
  bitmap.close();
  return blob;
}

export async function readThemeWallpaper(
  source: ThemeWallpaperSource,
  signal: AbortSignal,
): Promise<Blob> {
  const bytes =
    source.kind === "uploaded"
      ? await runWallpaperRequest(
          source.environmentId,
          {
            method: "GET",
            url: (urls) => urls.uploaded({ params: { id: source.id } }),
            request: ({ client, headers }) =>
              client.uploaded({ params: { id: source.id }, headers }),
            requestInit: { redirect: "error" },
          },
          signal,
        )
      : await runWallpaperRequest(
          source.environmentId,
          {
            method: "GET",
            url: (urls) =>
              urls.published({ params: { themeId: source.themeId, revision: source.revision } }),
            request: ({ client, headers }) =>
              client.published({
                params: { themeId: source.themeId, revision: source.revision },
                headers,
              }),
            requestInit: { redirect: "error" },
          },
          signal,
        );
  return decodeThemeWallpaper(bytes);
}

export function uploadThemeWallpaper(asset: ThemeWallpaperAsset, bytes: Uint8Array): Promise<void> {
  return runWallpaperRequest(asset.environmentId, {
    method: "POST",
    url: (urls) => urls.upload({ params: { id: asset.id } }),
    request: ({ client, headers }) =>
      client.upload({ params: { id: asset.id }, headers, payload: bytes }),
    requestInit: { redirect: "error" },
  });
}

export function removeThemeWallpaper(
  asset: ThemeWallpaperAsset,
  signal: AbortSignal,
): Promise<void> {
  return runWallpaperRequest(
    asset.environmentId,
    {
      method: "POST",
      url: (urls) => urls.remove({ params: { id: asset.id } }),
      request: ({ client, headers }) =>
        client.remove({
          params: { id: asset.id },
          headers: { ...headers, "content-type": "application/octet-stream" },
        }),
      requestInit: { redirect: "error" },
    },
    signal,
  );
}
