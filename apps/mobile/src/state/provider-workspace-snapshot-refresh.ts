import { createProviderWorkspaceSnapshotRefreshAtomFamily } from "@cocode/client-runtime/providerSkills";

import { serverEnvironment } from "./server";

export const providerWorkspaceSnapshotRefresh = createProviderWorkspaceSnapshotRefreshAtomFamily({
  providers: serverEnvironment.providersValueAtom,
  refreshProviders: serverEnvironment.refreshProviders,
});
