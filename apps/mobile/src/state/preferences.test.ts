import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";
import { ProviderInstanceId } from "@cocode/contracts";
import { RegistryContext } from "@effect/atom-react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import * as SecureStore from "expo-secure-store";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => {
    throw new Error("SQLite is unavailable");
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.empty,
  };
});

import { createMobilePreferencesState } from "./preferences";
import { useAtomCommand } from "./use-atom-command";
import * as MobilePreferences from "../persistence/mobile-preferences";
import * as MobileDatabase from "../persistence/mobile-database";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";

function makePreferencesState(
  service: Omit<MobilePreferences.MobilePreferencesStore["Service"], "update"> &
    Partial<Pick<MobilePreferences.MobilePreferencesStore["Service"], "update">>,
) {
  const completeService = MobilePreferences.MobilePreferencesStore.of({
    ...service,
    update:
      service.update ??
      ((transform) =>
        service.load.pipe(
          Effect.flatMap((current) => service.savePatch(transform(current))),
          Effect.mapError((cause) =>
            cause._tag === "MobilePreferencesSaveError"
              ? cause
              : new MobilePreferences.MobilePreferencesSaveError({ cause }),
          ),
        )),
  });
  return createMobilePreferencesState(
    Atom.runtime(Layer.succeed(MobilePreferences.MobilePreferencesStore, completeService)),
  );
}

describe("mobile preferences state", () => {
  it.effect("keeps both favorites when the React command sends updates before a render", () =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = { modelFavorites: [] };
      const state = makePreferencesState({
        load: Effect.succeed(persisted),
        savePatch: (patch) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
        update: (transform) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...transform(persisted) };
            return persisted;
          }),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      yield* AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      function useSavePreferences() {
        return useAtomCommand(state.savePreferences, { reportFailure: false });
      }
      const setters: Array<ReturnType<typeof useSavePreferences>> = [];
      function CaptureSetter() {
        setters.push(useSavePreferences());
        return null;
      }
      renderToString(
        createElement(RegistryContext.Provider, { value: registry }, createElement(CaptureSetter)),
      );
      const savePreferences = setters[0]!;
      const provider = ProviderInstanceId.make("codex");
      const first = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "astra" }],
        }),
      });
      const second = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "sol" }],
        }),
      });
      yield* Effect.promise(() => Promise.all([first, second]));

      expect(persisted.modelFavorites).toEqual([
        { provider, model: "astra" },
        { provider, model: "sol" },
      ]);

      yield* Effect.promise(() =>
        savePreferences({
          transform: (current) => ({
            modelFavorites: (current.modelFavorites ?? []).filter(
              (favorite) => favorite.model !== "astra",
            ),
          }),
        }),
      );
      expect(persisted.modelFavorites).toEqual([{ provider, model: "sol" }]);

      unmountPreferences();
      registry.dispose();
    }),
  );

  it.effect(
    "loads a bounded list of distinct recent searches and clears it without losing other preferences",
    () =>
      Effect.gen(function* () {
        const stored = new Map([
          [
            "cocode.preferences",
            JSON.stringify({
              baseFontSize: 18,
              boringSidebarEnabled: true,
              dictationEnabled: false,
              threadListCollapsedProjectFolders: ["project-a", "", 42, "project-a", "project-b"],
              threadSearchHistory: [
                " recent ",
                42,
                "",
                "recent",
                "older",
                ...Array.from({ length: 12 }, (_, i) => `query ${i}`),
              ],
            }),
          ],
        ]);
        using _read = vi
          .spyOn(SecureStore, "getItemAsync")
          .mockImplementation(async (key) => stored.get(key) ?? null);
        using _write = vi
          .spyOn(SecureStore, "setItemAsync")
          .mockImplementation(async (key, value) => {
            stored.set(key, value);
          });
        using _delete = vi.spyOn(SecureStore, "deleteItemAsync").mockImplementation(async (key) => {
          stored.delete(key);
        });
        const store = yield* MobilePreferences.MobilePreferencesStore;

        expect(yield* store.load).toEqual({
          baseFontSize: 18,
          boringSidebarEnabled: true,
          dictationEnabled: false,
          threadListCollapsedProjectFolders: ["project-a", "project-b"],
          threadSearchHistory: [
            "recent",
            "older",
            "query 0",
            "query 1",
            "query 2",
            "query 3",
            "query 4",
            "query 5",
            "query 6",
            "query 7",
          ],
        });
        yield* store.savePatch({ threadSearchHistory: [], dictationEnabled: true });
        expect(yield* store.load).toEqual({
          baseFontSize: 18,
          boringSidebarEnabled: true,
          dictationEnabled: true,
          threadListCollapsedProjectFolders: ["project-a", "project-b"],
          threadSearchHistory: [],
        });
      }).pipe(
        Effect.provide(
          MobilePreferences.layer.pipe(
            Layer.provide([MobileDatabase.layer, MobileSecureStorage.layer]),
          ),
        ),
      ),
  );
});
