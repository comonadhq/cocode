import { EnvironmentId } from "@cocode/contracts";
import { environmentIdsKey } from "@cocode/client-runtime/state/usage";
import * as Cause from "effect/Cause";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

type RefreshResult = AsyncResult.AsyncResult<void, string>;

const state = vi.hoisted(() => ({
  refresh: (_environmentId: string, _fresh?: boolean): Promise<RefreshResult> => {
    throw new Error("refresh not set up");
  },
}));
vi.mock("../../state/server", async () => {
  const Effect = await import("effect/Effect");
  return {
    serverEnvironment: {
      refreshProviders: {
        label: "refresh providers",
        run: (
          _registry: unknown,
          input: {
            readonly environmentId: string;
            readonly input?: { readonly limitsOnly?: boolean; readonly fresh?: boolean };
          },
        ) => {
          expect(input.input).toEqual({ limitsOnly: true, fresh: expect.any(Boolean) });
          return Effect.promise(() => state.refresh(input.environmentId, input.input?.fresh)).pipe(
            Effect.flatMap((result) =>
              result._tag === "Failure" ? Effect.failCause(result.cause) : Effect.void,
            ),
          );
        },
      },
    },
  };
});

import { limitsRefreshFailuresAtom, refreshEnvironmentLimits } from "./usageLimitsRefresh";

const success: RefreshResult = AsyncResult.success(undefined);
const failure: RefreshResult = AsyncResult.failure(Cause.fail("offline"));

function setup(refresh: typeof state.refresh) {
  state.refresh = refresh;
  const registry = AtomRegistry.make();
  return {
    registry,
    failures: (ids: readonly EnvironmentId[]) => {
      const atom = limitsRefreshFailuresAtom(environmentIdsKey(ids));
      registry.mount(atom);
      return registry.get(atom);
    },
  };
}

it("[control:sync-usage-mobile] asks for fresh limits only on manual refresh and retains the result during the cooldown", async () => {
  const a = EnvironmentId.make("mobile-limits-throttle");
  const requests: Array<boolean | undefined> = [];
  const { registry, failures } = setup(async (_, fresh) => {
    requests.push(fresh);
    return requests.length === 1 ? failure : success;
  });
  failures([a]);
  await refreshEnvironmentLimits(registry, a, { automatic: true });
  expect(failures([a])).toEqual([a]);
  await refreshEnvironmentLimits(registry, a, { automatic: true });
  expect(failures([a])).toEqual([a]);
  await refreshEnvironmentLimits(registry, a);
  expect(failures([a])).toEqual([]);
  expect(requests).toEqual([false, true]);
});
