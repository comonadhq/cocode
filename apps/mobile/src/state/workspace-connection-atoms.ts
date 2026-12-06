import type { EnvironmentPresentation, NetworkStatus } from "@cocode/client-runtime/connection";
import type { EnvironmentCatalogState } from "@cocode/client-runtime/state/connections";
import type { EnvironmentId } from "@cocode/contracts";
import { createEnvironmentSummaryAtoms } from "@cocode/client-runtime/state/presentation";
import { Atom } from "effect/reactivity";

import { leftOutEnvironmentIds, projectWorkspaceConnectionState } from "./workspaceModel";

export function createWorkspaceConnectionAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly networkStatusValueAtom: Atom.Atom<NetworkStatus>;
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
}) {
  const { environmentsAtom } = createEnvironmentSummaryAtoms(input);
  const leftOutEnvironmentIdsAtom = environmentsAtom.pipe(Atom.map(leftOutEnvironmentIds));
  const isReadyAtom = input.catalogValueAtom.pipe(Atom.map((catalog) => catalog.isReady));
  const stateAtom = Atom.make((get) =>
    projectWorkspaceConnectionState({
      isReady: get(isReadyAtom),
      networkStatus: get(input.networkStatusValueAtom),
      environments: get(environmentsAtom),
    }),
  ).pipe(Atom.withLabel("mobile:workspace-connection-state"));
  return { environmentsAtom, stateAtom, isReadyAtom, leftOutEnvironmentIdsAtom };
}
