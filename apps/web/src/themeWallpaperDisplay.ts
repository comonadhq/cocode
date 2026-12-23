import { AuthSettingsWriteScope } from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Option from "effect/Option";

import { subscribeAtomChanges } from "./rpc/atomRegistry";
import { environmentSession, readEnvironmentScope } from "./state/session";
import {
  readSavedThemeWallpapers,
  subscribeToAppliedWallpaper,
  subscribeToCustomThemes,
} from "./themePalette";
import { readThemeWallpaper, removeThemeWallpaper } from "./themeWallpaperAssets";
import {
  forgetWallpaperRemoval,
  readWallpaperRemovals,
  WALLPAPER_CLEANUP_CHANGED_EVENT,
  WALLPAPER_CLEANUP_PREFIX,
  wallpaperKey,
  type ThemeWallpaperSource,
} from "./themeWallpaperStorage";

const RETRY_DELAYS = [1_000, 2_000, 4_000, 8_000];

export function createThemeWallpaperDisplay(input: {
  readonly read: (source: ThemeWallpaperSource, signal: AbortSignal) => Promise<Blob>;
  readonly paint: (image: string | null) => void;
}) {
  let selected: ThemeWallpaperSource | null = null;
  let objectUrl: string | null = null;
  let request: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const read = (source: ThemeWallpaperSource, attempt: number) => {
    const active = new AbortController();
    request = active;
    void input.read(source, active.signal).then(
      (image) => {
        if (request !== active) return;
        request = null;
        objectUrl = URL.createObjectURL(image);
        input.paint(objectUrl);
      },
      () => {
        if (request !== active) return;
        request = null;
        const delay = RETRY_DELAYS[attempt];
        if (delay === undefined) return;
        retry = setTimeout(() => {
          retry = undefined;
          read(source, attempt + 1);
        }, delay);
      },
    );
  };

  const stop = () => {
    clearTimeout(retry);
    retry = undefined;
    request?.abort();
    request = null;
    if (objectUrl === null) return;
    input.paint(null);
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };

  return {
    select(source: ThemeWallpaperSource | null) {
      if (
        source === null
          ? selected === null
          : selected !== null && wallpaperKey(selected) === wallpaperKey(source)
      )
        return;
      stop();
      selected = source;
      if (source !== null) read(source, 0);
    },
    recover() {
      if (selected === null || objectUrl !== null || request !== null) return;
      clearTimeout(retry);
      retry = undefined;
      read(selected, 0);
    },
    dispose() {
      selected = null;
      stop();
    },
  };
}

export function startThemeWallpaperDisplay(): () => void {
  const root = document.documentElement;
  const display = createThemeWallpaperDisplay({
    read: readThemeWallpaper,
    paint: (url) => {
      root.toggleAttribute("data-theme-wallpaper", url !== null);
      if (url === null) root.style.removeProperty("--theme-wallpaper-image");
      else root.style.setProperty("--theme-wallpaper-image", `url("${url}")`);
    },
  });

  let disconnect: (() => void) | undefined;
  let environment: EnvironmentId | undefined;
  const unsubscribe = subscribeToAppliedWallpaper((source) => {
    if (environment !== source?.environmentId) {
      disconnect?.();
      environment = source?.environmentId;
      disconnect =
        environment === undefined
          ? undefined
          : subscribeAtomChanges(
              environmentSession.preparedConnectionValueAtom(environment),
              (prepared) => {
                if (Option.isSome(prepared)) display.recover();
              },
            );
    }
    display.select(source);
  });
  const cleanup = startThemeWallpaperCleanup();
  window.addEventListener("online", display.recover);
  return () => {
    cleanup();
    disconnect?.();
    unsubscribe();
    display.dispose();
    window.removeEventListener("online", display.recover);
  };
}

function startThemeWallpaperCleanup(): () => void {
  const lifetime = new AbortController();
  const watchedEnvironments = new Map<EnvironmentId, () => void>();
  let wake: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let changed = false;
  const flush = async () => {
    const entries = readWallpaperRemovals().sort((left, right) => left.after - right.after);
    const environments = new Set(entries.map(({ asset }) => asset.environmentId));
    for (const [environmentId, unsubscribe] of watchedEnvironments) {
      if (environments.has(environmentId)) continue;
      unsubscribe();
      watchedEnvironments.delete(environmentId);
    }
    for (const environmentId of environments) {
      if (watchedEnvironments.has(environmentId)) continue;
      watchedEnvironments.set(
        environmentId,
        subscribeAtomChanges(environmentSession.sessionStateAtom(environmentId), schedule),
      );
    }

    for (const { asset, after } of entries) {
      if (lifetime.signal.aborted) return;
      const references = readSavedThemeWallpapers();
      if (references === null) return;
      if (references.has(wallpaperKey(asset))) {
        forgetWallpaperRemoval(asset);
      } else if (after > Date.now()) {
        const delay = after - Date.now();
        if (wake === undefined) wake = setTimeout(schedule, delay);
      } else if (readEnvironmentScope(asset.environmentId, AuthSettingsWriteScope)) {
        try {
          await removeThemeWallpaper(asset, lifetime.signal);
          forgetWallpaperRemoval(asset);
        } catch {}
      }
    }
  };
  function schedule() {
    if (lifetime.signal.aborted) return;
    if (running) {
      changed = true;
      return;
    }
    clearTimeout(wake);
    wake = undefined;
    running = true;
    queueMicrotask(() => {
      if (lifetime.signal.aborted) return;
      void flush()
        .catch(() => {})
        .finally(() => {
          running = false;
          if (!changed) return;
          changed = false;
          schedule();
        });
    });
  }
  const unsubscribe = subscribeToCustomThemes(schedule);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(WALLPAPER_CLEANUP_PREFIX)) schedule();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(WALLPAPER_CLEANUP_CHANGED_EVENT, schedule);
  window.addEventListener("online", schedule);
  schedule();
  return () => {
    lifetime.abort();
    clearTimeout(wake);
    unsubscribe();
    for (const dispose of watchedEnvironments.values()) dispose();
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(WALLPAPER_CLEANUP_CHANGED_EVENT, schedule);
    window.removeEventListener("online", schedule);
  };
}
