import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { isManagedSettingPath, type ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

import { serverEnvironment } from "./server";
import { usePrimaryEnvironmentId } from "./environments";

const EMPTY_MANAGED_POLICY_ATOM = Atom.make<ManagedPolicySummary | undefined>(undefined).pipe(
  Atom.withLabel("web-managed-policy:empty"),
);

const managedPolicyAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get): ManagedPolicySummary | undefined =>
      get(serverEnvironment.configValueAtom(environmentId))?.managedPolicy,
  ).pipe(Atom.withLabel(`web-managed-policy:${environmentId}`)),
);

/** The policy an environment's administrator applies, or undefined when it is unmanaged. */
export function useManagedPolicy(
  environmentId: EnvironmentId | null | undefined,
): ManagedPolicySummary | undefined {
  return useAtomValue(
    environmentId == null ? EMPTY_MANAGED_POLICY_ATOM : managedPolicyAtomFamily(environmentId),
  );
}

export function usePrimaryManagedPolicy(): ManagedPolicySummary | undefined {
  return useManagedPolicy(usePrimaryEnvironmentId());
}

/**
 * Why a control acting on several environments is unavailable: the first denial any target's
 * policy gives, since one refusing target refuses the whole action.
 */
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
  resolve: MessageResolver = mSource,
): string | undefined {
  const locking = policies.find(
    (policy) => policy !== undefined && paths.some((path) => isManagedSettingPath(policy, path)),
  );
  return locking === undefined
    ? undefined
    : resolve(msg`Managed by ${{ organization: locking.organization }}.`);
}
