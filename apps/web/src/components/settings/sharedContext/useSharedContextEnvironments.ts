import type { SharedContextFlow, SharedContextPage } from "@cocode/client-runtime/relay";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@cocode/contracts";

import { useManagedRelayEnvironments } from "../../../cloud/managedRelayState";
import { useEnvironments } from "../../../state/environments";
import { useEnvironmentsWithScope } from "../../../state/session";

const pageAccess = (
  environment: SharedContextFlow.EnvironmentAccess,
): SharedContextPage.EnvironmentAccess =>
  !environment.connected
    ? "offline"
    : environment.canWriteSettings
      ? "settings-access"
      : "no-settings-access";

export function useSharedContextEnvironments(): {
  readonly access: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
  readonly environments: ReadonlyArray<SharedContextPage.PageEnvironment>;
} {
  const { environments } = useEnvironments();
  const relayEnvironments = useManagedRelayEnvironments();
  const writers = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const readers = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  const local = environments.map((environment) => ({
    environmentId: environment.environmentId,
    name: environment.label,
    connected: environment.connection.phase === "connected" && environment.serverConfig !== null,
    canWriteSettings: writers.has(environment.environmentId),
    canReadFiles: readers.has(environment.environmentId),
  }));
  const paired = new Set(local.map((environment) => environment.environmentId));
  const access = [
    ...local,
    ...(relayEnvironments.data ?? [])
      .filter((environment) => !paired.has(environment.environmentId))
      .map((environment) => ({
        environmentId: environment.environmentId,
        name: environment.label,
        connected: false,
        canWriteSettings: false,
        canReadFiles: false,
      })),
  ];
  return {
    access,
    environments: access.map((environment) => ({
      environmentId: environment.environmentId,
      name: environment.name,
      access: pageAccess(environment),
    })),
  };
}
