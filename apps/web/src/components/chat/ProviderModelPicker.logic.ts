import type { ProviderDriverKind } from "@cocode/contracts";

import type { ModelEsque } from "./providerIconUtils";

export function retainedModelWhileProviderLocked(
  entry: {
    readonly driverKind: ProviderDriverKind;
    readonly enabled: boolean;
    readonly isAvailable: boolean;
    readonly models: ReadonlyArray<Pick<ModelEsque, "slug" | "name" | "shortName" | "subProvider">>;
  } | null,
  model: string,
): ModelEsque | undefined {
  if (!entry || (entry.enabled && entry.isAvailable) || !model) return undefined;
  if (entry.driverKind === "opencode" || entry.driverKind === "antigravity") return undefined;
  return entry.models.find((candidate) => candidate.slug === model) ?? { slug: model, name: model };
}

export function canAddProviderFromPicker(
  canManageProviders: boolean,
  allowedDrivers: ReadonlyArray<ProviderDriverKind> | undefined,
) {
  return canManageProviders && allowedDrivers?.length !== 0;
}
