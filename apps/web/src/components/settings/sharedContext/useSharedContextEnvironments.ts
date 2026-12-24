import { SharedContextFlow } from "@cocode/client-runtime/relay";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@cocode/contracts/auth";

import { useManagedRelayEnvironments } from "../../../cloud/managedRelayState";
import { useEnvironments } from "../../../state/environments";
import { useEnvironmentsWithScope } from "../../../state/session";

export function useSharedContextEnvironments(): ReadonlyArray<SharedContextFlow.EnvironmentAccess> {
  const { environments } = useEnvironments();
  const linked = useManagedRelayEnvironments();
  const settingsWrite = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const filesystemRead = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  return SharedContextFlow.environmentAccess({
    paired: environments,
    settingsWrite,
    filesystemRead,
    linked: linked.data ?? [],
  });
}
