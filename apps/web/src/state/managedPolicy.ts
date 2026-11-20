import {
  type EnvironmentId,
  isManagedSettingPath,
  type ManagedPolicySummary,
  type ProviderDriverKind,
} from "@cocode/contracts";

import { useServerConfigs } from "./entities";
import { usePrimaryEnvironmentId } from "./environments";

export function useManagedPolicy(
  environmentId: EnvironmentId | null | undefined,
): ManagedPolicySummary | undefined {
  const serverConfigs = useServerConfigs();
  return environmentId == null ? undefined : serverConfigs.get(environmentId)?.managedPolicy;
}

export function usePrimaryManagedPolicy(): ManagedPolicySummary | undefined {
  return useManagedPolicy(usePrimaryEnvironmentId());
}

export function firstManagedDenial(
  policies: Iterable<ManagedPolicySummary | undefined>,
  deny: (policy: ManagedPolicySummary | undefined) => string | undefined,
): string | undefined {
  for (const policy of policies) {
    const denial = deny(policy);
    if (denial !== undefined) return denial;
  }
  return undefined;
}

export function managedSettingReason(
  policies: ReadonlyArray<ManagedPolicySummary | undefined>,
  paths: ReadonlyArray<string>,
): string | undefined {
  const locking = policies.find(
    (policy) => policy !== undefined && paths.some((path) => isManagedSettingPath(policy, path)),
  );
  return locking === undefined ? undefined : `Managed by ${locking.organization}.`;
}

export interface ManagedInstanceLocks {
  readonly configKeys: ReadonlySet<string>;
  readonly environmentNames: ReadonlySet<string>;
  readonly wholeEnvironment: boolean;
  readonly reason: string;
}

export function managedInstanceLocks(
  policy: ManagedPolicySummary | undefined,
  driver: ProviderDriverKind,
): ManagedInstanceLocks | undefined {
  const paths = policy?.limits?.providers?.lockedInstanceFields?.[driver];
  if (policy === undefined || paths === undefined || paths.length === 0) return undefined;
  const fieldsUnder = (prefix: string) =>
    new Set(paths.flatMap((path) => (path.startsWith(prefix) ? [path.slice(prefix.length)] : [])));
  return {
    configKeys: fieldsUnder("config."),
    environmentNames: fieldsUnder("environment."),
    wholeEnvironment: paths.includes("environment"),
    reason: `Managed by ${policy.organization}.`,
  };
}
