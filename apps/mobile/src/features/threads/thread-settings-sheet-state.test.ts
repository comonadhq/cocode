import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vite-plus/test";

import type { ProviderOptionSelection } from "@cocode/contracts/model";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { getProviderOptionDescriptors } from "@cocode/shared/model";

import type { ModelOption } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { modelOptionMemoryAtom } from "../../state/use-composer-drafts";
import {
  rememberModelOptions,
  withRememberedModelOptions,
} from "../../state/use-model-option-memory";
import {
  canCommitPendingModel,
  FAVORITES_SECTION_KEY,
  favoriteCatalogModels,
  openingRail,
  pendingModelAfterPress,
  useOpeningRail,
} from "./thread-settings-sheet-state";

function modelOption(
  model: string,
  options: ReadonlyArray<ProviderOptionSelection> = [],
): ModelOption {
  return {
    key: `codex:${model}`,
    slug: model,
    label: model,
    subtitle: "",
    providerKey: "codex",
    providerLabel: "Codex",
    providerDriver: "codex",
    isDefault: false,
    isLegacy: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
          currentValue: "medium",
        },
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select",
          options: [
            { id: "default", label: "Standard", isDefault: true },
            { id: "priority", label: "Fast" },
          ],
          currentValue: "default",
        },
      ],
    },
    selection: {
      instanceId: ProviderInstanceId.make("codex"),
      model,
      options,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  appAtomRegistry.set(modelOptionMemoryAtom, {});
});

describe("thread settings sheet state", () => {
  it("excludes a retired selection from the visible favorites", () => {
    const retired = { ...modelOption("old"), isRetired: true };
    expect(
      favoriteCatalogModels(
        [{ providerKey: "codex", providerLabel: "Codex", models: [retired, modelOption("new")] }],
        new Set([retired.key]),
      ),
    ).toEqual([]);
  });

  it("[control:sync-model-draft] [control:sync-fix-50286-ios] restores remembered options when switching models", () => {
    const remembered = [
      { id: "effort", value: "high" },
      { id: "serviceTier", value: "priority" },
    ];
    const pressed = modelOption("gpt-other");
    rememberModelOptions({ ...pressed.selection, options: remembered });

    const pending = pendingModelAfterPress({
      pressed,
      pressedIsApplied: false,
      restoreSelection: withRememberedModelOptions,
    });

    expect(pending?.selection).toEqual({ ...pressed.selection, options: remembered });
    const preview = getProviderOptionDescriptors({
      caps: pressed.capabilities!,
      selections: pending?.selection.options,
    });
    expect(preview.map(({ id, currentValue }) => ({ id, value: currentValue }))).toEqual(
      remembered,
    );
    expect(pending?.selection).toEqual(withRememberedModelOptions(pressed.selection));
  });

  it("cannot select a model after sign-out removes it from the catalog", () => {
    const pending = modelOption("gemini-native");
    const group = { providerKey: "codex", providerLabel: "Codex", models: [pending] };

    expect(canCommitPendingModel(pending, [group])).toBe(true);
    expect(canCommitPendingModel(pending, [])).toBe(false);
    expect(
      canCommitPendingModel(pending, [
        {
          ...group,
          models: [{ ...pending, isUnavailable: true }],
        },
      ]),
    ).toBe(false);
  });

  describe("openingRail", () => {
    const codex = { providerKey: "codex", providerLabel: "Codex", models: [modelOption("gpt")] };
    const claude = {
      providerKey: "claude",
      providerLabel: "Claude",
      models: [modelOption("opus")],
    };
    const favorite = new Set(["codex:gpt"]);
    const picker = {
      chosenRail: undefined,
      providerGroups: [codex, claude],
      unavailableProviderKeys: new Set<string>(),
      favoriteKeys: favorite,
      selectedProviderKey: "claude",
      isProviderLocked: false,
    };

    it.each([
      ["opens a locked thread on its provider", { isProviderLocked: true }, "claude"],
      ["opens other threads on Favorites", {}, FAVORITES_SECTION_KEY],
      [
        "opens Favorites when only another provider is signed out",
        { unavailableProviderKeys: new Set(["cursor"]) },
        FAVORITES_SECTION_KEY,
      ],
      [
        "opens the thread's provider without favorites",
        { favoriteKeys: new Set<string>() },
        "claude",
      ],
      [
        "opens the first provider when the thread's provider has no models",
        { favoriteKeys: new Set<string>(), selectedProviderKey: "cursor" },
        "codex",
      ],
      ["waits until the picker has models", { providerGroups: [] }, undefined],
      [
        "opens the first unavailable provider when no provider has models",
        { providerGroups: [], unavailableProviderKeys: new Set(["cursor", "claude"]) },
        "cursor",
      ],
      ["keeps the chosen provider when favorites exist", { chosenRail: "claude" }, "claude"],
      [
        "keeps a tapped provider in a locked thread",
        { chosenRail: "codex", isProviderLocked: true },
        "codex",
      ],
      [
        "keeps Favorites after the last favorite goes",
        { chosenRail: FAVORITES_SECTION_KEY, favoriteKeys: new Set<string>() },
        FAVORITES_SECTION_KEY,
      ],
      [
        "keeps a tapped provider that has no models, so the picker can say why",
        { chosenRail: "cursor", unavailableProviderKeys: new Set(["cursor"]) },
        "cursor",
      ],
      [
        "chooses again when the chosen provider leaves the picker",
        { chosenRail: "claude", providerGroups: [codex] },
        FAVORITES_SECTION_KEY,
      ],
    ])("%s", (_, change, rail) => {
      expect(openingRail({ ...picker, ...change })).toBe(rail);
    });

    it("chooses the tab when models arrive and keeps it after an unlock", () => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const container = document.createElement("div");
      const root = createRoot(container);
      using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
      const Rail = (props: Parameters<typeof useOpeningRail>[0]) => useOpeningRail(props).rail;
      const waiting = { ...picker, providerGroups: [], isProviderLocked: true };
      const unavailable = { ...waiting, unavailableProviderKeys: new Set(["cursor"]) };
      const locked = { ...unavailable, providerGroups: picker.providerGroups };
      const unlocked = { ...locked, isProviderLocked: false };

      const rails = [waiting, unavailable, locked, unlocked].map((props) => {
        act(() => root.render(createElement(Rail, props)));
        return container.textContent;
      });

      expect(rails).toEqual([FAVORITES_SECTION_KEY, "cursor", "claude", "claude"]);
    });
  });
});
