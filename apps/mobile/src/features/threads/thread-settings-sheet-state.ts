import { rankModelPickerSearch } from "@cocode/client-runtime/model-search";
import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import type { ModelSelection } from "@cocode/contracts/modelSelection";
import type { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { useState } from "react";

export const FAVORITES_SECTION_KEY = "section:favorites";

export function modelFavoriteKey(provider: ProviderInstanceId, model: string): string {
  return `${provider}:${model}`;
}

export function isCatalogModelVisible(model: ModelOption): boolean {
  return !model.isRetired || model.isUnavailable === true;
}

export function searchCatalogModels(
  groups: ReadonlyArray<ProviderGroup>,
  query: string,
  favoriteKeys: ReadonlySet<string>,
) {
  return rankModelPickerSearch(
    groups.flatMap((group) => group.models),
    query,
    (option) => ({
      driverKind: option.providerDriver,
      providerDisplayName: option.providerLabel,
      name: option.label,
      slug: option.selection.model,
      shortName: option.shortName ?? "",
      subProvider: option.subtitle,
      isFavorite: favoriteKeys.has(option.key),
    }),
  ).filter(isCatalogModelVisible);
}

export function favoriteCatalogModels(
  providerGroups: ReadonlyArray<ProviderGroup>,
  favoriteKeys: ReadonlySet<string>,
): ReadonlyArray<ModelOption> {
  if (favoriteKeys.size === 0) {
    return [];
  }
  return providerGroups.flatMap((group) =>
    group.models.filter(
      (model) =>
        favoriteKeys.has(model.key) &&
        isCatalogModelVisible(model) &&
        !group.subProviders?.some(
          (subProvider) =>
            subProvider.name === model.subtitle && subProvider.unavailableReason !== undefined,
        ),
    ),
  );
}

export function openingRail(input: {
  readonly chosenRail: string | undefined;
  readonly providerGroups: ReadonlyArray<ProviderGroup>;
  readonly unavailableProviderKeys: ReadonlySet<string>;
  readonly favoriteKeys: ReadonlySet<string>;
  readonly selectedProviderKey: string | undefined;
  readonly isProviderLocked: boolean;
}): string | undefined {
  const { chosenRail, providerGroups } = input;
  const hasProvider = (key: string | undefined) =>
    providerGroups.some((group) => group.providerKey === key);
  if (
    chosenRail !== undefined &&
    (chosenRail === FAVORITES_SECTION_KEY ||
      hasProvider(chosenRail) ||
      input.unavailableProviderKeys.has(chosenRail))
  )
    return chosenRail;
  if (
    !input.isProviderLocked &&
    favoriteCatalogModels(providerGroups, input.favoriteKeys).length > 0
  ) {
    return FAVORITES_SECTION_KEY;
  }
  return hasProvider(input.selectedProviderKey)
    ? input.selectedProviderKey
    : (providerGroups[0]?.providerKey ?? [...input.unavailableProviderKeys][0]);
}

export function useOpeningRail(picker: Omit<Parameters<typeof openingRail>[0], "chosenRail">) {
  const [railChoice, setRailChoice] = useState<string>();
  const openRail = openingRail({ ...picker, chosenRail: railChoice });
  if (railChoice === undefined && picker.providerGroups.length > 0) setRailChoice(openRail);
  return { rail: openRail ?? FAVORITES_SECTION_KEY, setRailChoice };
}

export function pendingModelAfterPress(input: {
  readonly pressed: ModelOption;
  readonly pressedIsApplied: boolean;
  readonly restoreSelection?: (selection: ModelSelection) => ModelSelection;
}): ModelOption | null {
  if (input.pressedIsApplied) {
    return null;
  }
  return input.restoreSelection
    ? { ...input.pressed, selection: input.restoreSelection(input.pressed.selection) }
    : input.pressed;
}

export function canCommitPendingModel(
  pending: ModelOption,
  groups: ReadonlyArray<ProviderGroup>,
): boolean {
  return groups.some((group) =>
    group.models.some(
      (model) => model.key === pending.key && !model.isUnavailable && !model.isHidden,
    ),
  );
}

export function providerSectionIsCollapsed(input: {
  readonly defaultExpanded: boolean;
  readonly hasExpansionOverride: boolean;
}): boolean {
  return input.defaultExpanded ? input.hasExpansionOverride : !input.hasExpansionOverride;
}
